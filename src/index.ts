/**
 * Entry point.
 *
 * Start order matters: the HTTP server has to be listening before the browser
 * launches, because the first thing the browser does is load the launcher from it.
 */
import { createServer } from 'node:http';
import { loadSettings, loadSources } from './config.js';
import { logger } from './logger.js';
import { BrowserBridge } from './browser/cdp.js';
import { InputController } from './browser/input.js';
import { PlaybackProbe } from './browser/probe.js';
import { EdgeSupervisor } from './browser/launcher.js';
import { WindowsControls } from './system/windows.js';
import { HoloxCore } from './core/state.js';
import { AuthService } from './server/auth.js';
import { createHttpApp } from './server/http.js';
import { attachWebSocket } from './server/ws.js';
import { Discovery, lanAddress } from './server/discovery.js';

const log = logger('holox');

async function main(): Promise<void> {
  const settings = loadSettings();
  const sources = loadSources();
  log.info(`${sources.length} source(s): ${sources.map((s) => s.id).join(', ')}`);

  const auth = new AuthService(settings.auth);
  const app = createHttpApp(auth, settings.port);
  const server = createServer(app);

  const homeUrl = `http://127.0.0.1:${settings.port}/tv/`;
  const bridge = new BrowserBridge(settings.cdpPort, homeUrl);
  const input = new InputController(bridge);
  const probe = new PlaybackProbe(bridge);
  const controls = new WindowsControls();
  const core = new HoloxCore(bridge, input, probe, controls, sources);

  attachWebSocket(server, core, auth);

  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(settings.port, settings.host, resolvePromise);
  });
  log.info(`http listening on ${settings.host}:${settings.port}`);

  controls.start();

  const discovery = new Discovery();
  if (settings.mdns) discovery.start(settings.port);

  const supervisor = new EdgeSupervisor(settings, homeUrl, () => {
    // The browser came back from a crash; every tab handle is stale.
    bridge.reset();
    void bridge.connect().catch((err: unknown) => log.error('reattach failed', err));
  });

  await supervisor.start();
  await bridge.connect();
  await input.refreshViewport();
  input.centre();
  core.start();

  banner(lanAddress(), settings.port, auth.pairingCode);

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutting down');
    core.stop();
    discovery.stop();
    controls.stop();
    bridge.reset();
    server.close();
    // Closing the browser is a round trip; give it a moment, then leave anyway.
    void supervisor.stop().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function banner(ip: string, port: number, code: string): void {
  const url = `http://${ip}:${port}`;
  const lines = [
    '',
    '  holox is running',
    '',
    `  phone:   ${url}`,
    `  or:      http://holox.local:${port}`,
    `  pair:    ${code}   (scan the QR code on the TV instead)`,
    '',
  ];
  console.log(lines.join('\n'));
}

main().catch((err: unknown) => {
  log.error('failed to start', err);
  process.exit(1);
});
