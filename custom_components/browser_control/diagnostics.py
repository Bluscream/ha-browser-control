"""Diagnostics; no secrets are stored server-side; image bytes are never included."""

from __future__ import annotations

from typing import TYPE_CHECKING

from .const import DOMAIN, MAX_TABS_LISTED, JsonDict

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.device_registry import DeviceEntry

    from . import BrowserControlConfigEntry
    from .browser import Browser
    from .hub import BrowserControlHub


def _browser(hub: BrowserControlHub, browser: Browser) -> JsonDict:
    state = dict(browser.state)
    tabs = state.get("tabs")
    if isinstance(tabs, list):
        state["tabs"] = tabs[:MAX_TABS_LISTED]
        state["tabs_total"] = len(tabs)
    return {
        **browser.to_stored(),
        "connected": browser.connected,
        "has_screenshot": browser.screenshot is not None,
        "webcam_frame": None
        if (frame := browser.webcam_frame) is None
        else {
            "mime": frame.mime,
            "size": len(frame.image),
            "received": frame.received.isoformat(),
        },
        "pending_actions": hub.actions.pending(browser.browser_id),
        "state": state,
    }


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant,  # noqa: ARG001 -- diagnostics platform signature.
    entry: BrowserControlConfigEntry,
) -> JsonDict:
    """Return diagnostics for the config entry."""
    hub = entry.runtime_data.hub
    return {
        "options": dict(entry.options),
        "compat_registered": entry.runtime_data.compat_registered,
        "browsers": {bid: _browser(hub, b) for bid, b in hub.browsers.items()},
    }


async def async_get_device_diagnostics(
    hass: HomeAssistant,  # noqa: ARG001 -- diagnostics platform signature.
    entry: BrowserControlConfigEntry,
    device: DeviceEntry,
) -> JsonDict:
    """Return diagnostics for one browser."""
    hub = entry.runtime_data.hub
    for domain, browser_id in device.identifiers:
        if domain == DOMAIN and (browser := hub.browsers.get(browser_id)):
            return _browser(hub, browser)
    return {}
