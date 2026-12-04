# HA Browser Control

Control your browsers from Home Assistant — on **any web page**, not only the HA frontend.
A Home Assistant integration (`browser_control`) plus a browser extension for Chrome/Chromium
and Firefox. It's built as a drop-in replacement for
[Browser Mod](https://github.com/thomasloven/hass-browser_mod): same services, same field
names, same sensors, plus tab and window control.

```
Browser extension ──(HA WebSocket API, your token)──▶ browser_control integration ──▶ entities + services
```

No MQTT broker, no frontend resource: the extension talks to Home Assistant's own WebSocket
API, so it works wherever your HA is reachable (LAN, Tailscale, Nabu Casa).

## What you get

**Services** (`browser_control.*`), targeted by browser ID, device, user or area, or all
connected browsers:

| Browser Mod–compatible | Extras |
| :--- | :--- |
| `navigate` (HA paths **or any URL**), `refresh`, `popup`, `more_info`, `close_popup`, `set_popup_style`, `notification`, `set_theme`, `console`, `javascript`, `sequence`, `delay`, `change_browser_id`, `deregister_browser` | `open_tab`, `close_tab`, `switch_tab`, `reload_tab`, `go_back`, `go_forward`, `duplicate_tab`, `pin_tab`, `mute_tab`, `zoom`, `window`, `screenshot`, `list_tabs`, `scroll`, `media`, `fullscreen_element`, `kiosk` |

`list_tabs` and `screenshot` return a response when one browser is targeted.

**Entities per browser** (one device each): Browser Mod's sensors (`path`, `visibility`,
`userAgent`, `currentUser`, `width`, `height`, battery, dark mode, activity …) plus active tab
URL/title, tab and window count, idle state, a select for the active tab, mute switch, zoom
number, window state, a media player for the page's audio/video, a screenshot camera, and
buttons (refresh, back, forward, new/close/next/previous tab, take screenshot).

**Popups and notifications** work on any page (closed Shadow DOM overlay, Markdown content).
Lovelace card popups render on HA tabs. Button/dismiss/timeout actions run in HA, as in Browser Mod.

**Browser Mod compatibility switch** (integration options): also registers every Browser Mod
service under `browser_mod.*`, so existing automations keep working unchanged. It refuses to
do so while Browser Mod itself is installed.

## Install

1. **Integration:** HACS → Custom repositories → `https://github.com/Bluscream/ha-browser-control`
   (type *Integration*), or copy `custom_components/browser_control` into your config. Restart,
   then *Settings → Devices & services → Add integration → Browser Control*.
2. **Extension:** from the [latest release](https://github.com/Bluscream/ha-browser-control/releases):
   - **Chrome / Edge / Chromium:** the `.crx`, or unpack the `-chromium-*.zip` and *Load unpacked*.
   - **Firefox:** the `.xpi` is unsigned for now (until it's on addons.mozilla.org), so it
     installs in Firefox Developer Edition/Nightly, LibreWolf or Firefox ESR with
     `xpinstall.signatures.required = false`; or load the zip as a temporary add-on.
     With *HTTPS-Only Mode* on and Home Assistant on plain `http://`, Firefox upgrades the
     extension's `ws://` connection and it never connects: turn HTTPS-Only off or add an
     exception for the extension (`about:preferences#privacy`).
3. Open the extension's options: enter your HA URL and a long-lived access token (or *Sign in
   with Home Assistant*). The browser appears as a new device.

Details on every permission, privacy and the options: [`extension/README.md`](extension/README.md).

## Security

The `javascript` service runs arbitrary code in your pages. It is **off by default**; turning it
on in the extension's options (optionally limited to an origin allowlist) is a deliberate choice.
The HA side only lets admins call `javascript` and `deregister_browser`.

## Differences from Browser Mod

- Works on every web page, with tab/window control; the browser is identified by the extension,
  not by a frontend cookie.
- Not included: Browser Mod's webcam camera, Fully Kiosk APIs, the frontend settings panel and
  screensaver.
- Full contract between integration and extension: [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Development

- Integration: Python 3.14, `ruff`, `mypy --strict`, `pytest` (pytest-homeassistant-custom-component).
- Extension: TypeScript, `npm run check` (eslint, tsc, vitest, build, web-ext lint), `npm run package`.
- Releases are built locally or with the manual `release` workflow (automatic triggers are off).

## License

[Unlicense](LICENSE) (public domain).
