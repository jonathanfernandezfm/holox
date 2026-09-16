/**
 * The state machine every client renders from.
 *
 * One process owns all of it, so a second phone (or a TV remote later) always
 * sees a consistent view and there is exactly one place to debug.
 */
import type { BrowserBridge } from '../browser/cdp.js';
import { HOME_ID, CAST_ID } from '../browser/cdp.js';
import type { InputController } from '../browser/input.js';
import type { PlaybackProbe } from '../browser/probe.js';
import type { WindowsControls } from '../system/windows.js';
import type { SourceConfig } from '../config.js';
import { canSearch, performSearch } from '../browser/adapters/index.js';
import { hostOf } from '../browser/guard.js';
import {
  EMPTY_PLAYBACK,
  NO_CAPABILITIES,
  type Command,
  type HoloxState,
  type PlaybackState,
  type SourceSummary,
} from './protocol.js';
import { logger } from '../logger.js';

const log = logger('core');

/** Twice a second: fast enough for a smooth seek bar, cheap enough to ignore. */
const POLL_INTERVAL_MS = 500;
/** How long "blocked a pop-up" stays on the phone. */
const NOTICE_MS = 4000;
/** Relative jump used by the remote's skip buttons. */
const SKIP_SECONDS = 15;

/** Commands that change which tab is active, and so must not overlap. */
const NAVIGATION_COMMANDS: ReadonlySet<Command['t']> = new Set([
  'source.open',
  'source.home',
  'nav.back',
  'nav.reload',
  'cast.url',
  'search',
]);

/**
 * Commands whose effect depends on the order they land in. The phone's keyboard
 * mirrors a field by sending backspaces and then the replacement text; run
 * concurrently, the insert can reach the page before the deletions do and the
 * search box ends up holding the two interleaved.
 */
const TEXT_COMMANDS: ReadonlySet<Command['t']> = new Set(['key', 'text']);

type Listener = (state: HoloxState) => void;

