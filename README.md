# holox

Turns a laptop wired to a TV into a media device you drive from your phone.

The TV shows a launcher. Pick a source and the screen is handed to that site's
own interface. Your phone becomes a real remote: trackpad, D-pad, keyboard,
transport controls, and search.

holox is a **remote control and shell**, not a media aggregator. It does not
scrape catalogues or extract streams. When you search, your phone sends the
query and the TV's browser goes to that site's own search page — so nothing
here breaks when a site changes its markup.

## What it does

- **Launcher on the TV.** Sources as tiles, clock, pairing QR code.
- **Phone remote.** Trackpad with a visible cursor, D-pad, keyboard, play /
  pause / seek, system volume, fullscreen.
- **Warm tabs.** Each source keeps its own tab, so switching back to your
  library lands where you left off instead of reloading.
- **Search that survives redesigns.** URL-based per source, with an in-page
  fallback, and a plain "type to the screen" mode when neither works.
- **Cast.** Send any URL from the phone to the TV.

## Requirements

- Windows with Microsoft Edge (Edge, not Chrome: it gets a better Widevine
  tier, which is what makes DRM-protected sources playable)
- Node.js 20 or newer
- The laptop and phone on the same network

## Quick start

```bash
npm install
npm start
```

Edge opens fullscreen on the TV showing the launcher. Scan the QR code on
screen with your phone's camera; it opens the remote and pairs automatically.

To run without taking over the screen while you are working on it:

```bash
HOLOX_KIOSK=0 npm run dev
```

### On a second machine

Nothing machine-specific is in the repo, by design. A fresh clone needs
`npm install` and nothing else, but two things do not travel and have to be
redone once:

- **Paired phones.** Tokens live in `.holox/`, which is ignored. Pair again from
  the QR code on the new machine's TV screen.
- **Signed-in sources.** Netflix, Prime and Jellyfin sessions live in holox's own
  Edge profile under `.holox/edge-profile`, also ignored — it holds cookies, so
  it must never be committed. Sign in once on the new machine (for Jellyfin,
  `npm run signin:jellyfin`); the profile keeps it from then on.

`config/sources.json` **is** committed, so the tile list comes across. If a source
points at `localhost` — the Jellyfin tile does — that machine needs its own
Jellyfin, or the URL changed to point at the one you already have.

## Keyboard

The keyboard button in the remote's utility row opens a text field on the phone
and mirrors it into whatever is focused on the TV — Netflix's search box, a
login form, a subtitle search. Point at the box with the trackpad, tap it, then
open the keyboard.

It sends the difference on every keystroke rather than the whole string on
submit, so sites that filter as you type keep doing so: Netflix narrows its grid
letter by letter exactly as it would at the laptop. **Enter** submits, **clear**
empties the field (press it on an empty field to wipe text that was already
there), and **esc** and **tab** are there because phone keyboards have neither.

This is separate from the search bar above the trackpad. Search takes the whole
query and goes to the site's own search URL; the keyboard types into the page
you are already looking at.

## Adding sources

The launcher currently carries five tiles: **Library** (Jellyfin), **Cine**,
**Netflix**, **Prime Video** and **YouTube**. Six is what fits a 1080p screen
without scrolling; beyond that the rail scrolls and D-pad navigation follows the
focused tile.

Edit `config/sources.json` to change them. A source is a name and a URL:

```json
{
  "sources": [
    { "id": "jellyfin", "name": "Library",  "url": "http://localhost:8096", "adapter": "jellyfin", "color": "#00a4dc", "icon": "🎬" },
    { "id": "youtube",  "name": "YouTube",  "url": "https://www.youtube.com", "adapter": "youtube",  "color": "#ff0033", "icon": "📺" },
    { "id": "netflix",  "name": "Netflix",  "url": "https://www.netflix.com", "adapter": "netflix",  "color": "#e50914", "icon": "🍿" },
    { "id": "anything", "name": "Any site", "url": "https://example.com",     "color": "#8b5cf6",   "icon": "🌐" }
  ]
}
```

`icon` is an emoji or a URL to artwork. `adapter` is optional — leave it out and
the source still works, it just falls back to the generic search behaviour.

Restart holox after editing.

### Adapters

An adapter teaches holox how to search one site. They live in
`src/browser/adapters/index.ts` and are usually one line:

