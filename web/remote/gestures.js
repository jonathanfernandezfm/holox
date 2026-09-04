/*
 * Gesture recognition and layout context, kept free of the DOM so both can be
 * tested. Everything here is a pure function of numbers the caller measured.
 */

/** A touch that wandered this far was aiming the cursor, not pressing. */
export const SLOP_PX = 10;
/** Longer than this and a still touch stopped being a tap. */
export const TAP_MS = 250;
/** A still touch held this long is a right click. Must exceed TAP_MS. */
export const LONGPRESS_MS = 450;

/**
 * Whether the long-press timer should still be allowed to fire a right click.
 * Two fingers are excluded: that combination is already a scroll or a
 * two-finger tap, and firing here would double up.
 *
 * @param {{ pointers: number, travel: number }} g
 */
export function longPressArmed(g) {
  return g.pointers === 1 && g.travel < SLOP_PX;
}

/**
 * What a finished touch turns out to have been.
 *
 * @param {{ pointers: number, travel: number, durationMs: number, longPressFired: boolean }} g
 * @returns {'tap' | 'rightclick' | 'none'}
 */
export function recogniseRelease(g) {
  // The long press already fired on its timer; releasing must not click again.
  if (g.longPressFired) return 'none';
  if (g.travel >= SLOP_PX || g.durationMs >= TAP_MS) return 'none';
  return g.pointers >= 2 ? 'rightclick' : 'tap';
}

/**
 * Which layout the remote belongs in. Sticky by design: playback starting
 * moves you to `watch`, and pausing leaves you there, because pausing is when
 * you are most likely to be reaching for a control.
 *
 * @param {{ context: 'browse' | 'watch', manual: 'browse' | 'watch' | null }} prev
 * @param {{ transport: boolean, playing: boolean }} state
 */
export function nextContext(prev, state) {
  // No video at all: nothing to watch, and any pin is stale.
  if (!state.transport) return { context: 'browse', manual: null };
  if (prev.manual) return { context: prev.manual, manual: prev.manual };
  if (state.playing) return { context: 'watch', manual: null };
  return { context: prev.context === 'watch' ? 'watch' : 'browse', manual: null };
}

/** Pin the context to the user's choice until the video goes away. */
export function pinContext(prev, choice) {
  return { context: choice, manual: choice };
}

/**
 * Where along the scrub track a touch landed, as 0..1.
 *
 * @param {number} clientX
 * @param {{ left: number, width: number }} rect
 */
export function seekFraction(clientX, rect) {
  if (rect.width <= 0) return 0;
  const ratio = (clientX - rect.left) / rect.width;
  return ratio < 0 ? 0 : ratio > 1 ? 1 : ratio;
}
