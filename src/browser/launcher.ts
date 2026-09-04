/**
 * Launches and supervises the Edge process that owns the TV screen.
 *
 * Edge (not Chrome) on purpose: it speaks the same DevTools Protocol but gets a
 * better Widevine tier on Windows, which is what makes DRM sources usable.
 *
 * Health is measured by polling the DevTools endpoint, never by watching the
 * child process. On Windows the msedge.exe we spawn routinely hands off to a
 * detached process and exits 0 within milliseconds while the browser itself is
 * perfectly alive — treating that exit as a crash launches a second browser and
 * takes down the CDP connection we already had.
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import CDP from 'chrome-remote-interface';
import type { Settings } from '../config.js';
import { logger } from '../logger.js';

const log = logger('edge');

/** How often to confirm the browser is still answering. */
const HEALTH_INTERVAL_MS = 5000;
/** Consecutive failures before relaunching, so a momentary blip is tolerated. */
const FAILURES_BEFORE_RELAUNCH = 3;

/**
 * Flags chosen for an always-on TV box. The throttling flags matter because the
 * machine runs with the display asleep for hours; the autoplay flag matters
 * because nothing here involves a click on the TV itself.
 */
function launchArgs(settings: Settings, startUrl: string): string[] {
  return [
    `--remote-debugging-port=${settings.cdpPort}`,
    `--user-data-dir=${settings.profileDir}`,
    ...(settings.kiosk ? ['--kiosk'] : ['--window-size=1280,800']),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-session-crashed-bubble',
    '--hide-crash-restore-bubble',
    '--noerrdialogs',
    '--disable-infobars',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=TranslateUI,msEdgeSplitScreen,msShoppingTrigger',
    '--overscroll-history-navigation=0',
    startUrl,
  ];
}

/** Single probe of the DevTools endpoint. */
export async function devToolsAlive(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Poll the DevTools endpoint until the browser is ready to accept CDP. */
export async function waitForDevTools(port: number, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await devToolsAlive(port)) return;
    await delay(250);
  }
  throw new Error(`DevTools on port ${port} did not come up within ${timeoutMs}ms`);
}

export class EdgeSupervisor {
  private stopping = false;
  private monitor: NodeJS.Timeout | null = null;
  private failures = 0;

  constructor(
    private readonly settings: Settings,
    private readonly startUrl: string,
    private readonly onRestart: () => void,
  ) {}

  async start(): Promise<void> {
    if (!this.settings.manageBrowser) {
      log.info(`not managing the browser; expecting DevTools on port ${this.settings.cdpPort}`);
      await waitForDevTools(this.settings.cdpPort);
      this.watch();
      return;
    }

    // Adopt a browser that is already listening rather than starting a second
    // one. This makes restarting holox during development instant.
    if (await devToolsAlive(this.settings.cdpPort)) {
      log.info(`adopting the browser already on port ${this.settings.cdpPort}`);
      this.watch();
      return;
    }

    mkdirSync(this.settings.profileDir, { recursive: true });
    this.launch();
    await waitForDevTools(this.settings.cdpPort);
    log.info(`ready on DevTools port ${this.settings.cdpPort}`);
    this.watch();
  }

  private launch(): void {
    log.info(`launching ${this.settings.edgePath}`);
    const child = spawn(this.settings.edgePath, launchArgs(this.settings, this.startUrl), {
      detached: false,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.on('error', (err) => log.error('failed to launch', err));
    // Deliberately no 'exit' handler: see the note at the top of this file.
    child.unref();
  }

  private watch(): void {
    this.monitor = setInterval(() => void this.checkHealth(), HEALTH_INTERVAL_MS);
  }

  private async checkHealth(): Promise<void> {
    if (this.stopping) return;

    if (await devToolsAlive(this.settings.cdpPort)) {
      this.failures = 0;
      return;
    }

    this.failures += 1;
    if (this.failures < FAILURES_BEFORE_RELAUNCH) return;
    this.failures = 0;

    if (!this.settings.manageBrowser) {
      log.warn('browser is not answering and we do not manage it; waiting');
      return;
    }

    log.warn('browser stopped answering; relaunching');
    this.launch();
    try {
      await waitForDevTools(this.settings.cdpPort);
      this.onRestart();
    } catch (err) {
      log.error('browser did not come back', err);
    }
  }

  /**
   * Ask the browser to quit over CDP. Killing the child we spawned would not
   * work, because it is usually long gone by now.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.monitor) clearInterval(this.monitor);
    this.monitor = null;

    if (!this.settings.manageBrowser) return;
    try {
      const client = await CDP({ port: this.settings.cdpPort });
      await client.Browser.close();
      await client.close();
    } catch {
      // Already gone, which is the outcome we wanted.
    }
  }
}
