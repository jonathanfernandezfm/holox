/**
 * Keeps the TV on the page you chose.
 *
 * Ad-funded sites fight the viewer: a click opens a pop-up or a new tab, which
 * in kiosk mode takes the whole screen, leaves the remote driving a tab nobody
 * can see, and is sometimes a scam page. Nothing on a TV box ever needs a tab
 * that holox did not open itself, so the rule here is blunt: any page target
 * holox does not own is closed on sight, and the tab you were watching is put
 * back in front.
 *
 * The same browser-level connection also refuses downloads, which on those
 * sites are only ever "your player is out of date" installers.
 *
 * Same-tab hijacks — the page itself being sent to an ad — are handled per
 * source by `stayOnSite`, in the bridge, because a blanket rule would break
 * sign-in flows that legitimately cross domains (Prime Video signs in on
 * amazon.com).
 */
import CDP from 'chrome-remote-interface';
import { logger } from '../logger.js';

const log = logger('guard');

/** How long a stranger tab is given to turn out to be one holox is opening. */
const CLAIM_WAIT_MS = 250;
const CLAIM_ATTEMPTS = 40;

/** What the guard needs to know about the bridge's own tabs. */
export interface TabOwner {
  /** Whether this target is one of holox's tabs. */
  ownsTarget(targetId: string): boolean;
  /** Whether holox is part-way through creating a tab it will claim shortly. */
  readonly isOpening: boolean;
  /** Bring the tab holox considers active back to the front. */
  refocus(): Promise<void>;
}

export interface TargetSummary {
  targetId: string;
  type: string;
  /** Set for pages that are not tabs of their own, such as `prerender`. */
  subtype?: string;
  url: string;
}

export type Verdict = 'keep' | 'close' | 'wait';

/**
 * Decide what to do with a target the browser just announced.
 *
 * Only pages matter: workers, iframes and the browser itself are never tabs.
 * An unknown page is not closed while holox is opening a tab, because the
 * browser announces the new target before CDP.New has returned its id.
 */
export function judgeTarget(
  target: TargetSummary,
  owner: Pick<TabOwner, 'ownsTarget' | 'isOpening'>,
  preexisting: ReadonlySet<string>,
): Verdict {
  if (target.type !== 'page') return 'keep';
  // A prerender is a page a site is preparing inside its own tab, not a new one.
  if (target.subtype) return 'keep';
  // The browser's own pages — extensions it ships with, edge:// — come and go
  // by themselves. A pop-up is always a web page, or blank on its way to one.
  if (!/^(https?:|about:blank|$)/.test(target.url)) return 'keep';
  if (preexisting.has(target.targetId)) return 'keep';
  if (owner.ownsTarget(target.targetId)) return 'keep';
  return owner.isOpening ? 'wait' : 'close';
}

/**
 * The site a hostname belongs to, near enough: the last two labels, or three
 * when the second-to-last is a short generic label as in `bbc.co.uk`. A public
 * suffix list would be exact; this is only used to tell a site from its ads.
 */
export function siteOf(hostname: string): string {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  if (labels.length <= 2 || /^\d+$/.test(labels[labels.length - 1] ?? '')) return labels.join('.');
  const second = labels[labels.length - 2] ?? '';
  const take = second.length <= 3 && /^(co|com|net|org|gov|edu|ac)$/.test(second) ? 3 : 2;
  return labels.slice(-take).join('.');
}

/** Whether a navigation to `url` stays on the same site as `home`. */
export function isSameSite(url: string, home: string): boolean {
  let target: URL;
  let base: URL;
  try {
    target = new URL(url);
    base = new URL(home);
  } catch {
    return false;
  }
  // Not a network navigation, so not somewhere an ad can take you.
  if (!/^https?:$/.test(target.protocol)) return true;
  return siteOf(target.hostname) === siteOf(base.hostname);
}

/** The hostname of a URL, or '' for about:blank and anything unparseable. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export class TabGuard {
  private client: CDP.Client | null = null;
  private preexisting = new Set<string>();

  constructor(
    private readonly cdpPort: number,
    private readonly owner: TabOwner,
    private readonly onBlocked: (url: string) => void,
  ) {}

  /**
   * Attach to the browser itself. Safe to call again after a browser restart;
   * the previous connection is dropped first.
   *
   * Tabs that already exist are left alone: when holox adopts a browser you
   * started yourself, those are yours.
   */
  async start(): Promise<void> {
    await this.stop();

    const client = await CDP({ port: this.cdpPort, target: await browserEndpoint(this.cdpPort) });
    this.client = client;
    client.on('disconnect', () => {
      if (this.client === client) this.client = null;
    });

    const { targetInfos } = await client.Target.getTargets();
    this.preexisting = new Set(targetInfos.map((t) => t.targetId));

    client.Target.targetCreated(({ targetInfo }) => void this.inspect(targetInfo));
    await client.Target.setDiscoverTargets({ discover: true });

    try {
      await client.Browser.setDownloadBehavior({ behavior: 'deny' });
    } catch (err) {
      log.warn('could not switch off downloads', err);
    }
    log.info('watching for pop-ups');
  }

  private async inspect(target: TargetSummary): Promise<void> {
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
      const verdict = judgeTarget(target, this.owner, this.preexisting);
      if (verdict === 'keep') return;
      if (verdict === 'close') break;
      await new Promise((resolve) => setTimeout(resolve, CLAIM_WAIT_MS));
    }
    await this.close(target);
  }

  private async close(target: TargetSummary): Promise<void> {
    const client = this.client;
    if (!client) return;
    try {
      await client.Target.closeTarget({ targetId: target.targetId });
    } catch {
      // The site closed it first, which is just as good.
      return;
    }
    log.info(`closed a pop-up (${hostOf(target.url) || 'blank'})`);
    this.onBlocked(target.url);
    try {
      await this.owner.refocus();
    } catch (err) {
      log.debug('refocus failed', err);
    }
  }

  async stop(): Promise<void> {
    const client = this.client;
    this.client = null;
    await client?.close().catch(() => undefined);
  }
}

/** The browser-level DevTools socket, as opposed to one page's. */
async function browserEndpoint(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
    signal: AbortSignal.timeout(3000),
  });
  const body = (await response.json()) as { webSocketDebuggerUrl?: string };
  if (!body.webSocketDebuggerUrl) throw new Error('browser did not report its DevTools socket');
  return body.webSocketDebuggerUrl;
}
