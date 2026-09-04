# holox — design

**Date:** 2026-09-04
**Status:** implemented (v0.1.0)

## Problem

A laptop is permanently connected to a TV. The goal is to search for and play
films and series on that TV, driven from a phone, with a good interface on both
screens, and room to extend later.

## Decisions

Reached with the user before implementation:

| Decision | Choice |
|---|---|
| Machine | Windows laptop, dedicated to TV duty |
| Sleep/wake | **Never sleeps.** Display sleeps only |
| Sources | Kiosk browser tiles + a media library tile |
| TV interface | Thin launcher shell; each source renders its own UI |
| Phone | Full remote: trackpad, text, transport |
| Browser | **Microsoft Edge** in kiosk mode, driven over CDP |
| Extensions wanted | Cast from phone, *arr download automation, music |
| Explicitly excluded | Games / native app launching |

### Why never sleeping

Wake-on-HDMI is the most failure-prone part of this class of system. An idle
laptop with the display off costs roughly €15/year. Sleeping saves about €12 of
that and buys a permanent category of "it didn't wake up" bugs. Not worth it.

### Why Edge over Electron

Electron ships without Widevine, so every DRM source is dead on arrival unless
you buy into a third-party build pipeline. Edge speaks the same DevTools
Protocol, updates itself, is already installed, and gets a better Widevine tier
on Windows than Chrome does. No control capability is lost.

### Why this is a remote control, not an aggregator

Searching a site's catalogue means scraping it, which is a maintenance treadmill
that breaks every few weeks. Instead the phone sends a query, the TV's browser
goes to that site's own search URL, and the site renders its own results. There
is no extractor to maintain and it works on any site.

## Architecture

```
PHONE (browser)            LAPTOP
holox-remote  <--WS-->  holox-server --CDP--> Edge --kiosk
                          |  ws hub                tab0 launcher
                          |  http                  tab1 library
                          |  source registry       tab2 site
```

Four components, each independently testable:

- **holox-server** — Node/TypeScript. The only stateful piece and the only thing
  that talks to the browser.
- **holox-tv** — the launcher. A page with no special powers; renders broadcast
  state, so it can be developed in any browser.
- **holox-remote** — the phone remote. Plain page, no build step.
- **source registry** — `config/sources.json`, plus optional adapters.

### Key mechanisms

**One tab per source, kept warm.** Switching is `Page.bringToFront`, not a
reload. A search overrides the warm page explicitly (`navigate: true`);
otherwise a search on the source you are already on would silently resume the
old page and drop the query.

**Generic `<video>` probe.** Transport works on new sources with zero adapter
code, because nearly every site drives an HTML5 video element. Adapters add
typed search only. Evaluation walks child frames via isolated worlds, since
players usually sit in an iframe.

**Injected cursor.** CDP mouse events never move a real cursor, so the server
paints a matching overlay into the page. Without it the trackpad moves an
invisible pointer.

**Graceful degradation, made visible.** The state broadcast carries a
`capabilities` field. When a source cannot be searched by URL the remote's
search box becomes "type to the screen" rather than going dark.

**Positional trust.** Loopback is the TV and is trusted implicitly. LAN clients
are phones and must present a token from the on-screen QR code.

## Sections decided without review

The user approved the remaining design up front and asked for implementation, so
these were settled during the build:

- **Phone UX.** Trackpad as the hero control with a D-pad toggle, since some
  sites navigate better with arrow keys. Haptics on every press. Volume is
  step-based with no readback, like a real remote. The scrub bar interpolates
  locally between server frames so it glides rather than steps.
- **Two layouts, one DOM.** The remote reads `data-context` — `browse` or
  `watch` — and places every block with `order`, so following the TV costs one
  attribute write. Browse gives the trackpad every spare pixel; Watch puts the
  scrub and transport on top and splits the remaining height two parts pad to
  one part transport. Handing all the slack to the transport marooned the play
  button in a blank third of the screen; handing it all to the pad made the two
  layouts indistinguishable.

  The switch is sticky: playback starting enters Watch, pausing does not leave
  it, since pausing is exactly when a control is about to be pressed. It lapses
  when the video goes away, as does a layout the user pinned by hand.

  No protocol change was needed. `playback.state` and `capabilities.transport`
  already said everything the layout depends on, and `pointer.tap` already
  carried a `button`, so right click was a matter of sending it: a still press
  held past the tap window, or a two-finger tap. Gesture recognition and the
  context rules live in `web/remote/gestures.js`, free of the DOM so they can be
  tested without a browser.
