/**
 * The wire protocol between the phone remote and the holox server.
 *
 * Phone -> server messages are untrusted input, so they are parsed with zod.
 * Server -> phone messages are constructed by us and typed only.
 */
import { z } from 'zod';

/** Keys the remote is allowed to synthesise. Deliberately a closed set. */
export const ALLOWED_KEYS = [
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Enter', 'Escape', 'Backspace', 'Tab', 'Home', 'End',
  'PageUp', 'PageDown', ' ', 'f', 'm', 'c',
] as const;

export const CommandSchema = z.discriminatedUnion('t', [
  // Pointer: high frequency, fire-and-forget.
  z.object({ t: z.literal('pointer.move'), dx: z.number().finite(), dy: z.number().finite() }),
  z.object({ t: z.literal('pointer.tap'), button: z.enum(['left', 'right']).optional() }),
  z.object({ t: z.literal('pointer.down') }),
  z.object({ t: z.literal('pointer.up') }),
  z.object({ t: z.literal('pointer.scroll'), dy: z.number().finite() }),

  // Text entry. `repeat` lets the remote clear a field in one frame instead of
  // one per character; capped so a bad frame cannot hold the queue open.
  z.object({ t: z.literal('key'), key: z.enum(ALLOWED_KEYS), repeat: z.number().int().min(1).max(64).optional() }),
  z.object({ t: z.literal('text'), value: z.string().max(500) }),
  z.object({ t: z.literal('search'), q: z.string().max(200) }),

  // Navigation between sources.
  z.object({ t: z.literal('source.open'), id: z.string().max(64) }),
  z.object({ t: z.literal('source.home') }),
  z.object({ t: z.literal('nav.back') }),
  z.object({ t: z.literal('nav.reload') }),

  // Playback.
  z.object({ t: z.literal('media.toggle') }),
  z.object({ t: z.literal('media.seek'), delta: z.number().finite().optional(), to: z.number().finite().optional() }),
  z.object({ t: z.literal('media.fullscreen') }),

  // System volume (step based, like a real TV remote — there is no readback).
  z.object({ t: z.literal('volume.up') }),
  z.object({ t: z.literal('volume.down') }),
  z.object({ t: z.literal('volume.mute') }),

  // Open an arbitrary URL on the TV (phone share-sheet target).
  z.object({ t: z.literal('cast.url'), url: z.string().url().max(2048) }),

  z.object({ t: z.literal('display.off') }),
  z.object({ t: z.literal('ping') }),
]);

export type Command = z.infer<typeof CommandSchema>;

export interface PlaybackState {
  state: 'playing' | 'paused' | 'none';
  /** Seconds. */
  position: number;
  /** Seconds. 0 when unknown or live. */
  duration: number;
  title: string | null;
}

export interface Capabilities {
  /** Typed search can be injected into this source's own search box. */
  search: boolean;
  /** Play/pause is wired up. */
  transport: boolean;
  /** Position is readable and seeking works. */
  seek: boolean;
}

export interface SourceSummary {
  id: string;
  name: string;
  color: string;
  icon: string;
  /** False until the source's tab has been opened at least once. */
  warm: boolean;
}

export interface HoloxState {
  /** Whether the server currently has a live CDP connection to the browser. */
  browserConnected: boolean;
  /** id of the active source, or null when sitting on the launcher. */
  source: string | null;
  sources: SourceSummary[];
  playback: PlaybackState;
  capabilities: Capabilities;
  /** Human-readable explanation when a capability is missing. */
  hint: string | null;
}

export type ServerMessage =
  | { t: 'state'; state: HoloxState }
  | { t: 'toast'; msg: string; kind?: 'info' | 'error' }
  | { t: 'pong' }
  | { t: 'error'; msg: string };

export const EMPTY_PLAYBACK: PlaybackState = {
  state: 'none', position: 0, duration: 0, title: null,
};

export const NO_CAPABILITIES: Capabilities = {
  search: false, transport: false, seek: false,
};

/** Parse an untrusted frame from a phone. Returns null when invalid. */
export function parseCommand(raw: string): Command | null {
  if (raw.length > 4096) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = CommandSchema.safeParse(json);
  return result.success ? result.data : null;
}
