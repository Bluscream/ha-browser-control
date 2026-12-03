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
| `screen_on` / `screen_off` | Screen light (Browser Mod's `light` "screen"): `brightness` 1–255 dims every tab of every normal window with a black layer of opacity `(255 − brightness) / 255 × 0.95`; off is a full blackout that blocks clicks and keys. Tabs that load later get the same layer. While off, a click or key press fires event `screen_wake_request`; HA decides whether to wake. Persisted and re-applied on startup. The browser's own UI (tab strip, address bar) can't be covered; use `kiosk`. |
| `screensaver_config` | `timeout` (0 = off, 10–86400 s) and `wake_on_input`: after `timeout` seconds without input in any tab the screen blacks out (`screensaver_active`). Input then restores the previous screen state if `wake_on_input`, else fires `screen_wake_request`. HA's `screen_on` always ends it. One timer in the background, backed by an alarm. |
| `webcam_config` / `webcam_snapshot` | Webcam camera, only when enabled in the options (see Webcam). `webcam_config {interval, enabled}`: while enabled, a JPEG frame goes to HA (`browser_control/frame`) every `interval` seconds (1–60, default 5). `webcam_snapshot` returns `{image, mime}` from the running camera (`webcam_off` otherwise). |
| `open_tab`, `close_tab`, `switch_tab`, `reload_tab`, `go_back`, `go_forward`, `duplicate_tab`, `pin_tab`, `mute_tab`, `zoom`, `window`, `screenshot`, `list_tabs`, `scroll`, `media`, `fullscreen_element`, `kiosk` | Tab, window and page control (§4 of the protocol). |

Reported state: Browser Mod's `path`, `visibility`, `userAgent`, `currentUser`, `fullyKiosk`
(always false), `width`, `height`, `battery_level`/`charging` (Chromium), `darkMode`, `activity`
(15 s cooldown), plus `url`, `title`, `tabs`, `windows`, `idle_state`, `audible`, `muted`, `zoom`,
`window_state` and `media`, and (v0.2) `screen_on`, `screen_brightness`, `screensaver_active` and
`webcam_on`. Updates are coalesced to at most four per second and carry only the
keys that changed.

### JavaScript from Home Assistant

Off by default. When enabled in the options (optionally restricted to an origin allowlist), the
code runs in the page's main world:

- **Chrome 135+**: through `chrome.userScripts.execute`, which also works on pages with a strict
  Content Security Policy. Turn it on in `chrome://extensions` → *Details* → **Allow user scripts**.
- Otherwise (and in Firefox): a `<script>` element is injected; pages whose CSP forbids inline
  scripts refuse it and the command fails with `csp_blocked`.

### Webcam

Off by default. Turning on *Allow Home Assistant to use this computer's camera* in the options
asks the browser for camera access from the options page (an extension page, so the prompt is
for the extension, not a website). Only after that, and only while the permission stays granted,
does the extension report the `webcam` capability, so Home Assistant creates the Webcam camera and
switch. The camera itself is opened only while HA's *Webcam* switch is on:

- **Chromium:** in the extension's offscreen document (reason `USER_MEDIA`, the same document
  that reads the battery), because service workers cannot use `getUserMedia`.
- **Firefox:** in the background page, which can.

Turning the switch off, unticking the option or revoking the permission stops every camera track,
so the browser's camera-in-use indicator goes away.

## Privacy

- The extension talks only to the Home Assistant address you configure. No analytics, no other
  network requests.
- What goes to HA: the state keys listed above, including the active tab's URL, title and path
  and, unless you turn off *Report tab titles and URLs*, the URL and title of every tab. With the
  switch off the `tabs` list only carries ids, positions and flags.
- Stored in `storage.local`: settings, the long-lived token or the OAuth refresh/access token.
  Tokens never reach pages, content scripts or `localStorage`.
- **Webcam (off by default):** while you have enabled it *and* HA's Webcam switch is on, the
  camera runs and a JPEG frame (at most 1280×720, quality 0.7) goes to your Home Assistant every
  few seconds and on request. Anyone who can see that camera entity in HA, or who can turn the
  switch on (HA users and automations), can see through this camera. Frames are never stored by
  the extension. The browser shows its camera-in-use indicator while it runs.
- Screen state, screensaver settings and HA's last webcam switch/interval are kept in
  `storage.local` so they survive a restart.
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
| `alarms` | A one-minute watchdog that reconnects if the background was stopped, and the screensaver deadline (so a stopped worker still starts it). |
| `identity` | *Sign in with Home Assistant* (`launchWebAuthFlow`). |
| `offscreen` (Chromium) | A hidden document that reads the Battery API and, only when you enabled the webcam, opens the camera (reasons `BATTERY_STATUS`, `USER_MEDIA`); service workers can do neither. |
| camera (runtime prompt, not a manifest permission) | Asked only when you enable the webcam in the options; the browser remembers it for the extension. Revoke it in the browser's site settings for the extension. |
| `userScripts` (Chromium) | `javascript` on CSP-strict pages, only after you allow user scripts. |
| content script on `<all_urls>` | Popups, toasts, the screen dimmer/blackout, viewport/visibility/media/activity reporting on every page — the point of the extension. Top frame only. |
| optional host permissions (`<all_urls>`) | Nothing is granted at install. Saving the HA URL asks for that origin only (OAuth token exchange, HA-tab actions). *Grant access to all sites* (or enabling JavaScript without an allowlist) asks for all sites, needed for `screenshot` and the JavaScript fallback. |

## Differences from Browser Mod

No Fully Kiosk APIs, no frontend panel/settings sync. The screen light and screensaver cover web
pages only, not the browser's own UI or its internal pages (`chrome://`, `about:`, extension
stores), where content scripts can't run. The webcam must be enabled in the extension's options
first, and only sends JPEG snapshots (no stream).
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