export class HoloxCore {
  private listeners = new Set<Listener>();
  private warm = new Set<string>();
  private playback: PlaybackState = EMPTY_PLAYBACK;
  private hint: string | null = null;
  private hasVideo = false;
  private poller: NodeJS.Timeout | null = null;
  private navQueue: Promise<unknown> = Promise.resolve();
  private textQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly bridge: BrowserBridge,
    private readonly input: InputController,
    private readonly probe: PlaybackProbe,
    private readonly controls: WindowsControls,
    private readonly sources: SourceConfig[],
  ) {
    this.bridge.on('activated', () => {
      this.playback = EMPTY_PLAYBACK;
      this.hint = null;
      void this.input.refreshViewport().then(() => this.input.centre());
      this.broadcast();
    });
    this.bridge.on('load', () => {
      void this.input.refreshViewport();
    });
    this.bridge.on('connected', () => this.broadcast());
    this.bridge.on('blocked', (url: string) => {
      const host = hostOf(url);
      const notice = host ? `blocked ${host}` : 'blocked a pop-up';
      this.setHint(notice);
      setTimeout(() => {
        if (this.hint === notice) this.setHint(null);
      }, NOTICE_MS).unref();
    });
  }

  start(): void {
    this.poller = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
  }

  stop(): void {
    if (this.poller) clearInterval(this.poller);
    this.poller = null;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  private broadcast(): void {
    const state = this.snapshot();
    for (const listener of this.listeners) listener(state);
  }

  /** Polling is skipped entirely when no phone is connected or we sit on the launcher. */
  private async poll(): Promise<void> {
    if (this.listeners.size === 0) return;
    if (!this.bridge.isConnected) return;

    const active = this.bridge.activeSourceId;
    if (!active || active === HOME_ID) {
      if (this.playback.state !== 'none') {
        this.playback = EMPTY_PLAYBACK;
        this.hasVideo = false;
        this.broadcast();
      }
      return;
    }

    const next = await this.probe.read();
    const changed =
      next.state !== this.playback.state ||
      Math.abs(next.position - this.playback.position) > 0.4 ||
      next.duration !== this.playback.duration ||
      next.title !== this.playback.title;

    this.hasVideo = next.state !== 'none';
    if (changed) {
      this.playback = next;
      this.broadcast();
    }

    // A source that will not load otherwise just shows the browser's own error
    // page on the TV and says nothing on the phone. Only checked when there is
    // no video, so a playing source costs nothing extra.
    if (!this.hasVideo) {
      const error = await this.probe.readLoadError();
      if (error) {
        const source = this.findSource(active);
        this.setHint(
          source
            ? `${source.name} is not responding (${error}). Check that it is running at ${source.url}`
            : `this page did not load (${error})`,
        );
      }
    }
  }

  private findSource(id: string): SourceConfig | undefined {
    return this.sources.find((s) => s.id === id);
  }

  /**
   * Where a typed query should go. When sitting on the launcher we fall through
   * to the first source that supports search, so searching from the sofa works
   * without picking a tile first.
   */
  private searchTarget(): SourceConfig | undefined {
    const active = this.bridge.activeSourceId;
    if (active && active !== HOME_ID && active !== CAST_ID) {
      const source = this.findSource(active);
      if (source && canSearch(source)) return source;
    }
    return this.sources.find((s) => canSearch(s));
  }

  snapshot(): HoloxState {
    const active = this.bridge.activeSourceId;
    const onHome = !active || active === HOME_ID;
    const target = this.searchTarget();

    const summaries: SourceSummary[] = this.sources.map((s) => ({
      id: s.id,
      name: s.name,
      color: s.color,
      icon: s.icon,
      warm: this.warm.has(s.id),
    }));

    return {
      browserConnected: this.bridge.isConnected,
      source: onHome ? null : active,
      sources: summaries,
      playback: this.playback,
      capabilities: onHome
        ? { ...NO_CAPABILITIES, search: Boolean(target) }
        : {
            search: Boolean(target),
            transport: this.hasVideo,
            seek: this.hasVideo && this.playback.duration > 0,
          },
      hint: this.hint,
    };
  }

  /**
   * Two independent queues, because two kinds of command care about order.
   *
   * Navigation: each one changes which tab is active, and `activeId` only
   * updates once the tab has been created and attached — so an overlapping
   * command lands on the previous source. Tapping a tile and immediately
   * searching used to search the wrong site because of this.
   *
   * Text entry: keystrokes have to reach the page in the order they were typed.
   *
   * They are separate so a burst of typing does not stall behind a page load,
   * and neither one holds up the pointer or the media controls, which are high
   * frequency and order-independent.
   */
  async handle(command: Command): Promise<void> {
    if (NAVIGATION_COMMANDS.has(command.t)) return this.enqueue('navQueue', command);
    if (TEXT_COMMANDS.has(command.t)) return this.enqueue('textQueue', command);
    return this.dispatch(command);
  }

  private enqueue(queue: 'navQueue' | 'textQueue', command: Command): Promise<void> {
    // Both arms run the command: one failure must not wedge the queue shut.
    const next = this[queue].then(
      () => this.dispatch(command),
      () => this.dispatch(command),
    );
    this[queue] = next.catch(() => undefined);
    return next;
  }

  private async dispatch(command: Command): Promise<void> {
    switch (command.t) {
      case 'pointer.move':
        await this.input.move(command.dx, command.dy);
        return;
      case 'pointer.tap':
        await this.input.tap(command.button ?? 'left');
        return;
      case 'pointer.down':
      case 'pointer.up':
        return;
      case 'pointer.scroll':
        await this.input.scroll(command.dy);
        return;
      case 'key':
        await this.input.key(command.key, command.repeat ?? 1);
        return;
      case 'text':
        await this.input.text(command.value);
        return;

      case 'search':
        await this.runSearch(command.q);
        return;

      case 'source.open': {
        const source = this.findSource(command.id);
        if (!source) {
          this.setHint(`no source called "${command.id}"`);
          return;
        }
        this.warm.add(source.id);
        await this.bridge.openSource(source.id, source.url);
        return;
      }
      case 'source.home':
        await this.bridge.goHome();
        return;
      case 'nav.back': {
        // On a TV, back means "up one level": step back through the page's own
        // history if there is any, otherwise return to the launcher.
        const steppedBack = await this.bridge.back();
        if (!steppedBack) await this.bridge.goHome();
        return;
      }
      case 'nav.reload':
        await this.bridge.reload();
        return;

      case 'media.toggle': {
        const ok = await this.probe.toggle();
        if (!ok) this.setHint('no video found on this page');
        return;
      }
      case 'media.seek': {
        const to = command.to ?? this.playback.position + (command.delta ?? SKIP_SECONDS);
        const ok = await this.probe.seekTo(to);
        if (!ok) this.setHint('this player does not expose seeking');
        return;
      }
      case 'media.fullscreen':
        await this.probe.toggleFullscreen();
        return;

      case 'volume.up':
        this.controls.volumeUp();
        return;
      case 'volume.down':
        this.controls.volumeDown();
        return;
      case 'volume.mute':
        this.controls.volumeMute();
        return;

      case 'cast.url':
        this.warm.add(CAST_ID);
        await this.bridge.cast(command.url);
        return;

      case 'display.off':
        this.controls.displayOff();
        return;

      case 'ping':
        return;
    }
  }

  private async runSearch(query: string): Promise<void> {
    const trimmed = query.trim();
    if (!trimmed) return;

    const target = this.searchTarget();
    if (!target) {
      this.setHint('none of your sources support typed search');
      return;
    }

    this.warm.add(target.id);
    const outcome = await performSearch(this.bridge, target, trimmed);
    log.info(`search "${trimmed}" on ${target.id}: ${outcome}`);
    this.setHint(
      outcome === 'failed'
        ? 'could not find a search box - focus one on screen and use the keyboard'
        : null,
    );
  }

  private setHint(hint: string | null): void {
    if (this.hint === hint) return;
    this.hint = hint;
    this.broadcast();
  }
}
