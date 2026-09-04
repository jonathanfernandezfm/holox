/**
 * Generic playback detection.
 *
 * Almost every site — Jellyfin, YouTube, and the large majority of streaming
 * front-ends — drives an HTML5 <video> element. Reading that element directly
 * means play/pause, position and seeking work on a brand new source without
 * anyone writing an adapter for it. Adapters exist to add typed search and to
 * paper over sites that hide their player; they are never required for transport.
 */
import type { BrowserBridge } from './cdp.js';
import type { PlaybackState } from '../core/protocol.js';
import { EMPTY_PLAYBACK } from '../core/protocol.js';

/**
 * Picks the largest video that has actually loaded something. Sites frequently
 * keep hidden 1x1 <video> elements around for preloading or ads, so "largest
 * with a source" beats "first in the document".
 */
const FIND_VIDEO = `
  const all = Array.from(document.querySelectorAll('video'));
  const usable = all.filter((v) => v.readyState > 0 || v.currentSrc || v.src);
  usable.sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight));
  const v = usable[0];
`;

function withVideo(body: string): string {
  return `(() => { ${FIND_VIDEO} if (!v) return null; ${body} })()`;
}

interface RawPlayback {
  position: number;
  duration: number;
  paused: boolean;
  title: string | null;
}

export class PlaybackProbe {
  constructor(private readonly bridge: BrowserBridge) {}

  async read(): Promise<PlaybackState> {
    const raw = await this.bridge.evaluateInFrames<RawPlayback>(
      withVideo(`return {
        position: Number.isFinite(v.currentTime) ? v.currentTime : 0,
        duration: Number.isFinite(v.duration) ? v.duration : 0,
        paused: v.paused,
        title: document.title || null,
      };`),
    );
    if (!raw) return EMPTY_PLAYBACK;
    return {
      state: raw.paused ? 'paused' : 'playing',
      position: raw.position,
      duration: raw.duration,
      title: raw.title,
    };
  }

  async toggle(): Promise<boolean> {
    const ok = await this.bridge.evaluateInFrames<boolean>(
      withVideo(`if (v.paused) { v.play(); } else { v.pause(); } return true;`),
    );
    return ok === true;
  }

  /** Absolute seek in seconds; the caller resolves relative jumps first. */
  async seekTo(seconds: number): Promise<boolean> {
    const target = Math.max(0, seconds);
    const ok = await this.bridge.evaluateInFrames<boolean>(
      withVideo(`v.currentTime = Math.min(${target}, v.duration || ${target}); return true;`),
    );
    return ok === true;
  }

  async toggleFullscreen(): Promise<boolean> {
    const ok = await this.bridge.evaluateInFrames<boolean>(
      withVideo(`
        if (document.fullscreenElement) { document.exitFullscreen(); return true; }
        const target = v.closest('[data-fullscreen-target]') || v;
        (target.requestFullscreen || target.webkitRequestFullscreen).call(target);
        return true;`),
    );
    return ok === true;
  }

  /**
   * Detects Chromium's network error page and returns its error code.
   *
   * Matched structurally, on the `main-frame-error` element and the error code:
   * the visible heading is localised, so matching text would only work in one
   * language. Checked on the main frame only, since that is where a failed
   * navigation lands.
   */
  async readLoadError(): Promise<string | null> {
    return this.bridge.evaluate<string | null>(`(() => {
      if (!document.getElementById('main-frame-error')) return null;
      return document.querySelector('.error-code')?.textContent?.trim() || 'load failed';
    })()`);
  }

  /** True when a usable video exists, which is what gates transport in the UI. */
  async hasVideo(): Promise<boolean> {
    const found = await this.bridge.evaluateInFrames<boolean>(withVideo('return true;'));
    return found === true;
  }
}
