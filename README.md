# holox

![Tool](https://img.shields.io/badge/Tool-0a7ea4?style=flat-square)
![2026](https://img.shields.io/badge/2026-6e7781?style=flat-square)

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
- **Pop-up guard.** Tabs, pop-ups and ad pages a site tries to open are closed
  before they can take over the screen.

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

Or build the packaged `holox.exe` and skip Node on the TV machine altogether —
see [Packaged holox.exe](#packaged-holoxexe).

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

`"stayOnSite": true` stops the page itself from being sent to another site,
which is how ad-heavy sites hijack the tab you are watching. Navigation within
the site and players embedded from other domains are unaffected. Leave it off
for sources whose sign-in crosses domains — Prime Video signs in on amazon.com.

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

### Skins

A skin dresses a source in holox's own palette. Drop `web/skins/<source-id>.css`
in and that source is skinned the next time its tab opens — there is nothing to
register and nothing to add to `sources.json`, the file being there is the whole
configuration.

The palette is not restated in a skin. holox lifts the font import and the
`:root` block out of `web/shared/tokens.css` and puts them in front of the skin
at injection time, so a colour changed in the shell moves the skins with it.
Write `var(--ember)`, never `#ffb26b`.

Skins are cosmetic. Nothing in one reads or reshapes a site's content, so a skin
that goes stale after a redesign costs you a repaint, never a broken source.

Two things are worth knowing before writing one:

- **Only target names that survive a rebuild** — semantic classes, `data-`
  attributes, ARIA roles, MUI's `.Mui*-root`. Never a generated hash class.
- **The skin is adopted, not appended.** It goes in as a constructed stylesheet,
  which the cascade orders after every `<style>` and `<link>` in the document.
  That is the only placement that reliably wins: Jellyfin, for instance, hangs
  its theme sheet off a `<link>` inside a `<div>` in the body, so anything
  appended to `<head>` loses to it on document order. The upshot is that a skin
  needs no `!important` — but it does still lose to a *more specific* selector,
  which is why the Jellyfin skin names `.preload` explicitly.

`@import` cannot ride along, because a constructed stylesheet discards it. holox
splits imports out and adds them as ordinary `<link>`s, so font imports in a
skin work normally.

### Pop-ups and ads

Ad-funded sites open pop-ups and new tabs on almost any click. In kiosk mode each
one would take the whole screen and leave the remote driving a tab you cannot
see, so holox does not allow them: any tab it did not open itself is closed as
soon as the browser announces it, the tab you were watching comes back to the
front, and the phone briefly says what was blocked. Tabs that were already open
when holox attached to a browser are left alone.

The same guard also:

- **refuses downloads**, which on those sites are only ever fake "player update"
  installers;
- **dismisses JavaScript dialogs** — `alert()` scams, "Leave site?" — since
  nobody is at the laptop to click OK, and an open dialog freezes the page;
- **keeps `stayOnSite` sources on their site** (see above). The refused
  navigation is answered with *204 No Content*, so the page you were on stays
  exactly where it was rather than being replaced by an error page.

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

### How the Library is dressed

Jellyfin's own interface is a competent one that looks nothing like the rest of
holox, so it is skinned: `web/skins/jellyfin.css` repaints it in the shell's ink
and ember, sets it in Chivo Mono with Instrument Serif titles, and lays the same
grain and vignette over it. Nothing is installed into Jellyfin — no server-wide
custom CSS, no database change — so your phone and laptop still see the stock
interface, and the theme lives in the repo where it can be reviewed and reverted.

To see what it looks like, with holox running and the Library tile open:

```bash
npm run shots:jellyfin -- baseline   # -> shots/jellyfin-baseline/
npm run shots:jellyfin               # -> shots/jellyfin/
```

Verification here is visual. Nothing asserts that it is beautiful; the shots
just make before-and-after a fair comparison, and make it obvious when a Jellyfin
upgrade has chipped the theme.

Two things worth knowing:

- **A repaint has a ceiling.** Palette, type, density and texture are reachable.
  Jellyfin's spacing rhythm, poster treatment and transitions are not, and
  survive underneath.
- **This is the desktop layout.** Jellyfin ships a `tv` layout as well, which it
  will not auto-select in a laptop browser (`documentElement` here carries
  `layout-desktop`). It is worth trying once from **Settings → Display →
  Layout** and judging on the actual television — it is tuned for D-pad-only, so
  it may fight the remote's trackpad cursor. The skin's colour and type rules
  are layout-agnostic and will follow you across; only the small density block
  at the foot of the file is scoped to `.layout-desktop`.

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

A laptop wired to a TV should behave like an appliance: it never sleeps, it
never asks for a password, and holox is already running whenever you look at
it. Windows will do all three, but the defaults fight you in a few specific
places, and two of them are not obvious.

### Never sleep

The wake-on-TV problem is best solved by not sleeping at all. An idle laptop
with its display off draws roughly 5-10W. Run this once from an elevated
PowerShell:

```powershell
powercfg /change standby-timeout-ac 0
powercfg /change standby-timeout-dc 0
powercfg /change hibernate-timeout-ac 0
powercfg /change hibernate-timeout-dc 0
powercfg /change monitor-timeout-ac 0
powercfg /change monitor-timeout-dc 0
powercfg /change disk-timeout-ac 0
powercfg /change disk-timeout-dc 0

# lid close does nothing, on mains and on battery
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS 5ca83367-6e45-459f-a27b-476b1d01c936 0
powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS 5ca83367-6e45-459f-a27b-476b1d01c936 0
# the unattended timeout, which is what actually applies after a wake timer fires
powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 0
powercfg /setactive SCHEME_CURRENT

powercfg /hibernate off   # also disables Fast Startup, so reboots come up clean
```

And stop the screen saver covering the kiosk:

```powershell
reg add "HKCU\Control Panel\Desktop" /v ScreenSaveActive /t REG_SZ /d 0 /f
reg add "HKCU\Control Panel\Desktop" /v ScreenSaverIsSecure /t REG_SZ /d 0 /f
```

**Do not let Windows blank the display on a timer.** The trackpad and D-pad
reach the page through the DevTools Protocol, not the operating system's input
queue, so they cannot wake a display Windows has turned off — and the protocol
has `display.off` with no counterpart. The picture would stay dark until
somebody touched the laptop. Leave the monitor timeout at never and blank the
screen deliberately from the remote's display-off button instead. Volume is the
one control that does travel through the real input queue, via `SendKeys`, so
volume up should also bring the picture back; worth confirming on your machine
before relying on it.

### Log on without a keyboard

None of the above helps if a reboot parks the TV at the lock screen. Run
`netplwiz`, select the user, and untick *Users must enter a user name and
password*. If that checkbox is not there — it is hidden on machines using a
Microsoft account or Windows Hello — reveal it first:

```powershell
reg add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\PasswordLess\Device" `
  /v DevicePasswordLessBuildVersion /t REG_DWORD /d 0 /f
```

Prefer `netplwiz` over the `AutoAdminLogon` registry route: the latter keeps
your password in the registry in plain text.

While you are here, widen Windows Update's active hours, or it will reboot the
box in the middle of an evening.

### Start holox at log on

With the packaged exe:

```powershell
$me   = "$env:USERDOMAIN\$env:USERNAME"

$action = New-ScheduledTaskAction -Execute "C:\path\to\holox\holox.exe" `
  -Argument "--no-fix" -WorkingDirectory "C:\path\to\holox"

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $me
$trigger.Delay = "PT20S"   # let the network and Jellyfin come up first

$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
  -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 3

$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive

Register-ScheduledTask -TaskName holox -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal -Force
```

Three of those flags are load-bearing, and the Task Scheduler UI gets all three
wrong by default:

- **Run only when the user is logged on** (`-LogonType Interactive`). The
  tempting *Run whether user is logged on or not* puts the task in session 0,
  which has no desktop. holox would start, Edge would have nowhere to draw, and
  the TV would stay black.
- **`-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries`.** Out of the box a
  task refuses to start on battery and is killed the moment you unplug.
- **`-ExecutionTimeLimit 0`.** The default stops the task after three days.

`--no-fix` matters: at log on nobody is there to answer the fix prompt, so the
checks are printed and holox starts regardless. A console window sits behind the
kiosk; Edge is fullscreen on top of it.

Running from source instead, point the action at node rather than `npm start`,
which keeps the process tree to the single process the restart rule supervises:
`New-ScheduledTaskAction -Execute (Get-Command node).Source -Argument "node_modules\tsx\dist\cli.mjs src\index.ts" -WorkingDirectory "C:\path\to\holox"`.

### Loose ends

- **Firewall.** The phone needs to reach `HOLOX_PORT` over the LAN. Windows
  prompts on first run, but a task started at log on has nobody to answer it,
  so add the rule up front:
  `New-NetFirewallRule -DisplayName holox -Direction Inbound -Protocol TCP -LocalPort 8722 -Profile Private -Action Allow`.
  Check the network is classified Private, not Public, with
  `Get-NetConnectionProfile`.
- **Battery.** Permanently plugged in at 100% will swell the cell over a year or
  two. If the BIOS offers a charge limit, cap it around 60-80%.
- **Verify.** Reboot, wait half a minute, and the TV should land on the
  launcher. `Get-ScheduledTask holox | Get-ScheduledTaskInfo` reports the last
  result, and `npm run smoke` exercises the whole remote path.

## Packaged holox.exe

```bash
npm run export
```

builds `release/holox/` and `release/holox-<version>-win-x64.zip`:

```
holox/
  holox.exe            Node, holox and every dependency in one file
  web/                 TV and phone UIs, skins
  config/sources.json  the tiles
```

Copy the folder anywhere on a Windows machine with Edge; it needs no Node and no
`npm install`. Double-click `holox.exe` and it checks the machine first:

| Check | Fails / warns when | Can fix |
|---|---|---|
| Sources | `config/sources.json` is invalid | |
| Microsoft Edge | not installed | |
| Port | 8722 or the DevTools port is taken by something else | |
| Network | no LAN address, or the network is classified Public | yes, admin |
| Firewall | no inbound rule named `holox` for the port | yes, admin |
| Internet | DNS does not resolve | |
| Local sources | a `localhost` source such as Jellyfin is not answering | |
| Sleep / Display | Windows sleeps or turns the display off when plugged in | yes |

Only the first three stop holox from starting; the rest are warnings, because
the TV still works without them. Fixable items are offered in one prompt, and
Windows asks for administrator permission at most once. If holox is already
running it says so and does not start a second copy.

After the checks the window becomes holox's log. **Closing it stops holox**,
Edge included.

```
holox.exe            check, ask before fixing, start
holox.exe --fix      fix without asking
holox.exe --no-fix   never ask (for starting at log on)
holox.exe --check    check only
```

Worth knowing:

- **The exe is unsigned**, so on a new machine SmartScreen will say "Windows
  protected your PC" the first time. *More info → Run anyway*.
- **`.holox/` is created next to `holox.exe`** and is never exported: it holds
  pairing tokens and the browser profile with your sign-ins. Pair and sign in
  again on the exported copy.
- **Built from the Node that runs the export.** The exe carries that exact
  `node.exe`, so exporting with Node 22 ships Node 22.

## Development

```bash
npm run dev        # restart on change, windowed browser
npm test           # unit tests
npm run typecheck
npm run smoke      # end-to-end checks against a running instance
npm run shots:jellyfin  # screenshot the skinned Library
npm run export     # build release/holox/holox.exe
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
