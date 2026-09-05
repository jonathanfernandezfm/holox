/**
 * The only component that talks to the browser.
 *
 * Sources are kept warm in their own tab so switching back to Jellyfin does not
 * lose your scroll position. If the browser refuses to open extra targets (some
 * kiosk configurations do), the bridge silently degrades to a single tab that
 * gets navigated instead — everything still works, tabs just stop being warm.
 */
import { EventEmitter } from 'node:events';
import CDP from 'chrome-remote-interface';
import { logger } from '../logger.js';
import { loadSkin, skinInjectionScript } from './skins.js';

const log = logger('cdp');

/** Reserved source id for the launcher tab. */
export const HOME_ID = '__home';
/** Reserved source id for URLs cast from the phone. */
export const CAST_ID = '__cast';

export type TabStrategy = 'multi' | 'single';

interface TabHandle {
  targetId: string;
  client: CDP.Client;
  url: string;
}

export interface Viewport {
  width: number;
  height: number;
}

export class BrowserBridge extends EventEmitter {
  private tabs = new Map<string, TabHandle>();
  private activeId: string | null = null;
  private strategy: TabStrategy = 'multi';
  private connected = false;

  constructor(
    private readonly cdpPort: number,
    private readonly homeUrl: string,
  ) {
    super();
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get activeSourceId(): string | null {
    return this.activeId;
  }

  get tabStrategy(): TabStrategy {
    return this.strategy;
  }

  /** Attach to the running browser and adopt its first page as the launcher. */
  async connect(): Promise<void> {
    const targets = await CDP.List({ port: this.cdpPort });
    const page = targets.find((t) => t.type === 'page');
    if (!page) throw new Error('browser has no page target to adopt');

    const client = await this.attach(page.id);
    this.tabs.set(HOME_ID, { targetId: page.id, client, url: this.homeUrl });
    await client.Page.navigate({ url: this.homeUrl });
    this.activeId = HOME_ID;
    this.connected = true;
    log.info(`attached; launcher adopted target ${page.id.slice(0, 8)}`);
    this.emit('connected');
  }

  /** Drop all state after a browser restart so the next connect() starts clean. */
  reset(): void {
    for (const tab of this.tabs.values()) {
      void tab.client.close().catch(() => undefined);
    }
    this.tabs.clear();
    this.activeId = null;
    this.connected = false;
    this.strategy = 'multi';
  }

  private async attach(targetId: string): Promise<CDP.Client> {
    const client = await CDP({ port: this.cdpPort, target: targetId });
    await client.Page.enable();
    await client.Runtime.enable();
    client.on('disconnect', () => {
      log.warn(`target ${targetId.slice(0, 8)} disconnected`);
      for (const [id, tab] of this.tabs) {
        if (tab.targetId === targetId) this.tabs.delete(id);
      }
      if (this.tabs.size === 0) this.connected = false;
    });
    client.Page.loadEventFired(() => this.emit('load', targetId));
    return client;
  }

  /**
   * Register the source's skin, if it has one, so every document this tab loads
   * comes up already wearing it — including after a reload or a search.
   *
   * A skin is decoration. Failing to apply one must never stop the source from
   * opening, so everything here is best-effort and only logged.
   */
  private async applySkin(sourceId: string, client: CDP.Client): Promise<void> {
    try {
      const css = await loadSkin(sourceId);
      if (!css) return;
      await client.Page.addScriptToEvaluateOnNewDocument({
        source: skinInjectionScript(css),
      });
      log.info(`skinned "${sourceId}"`);
    } catch (err) {
      log.warn(`could not skin "${sourceId}"`, err);
    }
  }

  /**
   * Open (or reuse) the tab for a source and bring it to the front.
   *
   * By default a warm tab is resumed where you left it, which is the point of
   * keeping tabs around. Pass navigate to force the tab to the given URL — a
   * search has to override the warm page.
   */
  async openSource(sourceId: string, url: string, navigate = false): Promise<void> {
    if (this.strategy === 'single') {
      const home = this.tabs.get(HOME_ID);
      if (!home) throw new Error('not connected');
      await home.client.Page.navigate({ url });
      home.url = url;
      this.activeId = sourceId;
      this.emit('activated', sourceId);
      return;
    }

    let tab = this.tabs.get(sourceId);
    if (!tab) {
      try {
        // Opened blank on purpose. A skin has to be registered before the first
        // document exists, and CDP.New with a url has already started loading
        // it — so the tab is created empty, dressed, and only then navigated.
        const target = await CDP.New({ port: this.cdpPort, url: 'about:blank' });
        const client = await this.attach(target.id);
        await this.applySkin(sourceId, client);
        await client.Page.navigate({ url });
        tab = { targetId: target.id, client, url };
        this.tabs.set(sourceId, tab);
        log.info(`opened tab for "${sourceId}"`);
      } catch (err) {
        log.warn('cannot open extra tabs; falling back to single-tab mode', err);
        this.strategy = 'single';
        await this.openSource(sourceId, url, navigate);
        return;
      }
    } else if (navigate && tab.url !== url) {
      // The tab is already warm but we were asked for a specific URL, which is
      // what a search does. Resuming the old page instead would silently drop
      // the query.
      await tab.client.Page.navigate({ url });
      tab.url = url;
    }
    await CDP.Activate({ port: this.cdpPort, id: tab.targetId });
    this.activeId = sourceId;
    this.emit('activated', sourceId);
  }

  async goHome(): Promise<void> {
    const home = this.tabs.get(HOME_ID);
    if (!home) throw new Error('not connected');
    if (this.strategy === 'single' && home.url !== this.homeUrl) {
      await home.client.Page.navigate({ url: this.homeUrl });
      home.url = this.homeUrl;
    }
    await CDP.Activate({ port: this.cdpPort, id: home.targetId });
    this.activeId = HOME_ID;
    this.emit('activated', HOME_ID);
  }

  /** Point the dedicated cast tab at a URL sent from the phone. */
  async cast(url: string): Promise<void> {
    const existing = this.tabs.get(CAST_ID);
    if (existing && this.strategy === 'multi') {
      await existing.client.Page.navigate({ url });
      existing.url = url;
      await CDP.Activate({ port: this.cdpPort, id: existing.targetId });
      this.activeId = CAST_ID;
      this.emit('activated', CAST_ID);
      return;
    }
    await this.openSource(CAST_ID, url, true);
  }

  private activeTab(): TabHandle | null {
    if (!this.activeId) return null;
    return this.tabs.get(this.activeId) ?? this.tabs.get(HOME_ID) ?? null;
  }

  /** Run an expression in the active tab. Returns null on any failure. */
  async evaluate<T>(expression: string, awaitPromise = false): Promise<T | null> {
    const tab = this.activeTab();
    if (!tab) return null;
    try {
      const result = await tab.client.Runtime.evaluate({
        expression,
        returnByValue: true,
        awaitPromise,
        // play() and requestFullscreen() are gated on a user gesture.
        userGesture: true,
        allowUnsafeEvalBlockedByCSP: true,
      });
      if (result.exceptionDetails) {
        log.debug(`evaluate threw: ${result.exceptionDetails.text}`);
        return null;
      }
      return (result.result.value ?? null) as T | null;
    } catch (err) {
      log.debug('evaluate failed', err);
      return null;
    }
  }

  /** Raw access for input dispatch, which needs the Input domain directly. */
  activeClient(): CDP.Client | null {
    return this.activeTab()?.client ?? null;
  }

  async viewport(): Promise<Viewport> {
    const size = await this.evaluate<[number, number]>('[innerWidth, innerHeight]');
    return { width: size?.[0] ?? 1920, height: size?.[1] ?? 1080 };
  }

  /**
   * Run an expression in the main frame, then in each child frame until one
   * returns a non-null value. Streaming players are usually inside an iframe,
   * so a main-frame-only probe would find nothing. Isolated worlds share the
   * frame's DOM, which is all the probe needs.
   */
  async evaluateInFrames<T>(expression: string): Promise<T | null> {
    const direct = await this.evaluate<T>(expression);
    if (direct !== null) return direct;

    const tab = this.activeTab();
    if (!tab) return null;
    try {
      const { frameTree } = await tab.client.Page.getFrameTree();
      const frames = (frameTree.childFrames ?? []).map((child) => child.frame.id);
      for (const frameId of frames) {
        try {
          const { executionContextId } = await tab.client.Page.createIsolatedWorld({
            frameId, worldName: 'holox', grantUniveralAccess: false,
          });
          const result = await tab.client.Runtime.evaluate({
            expression, returnByValue: true, userGesture: true, contextId: executionContextId,
          });
          if (result.exceptionDetails) continue;
          const value = (result.result.value ?? null) as T | null;
          if (value !== null) return value;
        } catch {
          // Out-of-process iframes reject isolated worlds; skip and degrade.
        }
      }
    } catch (err) {
      log.debug('frame walk failed', err);
    }
    return null;
  }

  /**
   * Step back one page, reporting whether there was anywhere to go.
   *
   * Sources open in their own tab, so a source's landing page has nothing
   * behind it and `history.back()` is a silent no-op — which is exactly what
   * made the remote's back button look broken. The caller falls back to the
   * launcher, which is what "back" means on a TV anyway.
   */
  async back(): Promise<boolean> {
    const tab = this.activeTab();
    if (!tab || this.activeId === HOME_ID) return false;
    // In single-tab mode the launcher is itself a history entry; going home
    // explicitly keeps the reported state and the screen in agreement.
    if (this.strategy === 'single') return false;

    try {
      const { currentIndex, entries } = await tab.client.Page.getNavigationHistory();
      const previous = entries[currentIndex - 1];
      if (currentIndex > 0 && previous) {
        await tab.client.Page.navigateToHistoryEntry({ entryId: previous.id });
        return true;
      }
    } catch (err) {
      log.debug('history lookup failed', err);
    }
    return false;
  }

  async reload(): Promise<void> {
    const tab = this.activeTab();
    await tab?.client.Page.reload({ ignoreCache: false });
  }
}
