import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthService, isLoopbackAddress } from '../src/server/auth.js';

let dir: string;
let store: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'holox-'));
  store = join(dir, 'tokens.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('AuthService', () => {
  it('issues a token for the current code', () => {
    const auth = new AuthService(true, store);
    expect(auth.pair(auth.pairingCode, 'phone')).toBeTruthy();
  });

  it('rejects a wrong code', () => {
    const auth = new AuthService(true, store);
    expect(auth.pair('ZZZZZZ', 'phone')).toBeNull();
  });

  it('accepts the code case-insensitively', () => {
    const auth = new AuthService(true, store);
    expect(auth.pair(auth.pairingCode.toLowerCase(), 'phone')).toBeTruthy();
  });

  it('burns the code after one successful pairing', () => {
    const auth = new AuthService(true, store);
    const code = auth.pairingCode;
    expect(auth.pair(code, 'first')).toBeTruthy();
    expect(auth.pair(code, 'second')).toBeNull();
  });

  it('verifies a token it issued and refuses one it did not', () => {
    const auth = new AuthService(true, store);
    const token = auth.pair(auth.pairingCode, 'phone') as string;
    expect(auth.verify(token, false)).toBe(true);
    expect(auth.verify('deadbeef', false)).toBe(false);
    expect(auth.verify(undefined, false)).toBe(false);
  });

  it('trusts loopback without a token, because that is the TV itself', () => {
    const auth = new AuthService(true, store);
    expect(auth.verify(undefined, true)).toBe(true);
  });

  it('persists tokens across restarts', () => {
    const first = new AuthService(true, store);
    const token = first.pair(first.pairingCode, 'phone') as string;

    const second = new AuthService(true, store);
    expect(second.pairedCount).toBe(1);
    expect(second.verify(token, false)).toBe(true);
  });

  it('revokes everything on demand', () => {
    const auth = new AuthService(true, store);
    const token = auth.pair(auth.pairingCode, 'phone') as string;
    auth.revokeAll();
    expect(auth.verify(token, false)).toBe(false);
    expect(auth.pairedCount).toBe(0);
  });

  it('lets everything through when auth is disabled', () => {
    const auth = new AuthService(false, store);
    expect(auth.verify(undefined, false)).toBe(true);
  });

  it('generates codes from an unambiguous alphabet', () => {
    for (let i = 0; i < 60; i += 1) {
      const auth = new AuthService(true, join(dir, `t${i}.json`));
      expect(auth.pairingCode).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    }
  });
});

describe('isLoopbackAddress', () => {
  it('recognises the usual forms', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
  });

  it('rejects LAN addresses', () => {
    expect(isLoopbackAddress('192.168.1.44')).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });
});