- **Source identity is the logo.** Each service's own artwork is fetched once
  and committed under `web/shared/logos/`, rather than loaded from the web at
  runtime: the launcher then works offline, paints instantly, and does not
  announce the household's viewing habits to a favicon service on every boot.
  A source whose real favicon is illegible at tile size keeps an emoji instead —
  cinehd's is a hairline mark covering four percent of its canvas. On the phone
  the marks replaced the names outright, which fits every source in one row.
- **A photograph behind the launcher**, buried under a dark gradient that is
  part of the same background stack, so the surviving amount can be tuned per
  band: a trace at the top, nothing by the bottom where the tiles sit. It is
  also desaturated hard, because the picture is cold and this interface is warm,
  and at full saturation even a few percent of it tints the whole screen.
- **Adapters.** Data-shaped rather than modules. Search resolves in order:
  search URL, site-specific script, generic in-page search, then failure with an
  explanation.
- **Testing.** Unit tests for the pure logic (protocol parsing, adapter URL
  building, pairing, config validation) plus an end-to-end smoke test that
  pairs, drives the browser and asserts the TV actually navigated.

## Bugs found during verification

Recorded because each was invisible to type checking and unit tests:

1. **Edge path lost its backslashes** when written, so `spawn` got a nonsense
   path. Fixed by deriving install locations from environment variables.
2. **Supervisor treated the spawned process exiting as a crash.** On Windows
   msedge.exe routinely hands off to a detached process and exits 0 while the
   browser is fine; the "restart" launched a second browser and killed the CDP
   connection. Health is now measured by polling the DevTools endpoint.
3. **Search on an already-open source did nothing** — the warm tab was
   re-activated and the URL ignored. This was the most common case.
4. **`[hidden]` did not hide anything.** `display: grid` on `.gate`, `.pad` and
   `.dpad` overrode the UA stylesheet, so a paired phone still saw the pairing
   screen and the D-pad toggle did nothing. Only a screenshot revealed it.
5. **Kiosk browsers cache the UI.** Static assets now send `no-cache`, so
   upgrading holox cannot leave a months-old browser rendering a stale UI.

## Bugs found after first use

Reported as "tap to click does not work" and "the Library does not load".

6. **Launcher tiles were inert.** They rendered as `<article>` elements with no
   activation behaviour. Instrumenting the page proved the input path was fine —
   a tap dispatched `mousedown`/`mouseup`/`click`, and the click landed on the
   correct tile — there was simply nothing listening. Tiles are now `<button>`s
   that open their source, with arrow-key navigation so the remote's D-pad mode
   works here too. The lesson: "click does not work" was not a click bug.

7. **A dead source explained nothing.** Nothing was running on port 8096, so the
   TV showed the browser's own error page and the phone said nothing at all. The
   error page is now detected structurally, via the `main-frame-error` element
   and its error code rather than its heading, which is localised. The phone now
   reports which source failed and where it was expected.

8. **Navigation commands could overlap.** `activeId` only updates once a tab has
   been created and attached, so a command arriving in that window acted on the
   previous source — opening YouTube and immediately searching sent the query to
   Jellyfin. Navigation commands are now serialised; pointer, key and media
   commands stay unqueued so the cursor never stalls behind a page load.

9. **The focus ring could never appear.** `:focus` does not match unless the
   document itself is focused, and `:focus-visible` ignores programmatic focus —
   between them, a TV navigated only by remote showed no focus indicator at all.
   The launcher now sets an explicit class, with the pseudo-classes as fallback.

## Second round of fixes

10. **The cursor never appeared on YouTube.** Input was landing correctly the
    whole time — the page counted the moves and clicks — but the overlay was
    missing, so the trackpad felt dead. YouTube enforces Trusted Types, which
    makes any `innerHTML` assignment throw, killing the injection silently. The
    arrow is now a `clip-path` on a plain div, touching no `innerHTML` at all.

11. **Back did nothing from a source's landing page.** Sources open in their own
    tab, so there is one history entry and `history.back()` is a no-op. Back now
    steps through the page's history when there is any and returns to the
    launcher when there is not, which is what back means on a TV.

Both were misread from their symptoms. "Tap does not work" was an inert
launcher, and "the cursor does not work on YouTube" was a Content Security
policy rejecting an `innerHTML` write — in neither case was the input path at
fault. Instrumenting the page before proposing a fix is what separated them.

## Extension points

- **Cast** is already the core primitive ("open this URL on the TV").
- ***arr stack** needs no work here: point a source at the library server.
- **Music** works as a tile today; the transport does not assume video.
- **TV remote via HDMI-CEC** would attach as another command producer feeding
  the same `HoloxCore.handle`.