```ts
netflix: { id: 'netflix', searchUrl: 'https://www.netflix.com/search?q={q}' },
```

`{q}` is the URL-encoded query, `{base}` the source's origin.

**Adapters are never required to watch something.** Play, pause and seek work by
reading the page's `<video>` element directly, which nearly every site uses. An
adapter only adds typed search.

## Media library

The Library tile is a [Jellyfin](https://jellyfin.org) server running on this
machine as a Windows service, started automatically at boot.

| | |
|---|---|
| Web UI | <http://localhost:8096/web/> |
| Films | `F:\Media\Movies` |
| Series | `F:\Media\Series` |
| Remote access | disabled — LAN only |

Drop files into those folders and Jellyfin picks them up. It matches on file
names, so name things the way it expects:

```
F:\Media\Movies\Dune (2021)\Dune (2021).mkv
F:\Media\Series\Severance\Season 01\Severance S01E01.mkv
```

Then either wait for the periodic scan or hit **Scan All Libraries** in the
Jellyfin dashboard.

### Setting it up again

Both scripts are safe to re-run and never delete anything:

```bash
npm run setup:jellyfin                      # wizard + libraries, optional path arg
npm run signin:jellyfin -- <user> <password> # sign the TV browser in once
```

The sign-in only needs doing once: Jellyfin keeps the session in holox's
browser profile, so the Library tile opens straight into the library rather
than a login screen. Run it again if that profile is ever cleared.

Change the password under **Dashboard → Users** in the Jellyfin web UI.

## Settings

All optional, all environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `HOLOX_PORT` | `8722` | HTTP and WebSocket port |
| `HOLOX_CDP_PORT` | `9222` | DevTools port Edge is launched with (loopback only) |
| `HOLOX_KIOSK` | `1` | `0` launches a normal window instead of fullscreen |
| `HOLOX_EDGE` | auto | Full path to `msedge.exe` if it is not in the usual place |
| `HOLOX_AUTH` | `1` | `0` disables pairing — local development only |
| `HOLOX_MANAGE_BROWSER` | `1` | `0` attaches to a browser you started yourself |
| `HOLOX_MDNS` | `1` | Advertise `holox.local` |
| `HOLOX_LOG` | `info` | `debug` for verbose logging |

## Pairing

Anything connecting from loopback is the TV itself and is trusted. Anything
from the network is a phone and needs a token, obtained by scanning the QR code
or typing the six-character code shown on the TV.

Each code is good for one device and rotates after use. Tokens live in
`.holox/tokens.json`; delete that file to unpair everything.

This is not protection against a determined attacker on your network. It stops
holox being an open "navigate my TV anywhere" endpoint that anything on the LAN
can drive.

## Running it as a TV box

**Never sleep.** The wake-on-TV problem is best solved by not sleeping. An idle
laptop with its display off draws roughly 5–10W. Set the power plan to never
sleep, display off after a few minutes, and closing the lid to do nothing.

**Start on boot.** Task Scheduler → new task → trigger *At log on*, action
`npm start` with the project as the working directory, and tick *Run whether
user is logged on or not*.

## Development

```bash
npm run dev        # restart on change, windowed browser
npm test           # unit tests
npm run typecheck
npm run smoke      # end-to-end checks against a running instance
```

The smoke test pairs, drives the browser over the real protocol and asserts the
TV actually navigated. Run it with holox already running.

## Known limitations

- **Out-of-process iframes.** Position and seeking are read from the page's
  `<video>` element, including inside iframes. A cross-origin iframe that the
  browser puts in its own process is not reachable, so those players lose the
  seek bar and fall back to the trackpad. Nothing breaks; the remote says so.
- **No PWA install or Android share-target.** Both need a secure context, and
  holox serves plain HTTP over the LAN. Add to home screen still works, and
  casting works by sending a URL from the remote. A local certificate would
  lift this.
- **Volume has no readback.** Steps only, like a TV remote. Reading the Windows
  volume level would need a native audio module.
- **Windows only** for volume and display-off. Everything else is portable.

## What is deliberately not here

Games and native app launching: every source is a web target, which keeps the
launcher simple. Download automation (Sonarr/Radarr/Prowlarr) is a separate
stack — point it at `F:\Media` and the files appear in the Library tile with no
changes here.
