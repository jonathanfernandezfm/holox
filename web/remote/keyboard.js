/*
 * Turning what you typed on the phone into what the TV should receive.
 *
 * The phone's own keyboard is the only comfortable one in the room, so the
 * remote mirrors a plain text field onto whatever is focused on the TV. Sites
 * that filter as you type — Netflix, YouTube, Jellyfin — then behave exactly as
 * they would if you were typing at the laptop.
 *
 * Mirroring is a diff, not a resend: we track what the TV is holding and emit
 * only the difference. Kept DOM-free so it can be tested.
 */

/** Matches the server's cap on `key.repeat`. */
export const MAX_REPEAT = 64;
/** Matches the server's cap on `text.value`. */
export const MAX_TEXT = 500;

/**
 * The commands that take the TV's field from `prev` to `next`.
 *
 * Only the tail is ever rewritten: we backspace to the point where the two
 * strings stop agreeing and retype from there. That is correct wherever the
 * edit happened on the phone, and it keeps the TV's caret at the end of the
 * field, which is the only position we can rely on.
 *
 * Compared by code point, so an emoji is one backspace rather than two broken
 * halves. Multi-code-point clusters (flags, skin tones) can still cost more
 * backspaces than the TV needs; they are not what anyone searches with.
 *
 * @param {string} prev what the TV is currently holding
 * @param {string} next what the phone's field now says
 * @returns {Array<object>} commands to send, in order
 */
export function keystrokesFor(prev, next) {
  const before = Array.from(prev);
  const after = Array.from(next);

  let common = 0;
  while (common < before.length && common < after.length && before[common] === after[common]) {
    common += 1;
  }

  return [
    ...backspaces(before.length - common),
    ...inserts(after.slice(common).join('')),
  ];
}

/** Backspace presses, chunked into frames the server will accept. */
export function backspaces(count) {
  const commands = [];
  for (let left = count; left > 0; left -= MAX_REPEAT) {
    commands.push({ t: 'key', key: 'Backspace', repeat: Math.min(left, MAX_REPEAT) });
  }
  return commands;
}

/** Text frames, chunked the same way. Split on code points, never mid-pair. */
function inserts(value) {
  const points = Array.from(value);
  const commands = [];
  for (let i = 0; i < points.length; i += MAX_TEXT) {
    commands.push({ t: 'text', value: points.slice(i, i + MAX_TEXT).join('') });
  }
  return commands;
}
