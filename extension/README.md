# HA Browser Control — browser extension

Manifest V3 extension for Chrome/Chromium (116+) and Firefox (140+) that connects this browser
directly to Home Assistant's WebSocket API and lets the `browser_control` integration drive it: a
drop-in replacement for [Browser Mod](https://github.com/thomasloven/hass-browser_mod) that works
on **any web page**, not only inside the HA frontend, plus tab and window control.

The wire protocol is [`../docs/PROTOCOL.md`](../docs/PROTOCOL.md).

## Setup

1. Install the `browser_control` integration in Home Assistant.
2. Load the extension (see *Load unpacked* or the release files below) and open its options.
3. Enter the Home Assistant URL and either a **long-lived access token** (HA → Profile →
   Security) or press **Sign in with Home Assistant** (OAuth through HA's login page; the
   refresh token is kept in the extension's storage). Saving asks for access to that one address.
4. Optionally rename the **browser ID** (`^[a-z0-9_]{1,64}$`; HA moves the device along) and the
   device name. The toolbar button shows the connection state and offers *Reconnect*.

## What it does

| Command | Behaviour |
| :--- | :--- |
| `navigate` | Full URL → loads in the target tab. HA path → in-app navigation on an HA tab (`pushState` + `location-changed`), else `<ha_url><path>`. |
| `refresh` | Reloads the target tab; `local_storage_items` are cleared first on HA tabs. |
| `popup` / `close_popup` / `set_popup_style` | Modal dialog in a closed Shadow DOM on any page: Markdown (sanitised with DOMPurify), buttons, `dismissable`, `autoclose`, `timeout`, `tag`, `size`, `style`. Lovelace card configs render through HA's card helpers on HA tabs; elsewhere the dialog says it needs an HA tab. Esc and the backdrop dismiss; focus is trapped and restored. Events: `popup_button`, `popup_dismissed`, `popup_timeout`. |
| `more_info` | HA tab: HA's more-info dialog. Other tabs: opens `<ha_url>/history?entity_id=…`. |
| `notification` | In-page toast; system notification when the tab is hidden or `system: true`. Event `notification_action`. |
| `set_theme` | HA tabs only (`settheme`, like Browser Mod). |
| `console`, `javascript` | Page console; JavaScript only when enabled in the options (see below). |
| `open_tab`, `close_tab`, `switch_tab`, `reload_tab`, `go_back`, `go_forward`, `duplicate_tab`, `pin_tab`, `mute_tab`, `zoom`, `window`, `screenshot`, `list_tabs`, `scroll`, `media`, `fullscreen_element`, `kiosk` | Tab, window and page control (§4 of the protocol). |

Reported state: Browser Mod's `path`, `visibility`, `userAgent`, `currentUser`, `fullyKiosk`
(always false), `width`, `height`, `battery_level`/`charging` (Chromium), `darkMode`, `activity`
(15 s cooldown), plus `url`, `title`, `tabs`, `windows`, `idle_state`, `audible`, `muted`, `zoom`,
`window_state` and `media`. Updates are coalesced to at most four per second and carry only the
keys that changed.

### JavaScript from Home Assistant

Off by default. When enabled in the options (optionally restricted to an origin allowlist), the
code runs in the page's main world:

- **Chrome 135+**: through `chrome.userScripts.execute`, which also works on pages with a strict
  Content Security Policy. Turn it on in `chrome://extensions` → *Details* → **Allow user scripts**.
- Otherwise (and in Firefox): a `<script>` element is injected; pages whose CSP forbids inline
  scripts refuse it and the command fails with `csp_blocked`.

## Privacy

- The extension talks only to the Home Assistant address you configure. No analytics, no other
  network requests.
- What goes to HA: the state keys listed above, including the active tab's URL, title and path
  and, unless you turn off *Report tab titles and URLs*, the URL and title of every tab. With the
  switch off the `tabs` list only carries ids, positions and flags.
- Stored in `storage.local`: settings, the long-lived token or the OAuth refresh/access token.
  Tokens never reach pages, content scripts or `localStorage`.
- Content scripts read the page's visibility, viewport size, colour scheme, media element state
  and whether there was pointer/keyboard input (not what was typed or where).

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | Settings and credentials (see Privacy). |
| `tabs` | Tab list, active tab URL/title, opening/closing/switching/muting/zooming tabs, screenshots of the visible tab. |
| `scripting` | HA-frontend actions in the page's main world (in-app navigation, more-info, theme, Lovelace cards) and the `javascript` fallback. |
| `notifications` | System notifications for `notification` when the tab is hidden. |
| `idle` | `idle_state` (active / idle / locked, 60 s threshold). |
| `alarms` | A one-minute watchdog that reconnects if the background was stopped. |
| `identity` | *Sign in with Home Assistant* (`launchWebAuthFlow`). |
| `offscreen` (Chromium) | A hidden document that reads the Battery API, which service workers cannot. |
| `userScripts` (Chromium) | `javascript` on CSP-strict pages, only after you allow user scripts. |
| content script on `<all_urls>` | Popups, toasts, viewport/visibility/media/activity reporting on every page — the point of the extension. Top frame only. |
| optional host permissions (`<all_urls>`) | Nothing is granted at install. Saving the HA URL asks for that origin only (OAuth token exchange, HA-tab actions). *Grant access to all sites* (or enabling JavaScript without an allowlist) asks for all sites, needed for `screenshot` and the JavaScript fallback. |

## Differences from Browser Mod

No webcam camera, no Fully Kiosk APIs, no frontend panel/settings sync, no screensaver.
`sequence`/`delay` and all `*_action` fields run in Home Assistant. Firefox has no Battery API, so
no battery entities there.

## Build

```sh
npm ci
npm run build        # dist/firefox and dist/chromium (icons rendered from assets/logo.svg)
npm test             # vitest
npm run lint         # eslint + tsc --noEmit
npm run lint:firefox # web-ext lint on dist/firefox
npm run check        # all of the above
npm run package      # check, then release/
```

Node 22 or newer; the build is unminified for store review.

## Releases

`npm run package` refuses uncommitted changes in `extension/` and writes to `release/`:

| File | For |
| :--- | :--- |
| `ha-browser-control-firefox-<version>.zip` | addons.mozilla.org (AMO) |
| `ha-browser-control-firefox-<version>.xpi` | the same bytes as an unsigned `.xpi` (Developer Edition / Nightly with signing off, `about:debugging`) |
| `ha-browser-control-chromium-<version>.zip` | Chrome Web Store, Edge Add-ons, *Load unpacked* |
| `ha-browser-control-chromium-<version>.crx` | self-hosted install; only when `CRX_KEY_PATH` points to a PEM key |
| `ha-browser-control-source-<version>.zip` | AMO's source review (every tracked file of `extension/`) |
| `SHA256SUMS` | all of the above |

The zips are **reproducible**: entries sorted, stamped with the commit's time (or
`SOURCE_DATE_EPOCH`), fixed permissions and compression. Check with `sha256sum -c SHA256SUMS`.

- **Signed `.crx`:** `CRX_KEY_PATH=/path/to/key.pem npm run package`. The key fixes the extension
  id; keep it outside the repository (`*.pem` is git-ignored). Without the variable the step is
  skipped with a message. Chrome only installs off-store `.crx` files via policy or developer mode.
- **AMO-signed `.xpi`:** `WEB_EXT_API_KEY=… WEB_EXT_API_SECRET=… npm run sign:firefox` (credentials
  from <https://addons.mozilla.org/developers/addon/api/key/>, environment only). The add-on id is
  `ha-browser-control@bluscream`; `data_collection_permissions` declares browsing and website
  activity (sent to your own Home Assistant).
- **GitHub:** `.github/workflows/release.yml` runs the same steps on manual dispatch only and
  uploads `release/*` to the given tag (the signing key comes from the `CRX_KEY` secret if set).

## Load unpacked

- **Firefox:** `about:debugging#/runtime/this-firefox` → *Load Temporary Add-on…* →
  `dist/firefox/manifest.json`.
- **Chrome / Edge / Brave:** `chrome://extensions` → *Developer mode* → *Load unpacked* →
  `dist/chromium`.
