# ha-browser-control — protocol contract (v1)

The single source of truth shared by the Home Assistant integration (`custom_components/browser_control`,
domain **`browser_control`**) and the browser extension (`extension/`, Chrome + Firefox, Manifest V3).
Both sides must implement exactly this. Anything not listed is out of scope for v1.

Goal: a drop-in replacement for [Browser Mod](https://github.com/thomasloven/hass-browser_mod)
(services, fields and sensor keys match it) that works on **any web page**, not only the HA
frontend, plus tab/window control.

## 1. Transport and authentication

- The extension's background (Chrome service worker / Firefox background script) opens **one**
  WebSocket to `<ha_url>/api/websocket` using the official
  [`home-assistant-js-websocket`](https://github.com/home-assistant/home-assistant-js-websocket)
  library (`createConnection`, auto-reconnect, `subscribeMessage`).
- Auth: HA long-lived access token **or** OAuth via HA's `/auth/authorize` flow
  (`identity.launchWebAuthFlow`, client_id = the extension's redirect URL origin; refresh token
  stored in `storage.local`). Tokens never go to `localStorage`, content scripts or pages.
- The token's HA user is the "connected user". Non-admin users may connect; admin-only actions
  are listed in §6.
- Keepalive: the library's ping every 20 s keeps the Chrome MV3 service worker alive (Chrome ≥ 116
  extends worker lifetime on WebSocket traffic). On worker restart the extension reconnects and
  re-sends `connect` + a full `update`.

## 2. Identity

- **`browser_id`**: string, `^[a-z0-9_]{1,64}$`. Default generated once at install as
  `browser_<8 random [a-z0-9]>` and stored in `storage.local`; the user may change it in the
  options page (the extension then calls `browser_control/change_browser_id`).
- One HA **device** per browser_id (identifiers `(browser_control, <browser_id>)`), name defaults
  to the extension-reported `name` (options page; default `"<Browser> on <OS>"`).
- Entity unique_id: `<browser_id>_<key>`; entity_id suggestion `<domain>.<browser_id>_<key>`
  (snake_case key), e.g. `sensor.browser_ab12cd34_path` — same shape as Browser Mod.

## 3. WebSocket commands (extension → HA)

All payload keys are snake_case. Every command returns `result` or a standard HA error
(`invalid_format`, `not_found`, `unauthorized`).

| type | fields | purpose |
| :--- | :--- | :--- |
| `browser_control/connect` | `browser_id`, `name`, `version` (extension version), `capabilities: string[]` (§7) | **Subscription.** Registers/creates the browser (device + entities) on first connect and marks it available. HA pushes commands as subscription events (§4). Closing the subscription (unsubscribe or socket loss) marks the browser unavailable. A second `connect` for the same `browser_id` replaces the first (older subscription gets event `{"type":"replaced"}` then is closed). |
| `browser_control/update` | `browser_id`, `data: object` | Partial state update, merged shallowly into the stored state (§5). Send full state after connect, then only changed keys. Rate: coalesce to ≤ 4/s. |
| `browser_control/result` | `browser_id`, `command_id`, `success: bool`, `result?: object`, `error?: string` | Reply to a command that set `want_result: true` (§4). |
| `browser_control/event` | `browser_id`, `event: string`, `data?: object` | Fired as HA bus event `browser_control_event` with `{browser_id, event, ...data}` (e.g. `notification_action`, `popup_button`, `popup_dismissed`, `activity`). Also exposed as device triggers. |
| `browser_control/change_browser_id` | `current_browser_id`, `new_browser_id` | Moves device + entities + state to the new id (keeps entity_ids only if user didn't rename; same as Browser Mod). |
| `browser_control/info` | — | Returns `{version, protocol: 1, browsers: [...ids the connected user may see]}` for the options page. |

## 4. Commands (HA → extension)

Pushed as subscription event messages on the `connect` subscription:

```json
{"type": "command", "command_id": "01J…", "command": "navigate", "data": {...}, "want_result": false}
```

- `command_id`: ULID string; `want_result: true` means the extension must answer with
  `browser_control/result` within 30 s (HA side times out → `HomeAssistantError`).
- Unknown `command` → extension replies (if `want_result`) `success:false, error:"unsupported_command"`.
- Commands run in arrival order per browser; `sequence`/`delay` are executed **on the HA side**
  (the integration awaits each step), not in the extension.

### Command list

Browser Mod–compatible (field names identical to Browser Mod's `services.yaml`; HA strips
`browser_id`/`user_id` before sending):

| command | data | behaviour in the extension |
| :--- | :--- | :--- |
| `navigate` | `path` | If `path` is a full URL (`scheme://`) → load it in the **target tab**. Otherwise treat as HA path: on an HA tab use HA's in-app navigation (`history.pushState` + `location-changed` event, like Browser Mod); on a non-HA tab load `<ha_url><path>`. |
| `refresh` | `local_storage_items?` (list of keys to clear first, HA tabs only) | Reload the target tab. |
| `popup` | `title?`, `content` (string = Markdown/plain text; object = Lovelace card config → only rendered on HA tabs via HA's own card helpers, else the overlay shows the title plus the text "This popup needs a Home Assistant tab"), `right_button?`, `left_button?`, `dismissable?` (default true), `autoclose?`, `timeout?` (ms), `tag?`, `size?`/`initial_style?` (`normal`\|`wide`\|`fullscreen`), `style?` (CSS string). Button actions: `right_button_action`/`left_button_action`/`dismiss_action`/`timeout_action` are **executed HA-side** — the extension only reports `browser_control/event` `popup_button` `{tag, button:"right"\|"left"}`, `popup_dismissed`, `popup_timeout`, and HA runs the stored action. | Overlay in a closed Shadow DOM in the target tab (any page); focus-trapped, Esc dismisses if dismissable. |
| `more_info` | `entity`, `view?`, `large?`, `ignore_popup_card?` | HA tabs: dispatch `hass-more-info`. Non-HA tab: open `<ha_url>/history?entity_id=<entity>` in a new tab. |
| `close_popup` | `all?`, `tag?` | Close our overlay(s). |
| `set_popup_style` | `all?`, `tag?`, `style?`, `direction?` | Change size of open overlay(s). |
| `notification` | `message`, `duration?` (ms, default 5000), `action_text?` | In-page toast (Shadow DOM) on the target tab; if `system: true` (extension extra) or the tab is not visible → `notifications.create`. Clicking the action → event `notification_action`; HA runs the `action`. |
| `set_theme` | `theme?`, `dark?` (`auto`\|`light`\|`dark`), `primaryColor?`, `accentColor?` | HA tabs only (fires `settheme`/stores `selectedTheme` like Browser Mod); others → `unsupported_on_page`. |
| `console` | `message` | `console.log` in the target tab's page context. |
| `javascript` | `code` | **Disabled by default** (options toggle "Allow JavaScript from Home Assistant" + optional origin allowlist). Runs in the page's MAIN world: Chrome `userScripts.execute` when available, else `scripting.executeScript` with a `<script>` element injection (may be blocked by page CSP → error `csp_blocked`). Firefox: `userScripts` / same fallback. |

Extras (not in Browser Mod):

| command | data | behaviour |
| :--- | :--- | :--- |
| `open_tab` | `url`, `active?` (default true), `window?` (`current`\|`new`\|window id), `pinned?`, `incognito?` | `tabs.create` / `windows.create`. Result `{tab_id}`. |
| `close_tab` | `tab_id?` (default target tab), `match?` (URL glob) | Close one or all matching tabs. |
| `switch_tab` | `tab_id?` \| `index?` \| `match?` (URL glob or title substring) \| `direction?` (`next`\|`previous`) | Activate tab and focus its window. |
| `reload_tab` | `tab_id?`, `bypass_cache?` | |
| `go_back` / `go_forward` | `tab_id?` | |
| `duplicate_tab`, `pin_tab`, `mute_tab` | `tab_id?`, `pinned?`/`muted?` (bool, toggle if omitted) | |
| `zoom` | `tab_id?`, `factor` (0.25–5) | `tabs.setZoom`. |
| `window` | `state` (`normal`\|`minimized`\|`maximized`\|`fullscreen`), `window_id?` | `windows.update`. |
| `screenshot` | `tab_id?`, `format?` (`png`\|`jpeg`), `quality?` | `tabs.captureVisibleTab`; result `{image: base64, mime}`; also updates the camera entity. |
| `list_tabs` | — | Result `{tabs: TabInfo[]}` (§5). |
| `scroll` | `to?` (`top`\|`bottom`), `by?` (px) | In target tab. |
| `media` | `action` (`play`\|`pause`\|`toggle`\|`mute`\|`unmute`\|`volume`\|`seek`), `value?` | First playing (else first) `<video>/<audio>` in target tab. |
| `fullscreen_element` | `selector?` | Request fullscreen on element/page (needs user gesture on some browsers → may fail; reported). |
| `kiosk` | `enabled` | Hide browser UI where possible: window fullscreen + page overlay of nothing; best-effort. |

**Target tab** for page-level commands: `data.tab_id` if given, else the active tab of the last
focused normal window.

## 5. State (`update.data`) — keys and resulting entities

Browser Mod–compatible keys (same names, same entities, same units):

| key | type | entity | notes |
| :--- | :--- | :--- | :--- |
| `browserID` | str | sensor "Browser ID" | = browser_id (HA fills it) |
| `path` | str | sensor "Browser path" | pathname of active tab; attributes `pathSegments`, `url`, `title` |
| `visibility` | `visible`\|`hidden` | sensor "Browser visibility" | active tab's document visibility AND window focused/not minimized |
| `userAgent` | str | sensor "Browser userAgent" | |
| `currentUser` | str\|null | sensor "Browser user" | HA user name of the token |
| `fullyKiosk` | bool | binary_sensor "Browser FullyKiosk" | always false |
| `width`,`height` | int px | sensors | active tab viewport |
| `battery_level` | number % | sensor (device_class battery) | only if Battery API available (Chrome) |
| `charging` | bool | binary_sensor "Browser charging" | idem |
| `darkMode` | bool | binary_sensor "Browser dark mode" | `prefers-color-scheme` |
| `activity` | bool | binary_sensor "Browser activity" (device_class motion) | true on pointer/keyboard input in any tab; resets after 15 s without input (same cooldown as Browser Mod); `activityType` attribute |

Extras:

| key | type | entity |
| :--- | :--- | :--- |
| `url`, `title` | str | sensors "Active tab URL", "Active tab title" |
| `tabs` | `TabInfo[]` = `{id, window_id, index, url, title, active, pinned, audible, muted, discarded}` | sensor "Tab count" (state = length, attribute `tabs`); select "Active tab" (options = `"<index>: <title>"`) |
| `windows` | int | sensor "Window count" |
| `idle_state` | `active`\|`idle`\|`locked` | sensor (`idle` API, 60 s threshold) |
| `audible`, `muted` | bool | binary_sensor "Playing audio"; switch "Muted" (mute_tab) |
| `zoom` | number | number "Zoom" (25–500 %) |
| `window_state` | str | select "Window state" (§4 `window`) |
| `media` | `{state: playing\|paused\|idle, title?, duration?, position?, volume?, muted?}` | **media_player** "Browser player" (play/pause/volume/mute/seek via `media`) |
| `screenshot` | (not in state) | camera "Screenshot" (image from last `screenshot`; button "Take screenshot") |

Buttons (call the command): Refresh, Back, Forward, New tab, Close tab, Next tab, Previous tab,
Take screenshot. Text entity "Navigate" (set value → `navigate`).

All entities: `available` iff the browser has an open `connect` subscription.

## 6. Services (integration)

Domain `browser_control`. Every Browser Mod service with **identical field names and selectors**
(`browser_id` accepts browser IDs, device IDs, or a list; `user_id` = HA person/user IDs → all
browsers whose connected user matches; neither → all connected browsers):

`navigate, refresh, popup, more_info, close_popup, set_popup_style, notification, set_theme,
console, javascript, sequence, delay, change_browser_id, deregister_browser`
plus the extras of §4 (`open_tab, close_tab, switch_tab, reload_tab, go_back, go_forward,
duplicate_tab, pin_tab, mute_tab, zoom, window, screenshot, list_tabs, scroll, media,
fullscreen_element, kiosk`). `list_tabs` and `screenshot` support `response` (SupportsResponse.OPTIONAL)
when exactly one browser is targeted.

`javascript` and `deregister_browser` require an admin caller (`call.context.user_id` admin or
automation context). Popup/notification `*_action` fields are HA action sequences executed
with `script.Script` on the matching `browser_control_event`.

**Compatibility switch** (config entry option `register_browser_mod_services`, default off):
also register every Browser Mod service under the `browser_mod` domain with the same handlers,
**only if** the `browser_mod` integration is not loaded (repair issue + refuse otherwise).

## 7. Capabilities

`connect.capabilities` lists what this browser build supports, e.g.
`["tabs","windows","screenshot","notifications","battery","userscripts","idle","media"]`.
HA creates only entities whose capability is present and answers service calls for missing
capabilities with `ServiceValidationError("<browser>: unsupported")`.

## 8. v0.2 additions: screen light, screensaver, webcam camera

### 8.1 Screen light (Browser Mod's `light` "screen")

- Capability `screen`. Entity: **light** "Screen" (`<browser_id>_screen`), color mode `brightness`.
  - `on` = page visible; `off` = **blackout** (fully black, pointer events blocked so the
    page can't be clicked through).
  - `brightness` 1–255 dims the page while on: a black overlay with opacity
    `(255 - brightness) / 255 * 0.95` (never fully black while "on"; that's `off`).
- Commands (HA → extension): `screen_on` `{brightness?: 1..255}`, `screen_off` `{}`.
- State keys: `screen_on: bool`, `screen_brightness: int 1..255` (same names as Browser Mod).
- **Scope:** the overlay is applied to **every tab of every normal window** (content script
  overlay, closed Shadow DOM, highest `z-index`, above our own popups and toasts) and to new tabs as they load, so switching tabs doesn't escape it. Browser UI
  (tab strip, address bar) can't be covered by an extension; `kiosk` handles that separately.
- Waking: with the screen `off`, a pointer down or key press on the blackout does **not** turn
  it on by itself; it fires event `screen_wake_request` (so HA decides, as with Browser Mod).
  Exception: the screensaver (8.2) wakes locally if `screensaver_wake_on_input` is true.
- Persisted in `storage.local` across browser restarts; re-applied on startup and sent in the
  full `update`.

### 8.2 Screensaver

- Capability `screen` (same overlay). Config entities (HA side, per browser; values pushed to
  the extension with command `screensaver_config`): **number** "Screensaver timeout"
  (0 = disabled, 10–86400 s, default 0), **switch** "Screensaver wakes on input" (default on).
- Behaviour (extension): after `timeout` seconds without activity (the same input events as
  the `activity` sensor, in any tab) → blackout (`screen_on:false`, extra state
  `screensaver_active: true`). Input while the screensaver is active → if wake-on-input,
  restore the previous screen state locally; else fire `screen_wake_request`.
  `screen_on` from HA always clears the screensaver.
- State key: `screensaver_active: bool` → **binary_sensor** "Screensaver".

### 8.3 Webcam camera (Browser Mod's camera)

- Capability `webcam`, only after the user enabled it in the extension options **and** granted
  camera access (Chromium: `getUserMedia` in the offscreen document; Firefox: in an extension
  page opened once for the permission, then the background page). Off by default.
- Entity: **camera** "Webcam" (`<browser_id>_webcam`), separate from the screenshot camera.
- The extension sends JPEG snapshots with WS command `browser_control/frame`
  `{browser_id, kind: "webcam", mime: "image/jpeg", image: <base64>}` (new §3 command),
  at the interval set by HA's **number** "Webcam interval" (1–60 s, default 5; pushed with
  command `webcam_config {interval, enabled}`) and on request: command `webcam_snapshot`
  (`want_result`, result `{image, mime}`); HA uses it for `camera.snapshot`/the camera image.
- **switch** "Webcam" (on = capturing and sending frames; off = camera released, the
  browser's in-use indicator goes away). State key `webcam_on: bool`.
- Frames: max 1280×720, JPEG quality 0.7; never stored by the extension.

### 8.4 Services

None added: like Browser Mod, the screen is controlled through the Screen light entity
(`light.turn_on` with `brightness`, `light.turn_off`), and the webcam through its switch and
camera entities.

## 9. Non-goals

Fully Kiosk APIs (only exist inside the Fully Kiosk Android app, which can't run extensions).
Planned for v0.3: Browser Mod's frontend settings panel (per-browser HA frontend settings on HA
tabs), and `toast`, `alert`, `confirm` services (`confirm` returns the user's answer as a
service response).
