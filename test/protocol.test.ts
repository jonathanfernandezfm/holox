import { describe, expect, it } from 'vitest';
import { parseCommand } from '../src/core/protocol.js';

describe('parseCommand', () => {
  it('accepts a well formed command', () => {
    expect(parseCommand('{"t":"pointer.move","dx":3,"dy":-2}')).toEqual({
      t: 'pointer.move', dx: 3, dy: -2,
    });
  });

  it('rejects malformed json', () => {
    expect(parseCommand('{nope')).toBeNull();
  });

  it('rejects an unknown command type', () => {
    expect(parseCommand('{"t":"rm -rf"}')).toBeNull();
  });

  it('rejects a command missing required fields', () => {
    expect(parseCommand('{"t":"pointer.move","dx":3}')).toBeNull();
  });

  it('rejects non-finite pointer deltas', () => {
    // JSON has no Infinity literal, but 1e999 parses to it.
    expect(parseCommand('{"t":"pointer.move","dx":1e999,"dy":0}')).toBeNull();
  });

  it('only allows keys from the closed set', () => {
    expect(parseCommand('{"t":"key","key":"ArrowUp"}')).toEqual({ t: 'key', key: 'ArrowUp' });
    expect(parseCommand('{"t":"key","key":"F12"}')).toBeNull();
  });

  it('accepts a repeat count on a key, and rejects an unbounded one', () => {
    expect(parseCommand('{"t":"key","key":"Backspace","repeat":8}')).toEqual({
      t: 'key', key: 'Backspace', repeat: 8,
    });
    expect(parseCommand('{"t":"key","key":"Backspace","repeat":10000}')).toBeNull();
    expect(parseCommand('{"t":"key","key":"Backspace","repeat":0}')).toBeNull();
    expect(parseCommand('{"t":"key","key":"Backspace","repeat":1.5}')).toBeNull();
  });

  it('rejects oversized frames before parsing them', () => {
    const huge = `{"t":"text","value":"${'a'.repeat(8000)}"}`;
    expect(parseCommand(huge)).toBeNull();
  });

  it('caps text length', () => {
    expect(parseCommand(`{"t":"text","value":"${'a'.repeat(600)}"}`)).toBeNull();
  });

  it('requires cast urls to be urls', () => {
    expect(parseCommand('{"t":"cast.url","url":"not-a-url"}')).toBeNull();
    expect(parseCommand('{"t":"cast.url","url":"https://example.com/x"}')).toEqual({
      t: 'cast.url', url: 'https://example.com/x',
    });
  });
});
