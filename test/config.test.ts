import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSources } from '../src/config.js';

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'holox-cfg-'));
  path = join(dir, 'sources.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(value: unknown): void {
  writeFileSync(path, JSON.stringify(value), 'utf8');
}

describe('loadSources', () => {
  it('writes a starter file when none exists, and it is valid', () => {
    expect(existsSync(path)).toBe(false);
    const sources = loadSources(path);
    expect(existsSync(path)).toBe(true);
    expect(sources.length).toBeGreaterThan(0);
  });

  it('applies defaults for colour and icon', () => {
    write({ sources: [{ id: 'x', name: 'X', url: 'https://x.test' }] });
    const [source] = loadSources(path);
    expect(source?.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(source?.icon).toBeTruthy();
  });

  it('leaves a source free to navigate anywhere unless it opts into stayOnSite', () => {
    write({
      sources: [
        { id: 'free', name: 'Free', url: 'https://x.test' },
        { id: 'locked', name: 'Locked', url: 'https://y.test', stayOnSite: true },
      ],
    });
    const [free, locked] = loadSources(path);
    expect(free?.stayOnSite).toBe(false);
    expect(locked?.stayOnSite).toBe(true);
  });

  it('rejects a non kebab-case id', () => {
    write({ sources: [{ id: 'Not Valid', name: 'X', url: 'https://x.test' }] });
    expect(() => loadSources(path)).toThrow(/kebab-case/);
  });

  it('rejects a url that is not a url', () => {
    write({ sources: [{ id: 'x', name: 'X', url: 'nope' }] });
    expect(() => loadSources(path)).toThrow();
  });

  it('rejects duplicate ids, which would make tab routing ambiguous', () => {
    write({
      sources: [
        { id: 'x', name: 'One', url: 'https://one.test' },
        { id: 'x', name: 'Two', url: 'https://two.test' },
      ],
    });
    expect(() => loadSources(path)).toThrow(/duplicate/);
  });

  it('rejects a malformed colour', () => {
    write({ sources: [{ id: 'x', name: 'X', url: 'https://x.test', color: 'red' }] });
    expect(() => loadSources(path)).toThrow();
  });

  it('names the offending field in the error', () => {
    write({ sources: [{ id: 'x', name: 'X', url: 'nope' }] });
    expect(() => loadSources(path)).toThrow(/url/);
  });

  it('accepts an empty list', () => {
    write({ sources: [] });
    expect(loadSources(path)).toEqual([]);
  });
});
