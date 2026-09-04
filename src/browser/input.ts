/**
 * Turns remote commands into synthetic browser input.
 *
 * CDP mouse events are delivered straight to the page and never move a real
 * cursor, so nothing would be visible on the TV. We therefore keep the cursor
 * position here and paint a matching overlay into the page. The overlay is
 * purely cosmetic — hover and clicks come from the dispatched events.
 */
import type { BrowserBridge, Viewport } from './cdp.js';
import { logger } from '../logger.js';

const log = logger('input');

interface KeySpec {
  code: string;
  vk: number;
  /** Printable text, when the key produces a character. */
  text?: string;
}

const KEYS: Record<string, KeySpec> = {
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Escape: { code: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', vk: 8 },
  Tab: { code: 'Tab', vk: 9 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
  PageUp: { code: 'PageUp', vk: 33 },
  PageDown: { code: 'PageDown', vk: 34 },
  ' ': { code: 'Space', vk: 32, text: ' ' },
  f: { code: 'KeyF', vk: 70, text: 'f' },
  m: { code: 'KeyM', vk: 77, text: 'm' },
  c: { code: 'KeyC', vk: 67, text: 'c' },
};

/**
 * Injected into the page to draw the cursor. Appends to the fullscreen element
 * when one is present, because the browser's top layer would otherwise cover it.
 *
 * The arrow is a clip-path on a plain div rather than inline SVG: sites that
 * enforce Trusted Types (YouTube among them) throw on any innerHTML assignment,
 * which silently killed the whole injection and left the trackpad moving an
 * invisible pointer. Nothing here touches innerHTML, so it works everywhere.
 * The stacked drop-shadows outline the arrow so it stays visible on white.
 */
function cursorScript(x: number, y: number): string {
  return `(() => {
  const host = document.fullscreenElement || document.documentElement;
  let el = document.getElementById('__holox-cursor');
  if (!el || el.parentNode !== host) {
    el && el.remove();
    el = document.createElement('div');
    el.id = '__holox-cursor';
    el.style.cssText = [
      'position:fixed', 'left:0', 'top:0', 'width:22px', 'height:26px',
      'z-index:2147483647', 'pointer-events:none', 'will-change:transform',
      'background:#fff',
      'clip-path:polygon(0% 0%, 0% 76%, 24% 58%, 40% 96%, 58% 88%, 42% 52%, 74% 48%)',
      'filter:drop-shadow(0 0 1px rgba(0,0,0,.9)) drop-shadow(0 1px 2px rgba(0,0,0,.55))',
      'transition:transform 70ms linear, opacity 200ms ease',
    ].join(';');
    host.appendChild(el);
  }
  el.style.opacity = '1';
  el.style.transform = 'translate3d(${x}px, ${y}px, 0)';
  clearTimeout(el.__fade);
  el.__fade = setTimeout(() => { el.style.opacity = '0'; }, 4000);
})()`;
}

export class InputController {
  private x = 640;
  private y = 360;
  private viewport: Viewport = { width: 1280, height: 720 };
  private cursorDirty = false;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(private readonly bridge: BrowserBridge) {}

  /** Re-read the viewport and recentre. Called on connect and on page load. */
  async refreshViewport(): Promise<void> {
    this.viewport = await this.bridge.viewport();
    this.x = Math.min(this.x, this.viewport.width - 4);
    this.y = Math.min(this.y, this.viewport.height - 4);
  }

  centre(): void {
    this.x = this.viewport.width / 2;
    this.y = this.viewport.height / 2;
    this.cursorDirty = true;
    this.scheduleFlush();
  }

  /**
   * Relative movement with a mild acceleration curve: slow drags stay precise,
   * fast flicks cross the screen without lifting a thumb.
   */
  async move(dx: number, dy: number): Promise<void> {
    const magnitude = Math.hypot(dx, dy);
    const gain = 1 + Math.min(2.5, magnitude / 12);
    this.x = clamp(this.x + dx * gain, 0, this.viewport.width - 1);
    this.y = clamp(this.y + dy * gain, 0, this.viewport.height - 1);

    const client = this.bridge.activeClient();
    if (!client) return;
    await client.Input.dispatchMouseEvent({
      type: 'mouseMoved', x: Math.round(this.x), y: Math.round(this.y), buttons: 0,
    }).catch(() => undefined);

    this.cursorDirty = true;
    this.scheduleFlush();
  }

  /** Cursor repaint is throttled so a 60Hz drag does not trigger 60 evaluates. */
  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (!this.cursorDirty) return;
      this.cursorDirty = false;
      void this.bridge.evaluate(cursorScript(Math.round(this.x), Math.round(this.y)));
    }, 50);
  }

  async tap(button: 'left' | 'right' = 'left'): Promise<void> {
    const client = this.bridge.activeClient();
    if (!client) return;
    const common = {
      x: Math.round(this.x), y: Math.round(this.y), button, clickCount: 1,
    } as const;
    try {
      await client.Input.dispatchMouseEvent({ ...common, type: 'mousePressed', buttons: button === 'left' ? 1 : 2 });
      await client.Input.dispatchMouseEvent({ ...common, type: 'mouseReleased', buttons: 0 });
    } catch (err) {
      log.debug('tap failed', err);
    }
  }

  async scroll(dy: number): Promise<void> {
    const client = this.bridge.activeClient();
    if (!client) return;
    await client.Input.dispatchMouseEvent({
      type: 'mouseWheel',
      x: Math.round(this.x),
      y: Math.round(this.y),
      deltaX: 0,
      deltaY: dy,
    }).catch(() => undefined);
  }

  /**
   * `repeat` presses the same key several times in one call. The phone uses it
   * to rewind a field it is mirroring, where sending one frame per character
   * would cost a round trip each and could interleave with the text that
   * follows.
   */
  async key(name: string, repeat = 1): Promise<void> {
    const spec = KEYS[name];
    const client = this.bridge.activeClient();
    if (!spec || !client) return;
    const base = {
      key: name,
      code: spec.code,
      windowsVirtualKeyCode: spec.vk,
      nativeVirtualKeyCode: spec.vk,
    };
    try {
      for (let i = 0; i < repeat; i += 1) {
        await client.Input.dispatchKeyEvent({
          ...base,
          type: spec.text ? 'keyDown' : 'rawKeyDown',
          ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {}),
        });
        await client.Input.dispatchKeyEvent({ ...base, type: 'keyUp' });
      }
    } catch (err) {
      log.debug('key failed', err);
    }
  }

  /**
   * One round trip for the whole string, and it handles accents and ñ properly,
   * which key-by-key synthesis does not.
   */
  async text(value: string): Promise<void> {
    const client = this.bridge.activeClient();
    if (!client || !value) return;
    await client.Input.insertText({ text: value }).catch(() => undefined);
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
