/**
 * Pairing.
 *
 * The trust rule is positional: anything connecting over loopback is the TV
 * itself and is trusted implicitly, so the launcher never has to pair. Anything
 * arriving over the LAN is a phone and must present a token it got by scanning
 * the QR code on screen.
 *
 * This is not defence against a determined attacker on your network. It stops
 * the service from being an open "navigate my TV anywhere" endpoint that any
 * device or script on the LAN can drive, which is the actual risk here.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ROOT } from '../config.js';
import { logger } from '../logger.js';

const log = logger('auth');

/** Unambiguous alphabet: no O/0, no I/1/l. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

interface StoredToken {
  token: string;
  label: string;
  created: string;
}

export class AuthService {
  private tokens: StoredToken[] = [];
  private code = '';
  private readonly path: string;

  constructor(
    private readonly enabled: boolean,
    path = resolve(ROOT, '.holox', 'tokens.json'),
  ) {
    this.path = path;
    this.load();
    this.rotateCode();
  }

  get pairingCode(): string {
    return this.code;
  }

  get pairedCount(): number {
    return this.tokens.length;
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
      if (Array.isArray(parsed)) this.tokens = parsed as StoredToken[];
      log.info(`${this.tokens.length} paired device(s)`);
    } catch (err) {
      log.warn('token store unreadable; starting empty', err);
      this.tokens = [];
    }
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, `${JSON.stringify(this.tokens, null, 2)}\n`, 'utf8');
  }

  rotateCode(): void {
    const bytes = randomBytes(CODE_LENGTH);
    let next = '';
    for (let i = 0; i < CODE_LENGTH; i += 1) {
      next += CODE_ALPHABET[(bytes[i] as number) % CODE_ALPHABET.length];
    }
    this.code = next;
  }

  /** Exchange the on-screen code for a long-lived token. */
  pair(submittedCode: string, label: string): string | null {
    if (!this.enabled) return 'auth-disabled';
    if (!constantTimeEquals(submittedCode.trim().toUpperCase(), this.code)) return null;

    const token = randomBytes(24).toString('hex');
    this.tokens.push({ token, label: label.slice(0, 60) || 'phone', created: new Date().toISOString() });
    this.save();
    // A code is good for exactly one device; the TV shows the next one.
    this.rotateCode();
    log.info(`paired "${label}"`);
    return token;
  }

  verify(token: string | undefined, isLoopback: boolean): boolean {
    if (!this.enabled) return true;
    if (isLoopback) return true;
    if (!token) return false;
    return this.tokens.some((stored) => constantTimeEquals(stored.token, token));
  }

  revokeAll(): void {
    this.tokens = [];
    this.save();
    this.rotateCode();
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Treats IPv6-mapped IPv4 loopback the same as plain 127.0.0.1. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalised = address.replace(/^::ffff:/, '');
  return normalised === '127.0.0.1' || normalised === '::1' || normalised === 'localhost';
}
