"""Constants for the Browser Control integration."""

from __future__ import annotations

import re
from typing import Any, Final

DOMAIN: Final = "browser_control"
BROWSER_MOD_DOMAIN: Final = "browser_mod"
PROTOCOL_VERSION: Final = 1

type JsonDict = dict[str, Any]

EVENT_BROWSER_CONTROL: Final = "browser_control_event"

CONF_REGISTER_BROWSER_MOD_SERVICES: Final = "register_browser_mod_services"
CONF_ACTIVITY_COOLDOWN: Final = "activity_cooldown"
DEFAULT_ACTIVITY_COOLDOWN: Final = 15

ISSUE_BROWSER_MOD_CONFLICT: Final = "browser_mod_conflict"

BROWSER_ID_RE: Final = re.compile(r"^[a-z0-9_]{1,64}$")

# Seconds the extension has to answer a command sent with want_result (§4).
RESULT_TIMEOUT: Final = 30.0

# Cap for the tabs list in diagnostics and entity attributes.
MAX_TABS_LISTED: Final = 25

# Cap for stored, not yet triggered popup/notification actions per browser.
MAX_PENDING_ACTIONS: Final = 50

# Capabilities (§7).
CAP_TABS: Final = "tabs"
CAP_WINDOWS: Final = "windows"
CAP_SCREENSHOT: Final = "screenshot"
CAP_BATTERY: Final = "battery"
CAP_IDLE: Final = "idle"
CAP_MEDIA: Final = "media"
CAP_SCREEN: Final = "screen"
CAP_WEBCAM: Final = "webcam"

# Commands of the screen light, screensaver and webcam (§8).
CMD_SCREEN_ON: Final = "screen_on"
CMD_SCREEN_OFF: Final = "screen_off"
CMD_SCREENSAVER_CONFIG: Final = "screensaver_config"
CMD_WEBCAM_CONFIG: Final = "webcam_config"
CMD_WEBCAM_SNAPSHOT: Final = "webcam_snapshot"

# Screensaver timeout (§8.2): 0 disables it, else MIN..MAX seconds.
SCREENSAVER_TIMEOUT_MIN: Final = 10
SCREENSAVER_TIMEOUT_MAX: Final = 86400

# Webcam (§8.3).
WEBCAM_INTERVAL_MIN: Final = 1
WEBCAM_INTERVAL_MAX: Final = 60
WEBCAM_INTERVAL_DEFAULT: Final = 5
WEBCAM_SNAPSHOT_TIMEOUT: Final = 10.0
FRAME_KIND_WEBCAM: Final = "webcam"
FRAME_MIMES: Final = ("image/jpeg", "image/png", "image/webp")
# Cap for one decoded frame (2 MiB); frames live in memory only.
MAX_FRAME_BYTES: Final = 2 * 1024 * 1024

# Signals.
SIGNAL_BROWSER_ADDED: Final = f"{DOMAIN}_browser_added"
SIGNAL_BROWSER_REMOVED: Final = f"{DOMAIN}_browser_removed"


def signal_browser_updated(browser_id: str) -> str:
    """Return the dispatcher signal for state updates of one browser."""
    return f"{DOMAIN}_browser_updated_{browser_id}"


# Browser Mod compatible commands forwarded to the extension.
BROWSER_MOD_COMMANDS: Final = (
    "navigate",
    "refresh",
    "popup",
    "more_info",
    "close_popup",
    "set_popup_style",
    "notification",
    "set_theme",
    "console",
    "javascript",
)

# Extras (§4).
EXTRA_COMMANDS: Final = (
    "open_tab",
    "close_tab",
    "switch_tab",
    "reload_tab",
    "go_back",
    "go_forward",
    "duplicate_tab",
    "pin_tab",
    "mute_tab",
    "zoom",
    "window",
    "screenshot",
    "list_tabs",
    "scroll",
    "media",
    "fullscreen_element",
    "kiosk",
)

# Services executed on the HA side.
SERVICE_SEQUENCE: Final = "sequence"
SERVICE_DELAY: Final = "delay"
SERVICE_CHANGE_BROWSER_ID: Final = "change_browser_id"
SERVICE_DEREGISTER_BROWSER: Final = "deregister_browser"

# Every service Browser Mod registers; aliased by the compatibility switch.
BROWSER_MOD_SERVICES: Final = (
    *BROWSER_MOD_COMMANDS,
    SERVICE_SEQUENCE,
    SERVICE_DELAY,
    SERVICE_CHANGE_BROWSER_ID,
    SERVICE_DEREGISTER_BROWSER,
)

ADMIN_SERVICES: Final = frozenset({"javascript", SERVICE_DEREGISTER_BROWSER})
RESPONSE_SERVICES: Final = frozenset({"list_tabs", "screenshot"})

COMMAND_CAPABILITY: Final[dict[str, str]] = {
    "open_tab": CAP_TABS,
    "close_tab": CAP_TABS,
    "switch_tab": CAP_TABS,
    "duplicate_tab": CAP_TABS,
    "pin_tab": CAP_TABS,
    "mute_tab": CAP_TABS,
    "zoom": CAP_TABS,
    "list_tabs": CAP_TABS,
    "window": CAP_WINDOWS,
    "kiosk": CAP_WINDOWS,
    "screenshot": CAP_SCREENSHOT,
    "media": CAP_MEDIA,
}

# Events reported by the extension that resolve a stored action.
EVENT_POPUP_BUTTON: Final = "popup_button"
EVENT_POPUP_DISMISSED: Final = "popup_dismissed"
EVENT_POPUP_TIMEOUT: Final = "popup_timeout"
EVENT_NOTIFICATION_ACTION: Final = "notification_action"
EVENT_ACTIVITY: Final = "activity"
EVENT_SCREEN_WAKE_REQUEST: Final = "screen_wake_request"

DEVICE_TRIGGER_TYPES: Final = (
    EVENT_POPUP_BUTTON,
    EVENT_POPUP_DISMISSED,
    EVENT_POPUP_TIMEOUT,
    EVENT_NOTIFICATION_ACTION,
    EVENT_ACTIVITY,
    EVENT_SCREEN_WAKE_REQUEST,
)

# Device trigger types offered only to browsers with this capability.
TRIGGER_CAPABILITY: Final[dict[str, str]] = {EVENT_SCREEN_WAKE_REQUEST: CAP_SCREEN}

POPUP_ACTION_FIELDS: Final[dict[str, str]] = {
    "right_button_action": "right",
    "left_button_action": "left",
    "dismiss_action": "dismiss",
    "timeout_action": "timeout",
}
