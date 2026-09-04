/*
 * The remote's pieces of real logic, tested away from the DOM: which gesture a
 * touch turned out to be, which layout the remote should be in, and what the
 * keyboard has to send to keep the TV's field matching the phone's.
 * Plain JS because it imports the browser bundle, which is not typechecked.
 */
import { describe, expect, it } from 'vitest';
import {
  LONGPRESS_MS,
  SLOP_PX,
  TAP_MS,
  longPressArmed,
  nextContext,
  pinContext,
  recogniseRelease,
  seekFraction,
} from '../web/remote/gestures.js';
import { MAX_REPEAT, backspaces, keystrokesFor } from '../web/remote/keyboard.js';

const release = (over = {}) => ({
  pointers: 1, travel: 0, durationMs: 100, longPressFired: false, ...over,
});

describe('recogniseRelease', () => {
  it('a quick still touch is a left click', () => {
    expect(recogniseRelease(release())).toBe('tap');
  });

  it('a touch that travelled was a cursor move, not a click', () => {
    expect(recogniseRelease(release({ travel: SLOP_PX }))).toBe('none');
  });

  it('a slow touch is not a click either', () => {
    expect(recogniseRelease(release({ durationMs: TAP_MS }))).toBe('none');
  });

  it('two fingers tapped together is a right click', () => {
    expect(recogniseRelease(release({ pointers: 2 }))).toBe('rightclick');
  });

  it('two fingers that moved was a scroll, so nothing fires on release', () => {
    expect(recogniseRelease(release({ pointers: 2, travel: 40 }))).toBe('none');
  });

  it('does not double fire when the long press already right clicked', () => {
    expect(recogniseRelease(release({ longPressFired: true }))).toBe('none');
  });
});

describe('longPressArmed', () => {
  it('arms for one still finger', () => {
    expect(longPressArmed({ pointers: 1, travel: 0 })).toBe(true);
  });

  it('does not arm once the finger has wandered', () => {
    expect(longPressArmed({ pointers: 1, travel: SLOP_PX })).toBe(false);
  });

  it('does not arm for two fingers: that is a scroll or a right click', () => {
    expect(longPressArmed({ pointers: 2, travel: 0 })).toBe(false);
  });

  it('waits longer than a tap, so the two never collide', () => {
    expect(LONGPRESS_MS).toBeGreaterThan(TAP_MS);
  });
});

describe('nextContext', () => {
  const browsing = { context: 'browse', manual: null };

  it('goes to watch when playback starts', () => {
    expect(nextContext(browsing, { transport: true, playing: true }))
      .toEqual({ context: 'watch', manual: null });
  });

  it('stays in watch through a pause', () => {
    const watching = { context: 'watch', manual: null };
    expect(nextContext(watching, { transport: true, playing: false }))
      .toEqual({ context: 'watch', manual: null });
  });

  it('returns to browse when the video goes away', () => {
    const watching = { context: 'watch', manual: null };
    expect(nextContext(watching, { transport: false, playing: false }))
      .toEqual({ context: 'browse', manual: null });
  });

  it('does not jump to watch for a video that is merely present and paused', () => {
    expect(nextContext(browsing, { transport: true, playing: false }))
      .toEqual({ context: 'browse', manual: null });
  });

  it('a pinned choice survives playback starting', () => {
    const pinned = pinContext(browsing, 'browse');
    expect(nextContext(pinned, { transport: true, playing: true }))
      .toEqual({ context: 'browse', manual: 'browse' });
  });

  it('the pin is forgotten once the video ends, so the next one auto switches', () => {
    const pinned = pinContext({ context: 'watch', manual: null }, 'browse');
    const afterEnd = nextContext(pinned, { transport: false, playing: false });
    expect(afterEnd).toEqual({ context: 'browse', manual: null });
    expect(nextContext(afterEnd, { transport: true, playing: true }).context).toBe('watch');
  });
});

describe('seekFraction', () => {
  const rect = { left: 20, width: 200 };

  it('maps a position on the track to a fraction of the duration', () => {
    expect(seekFraction(120, rect)).toBeCloseTo(0.5);
  });

  it('clamps a drag that ran off either end', () => {
    expect(seekFraction(-500, rect)).toBe(0);
    expect(seekFraction(9999, rect)).toBe(1);
  });

  it('survives a zero width track instead of returning NaN', () => {
    expect(seekFraction(50, { left: 20, width: 0 })).toBe(0);
  });
});

describe('keystrokesFor', () => {
  const bs = (n) => ({ t: 'key', key: 'Backspace', repeat: n });
  const text = (v) => ({ t: 'text', value: v });

  it('sends nothing when the field did not change', () => {
    expect(keystrokesFor('dune', 'dune')).toEqual([]);
  });

  it('sends only the new characters while typing', () => {
    expect(keystrokesFor('du', 'dune')).toEqual([text('ne')]);
  });

  it('backspaces what was deleted', () => {
    expect(keystrokesFor('dune', 'du')).toEqual([bs(2)]);
  });

  it('rewinds to the edit and retypes the tail', () => {
    // The caret on the TV only ever sits at the end, so a mid-string edit has
    // to be replayed as a delete back to it plus everything after.
    expect(keystrokesFor('duna', 'dune')).toEqual([bs(1), text('e')]);
    expect(keystrokesFor('the office', 'the orville')).toEqual([bs(5), text('rville')]);
  });

  it('deletes before it inserts, so the two cannot interleave', () => {
    const [first, second] = keystrokesFor('abc', 'axy');
    expect(first.t).toBe('key');
    expect(second.t).toBe('text');
  });

  it('clears the whole field when the phone field is emptied', () => {
    expect(keystrokesFor('dune', '')).toEqual([bs(4)]);
  });

  it('types the lot when the TV is believed empty', () => {
    expect(keystrokesFor('', 'severance')).toEqual([text('severance')]);
  });

  it('counts an emoji as one backspace, not two broken halves', () => {
    expect(keystrokesFor('hi🍿', 'hi')).toEqual([bs(1)]);
  });

  it('keeps accents intact rather than treating them as a difference', () => {
    expect(keystrokesFor('espa', 'españa')).toEqual([text('ña')]);
  });

  it('splits a long delete into frames the server will accept', () => {
    const commands = keystrokesFor('x'.repeat(MAX_REPEAT + 5), '');
    expect(commands).toEqual([bs(MAX_REPEAT), bs(5)]);
  });
});

describe('backspaces', () => {
  it('is nothing for a count of zero', () => {
    expect(backspaces(0)).toEqual([]);
  });

  it('never exceeds the repeat the server allows', () => {
    for (const command of backspaces(200)) {
      expect(command.repeat).toBeLessThanOrEqual(MAX_REPEAT);
      expect(command.repeat).toBeGreaterThan(0);
    }
    const total = backspaces(200).reduce((sum, c) => sum + c.repeat, 0);
    expect(total).toBe(200);
  });
});
