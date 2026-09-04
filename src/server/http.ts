/**
 * HTTP surface: serves both UIs and handles pairing.
 *
 * Everything else happens over the WebSocket; these routes exist only to get a
 * phone from "scanned a QR code" to "holding a working remote".
 */
import { resolve } from 'node:path';
import express, { type Express, type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { ROOT } from '../config.js';
import { logger } from '../logger.js';
import { AuthService, isLoopbackAddress } from './auth.js';
import { lanAddress } from './discovery.js';

const log = logger('http');

const WEB_ROOT = resolve(ROOT, 'web');

function fromLoopback(req: Request): boolean {
  return isLoopbackAddress(req.socket.remoteAddress ?? undefined);
}

export function createHttpApp(auth: AuthService, port: number): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  const remoteUrl = (): string => `http://${lanAddress()}:${port}`;

  /*
   * no-cache means "revalidate every time", not "never cache" — the browser
   * still gets a 304 for unchanged files. This matters because the TV browser
   * may not restart for months; without it, upgrading holox would leave the
   * kiosk rendering a stale UI against a new server, with no obvious cause.
   */
  const staticOptions = {
    index: 'index.html',
    etag: true,
    maxAge: 0,
    setHeaders: (res: Response): void => {
      res.setHeader('Cache-Control', 'no-cache');
    },
  };

  // The phone remote is the root, because that is what the QR code points at.
  app.use('/', express.static(resolve(WEB_ROOT, 'remote'), staticOptions));
  app.use('/tv', express.static(resolve(WEB_ROOT, 'tv'), staticOptions));
  app.use('/shared', express.static(resolve(WEB_ROOT, 'shared'), staticOptions));

  app.get('/api/info', (req, res) => {
    const loopback = fromLoopback(req);
    res.json({
      name: 'holox',
      lanUrl: remoteUrl(),
      pairedCount: auth.pairedCount,
      // Only the TV, which is on loopback, is allowed to learn the code.
      pairingCode: loopback ? auth.pairingCode : undefined,
    });
  });

  app.get('/api/qr.png', async (req, res) => {
    if (!fromLoopback(req)) {
      res.status(403).end();
      return;
    }
    try {
      const target = `${remoteUrl()}/?pair=${auth.pairingCode}`;
      const png = await QRCode.toBuffer(target, {
        width: 320,
        margin: 1,
        color: { dark: '#0b0d12', light: '#ffffff' },
      });
      res.type('png').send(png);
    } catch (err) {
      log.error('qr generation failed', err);
      res.status(500).end();
    }
  });

  app.post('/api/pair', (req, res) => {
    const body = req.body as { code?: unknown; label?: unknown };
    const code = typeof body.code === 'string' ? body.code : '';
    const label = typeof body.label === 'string' ? body.label : 'phone';
    if (!code) {
      res.status(400).json({ error: 'missing code' });
      return;
    }
    const token = auth.pair(code, label);
    if (!token) {
      res.status(401).json({ error: 'that code is not valid any more' });
      return;
    }
    res.json({ token });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  return app;
}
