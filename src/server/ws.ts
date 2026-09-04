/**
 * The WebSocket hub. Phones send commands, everyone receives state.
 *
 * Authentication happens during the HTTP upgrade rather than after the socket
 * opens, so an unpaired device never gets a connection it can send commands on.
 */
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { HoloxCore } from '../core/state.js';
import { parseCommand, type ServerMessage } from '../core/protocol.js';
import { logger } from '../logger.js';
import { AuthService, isLoopbackAddress } from './auth.js';

const log = logger('ws');

const HEARTBEAT_MS = 30_000;

interface Client extends WebSocket {
  alive?: boolean;
  label?: string;
}

function send(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify(message));
}

export function attachWebSocket(
  server: HttpServer,
  core: HoloxCore,
  auth: AuthService,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    const loopback = isLoopbackAddress(req.socket.remoteAddress ?? undefined);
    const token = url.searchParams.get('token') ?? undefined;
    if (!auth.verify(token, loopback)) {
      log.warn(`rejected unpaired connection from ${req.socket.remoteAddress}`);
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const client = ws as Client;
      client.label = loopback ? 'tv' : (url.searchParams.get('label') ?? 'phone');
      wss.emit('connection', client, req);
    });
  });

  wss.on('connection', (socket: Client) => {
    log.info(`${socket.label} connected (${wss.clients.size} total)`);
    socket.alive = true;
    socket.on('pong', () => {
      socket.alive = true;
    });

    const unsubscribe = core.subscribe((state) => send(socket, { t: 'state', state }));

    socket.on('message', (data) => {
      const command = parseCommand(data.toString());
      if (!command) {
        send(socket, { t: 'error', msg: 'unrecognised command' });
        return;
      }
      if (command.t === 'ping') {
        send(socket, { t: 'pong' });
        return;
      }
      void core.handle(command).catch((err: unknown) => {
        log.error(`command ${command.t} failed`, err);
        send(socket, { t: 'error', msg: `${command.t} failed` });
      });
    });

    socket.on('close', () => {
      unsubscribe();
      log.info(`${socket.label} disconnected`);
    });

    socket.on('error', (err) => log.debug('socket error', err));
  });

  // Drop sockets that stopped answering, e.g. a phone that walked out of range.
  const heartbeat = setInterval(() => {
    for (const client of wss.clients as Set<Client>) {
      if (client.alive === false) {
        client.terminate();
        continue;
      }
      client.alive = false;
      client.ping();
    }
  }, HEARTBEAT_MS);

  wss.on('close', () => clearInterval(heartbeat));
  return wss;
}
