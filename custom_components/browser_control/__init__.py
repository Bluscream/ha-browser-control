"""Browser Control: control browsers from Home Assistant via a browser extension."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.dispatcher import async_dispatcher_send

from .const import (
    BROWSER_MOD_DOMAIN,
    CONF_ACTIVITY_COOLDOWN,
    CONF_REGISTER_BROWSER_MOD_SERVICES,
    DEFAULT_ACTIVITY_COOLDOWN,
    DOMAIN,
    ISSUE_BROWSER_MOD_CONFLICT,
    SIGNAL_BROWSER_REMOVED,
)
from .hub import DATA_HUB, BrowserControlHub
from .services import (
    async_register_compat_services,
    async_register_services,
    async_remove_compat_services,
)
from .websocket import async_register_websocket_commands

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.device_registry import DeviceEntry
    from homeassistant.helpers.typing import ConfigType

PLATFORMS: list[Platform] = [
    Platform.BINARY_SENSOR,
    Platform.BUTTON,
    Platform.CAMERA,
    Platform.LIGHT,
    Platform.MEDIA_PLAYER,
    Platform.NUMBER,
    Platform.SELECT,
    Platform.SENSOR,
    Platform.SWITCH,
    Platform.TEXT,
]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


@dataclass
class BrowserControlData:
    """Runtime data of the config entry."""

    hub: BrowserControlHub
    compat_registered: bool


type BrowserControlConfigEntry = ConfigEntry[BrowserControlData]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:  # noqa: ARG001 -- HA's async_setup signature; YAML config is not supported.
    """Create the hub, register WebSocket commands and services once."""
    hub = BrowserControlHub(hass)
    await hub.async_load()
    hass.data[DATA_HUB] = hub
    async_register_websocket_commands(hass)
    async_register_services(hass)
    return True


def _setup_compat(hass: HomeAssistant, entry: BrowserControlConfigEntry) -> bool:
    """Register browser_mod aliases if enabled and browser_mod is not loaded."""
    if not entry.options.get(CONF_REGISTER_BROWSER_MOD_SERVICES, False):
        ir.async_delete_issue(hass, DOMAIN, ISSUE_BROWSER_MOD_CONFLICT)
        return False
    if BROWSER_MOD_DOMAIN in hass.config.components:
        ir.async_create_issue(
            hass,
            DOMAIN,
            ISSUE_BROWSER_MOD_CONFLICT,
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key=ISSUE_BROWSER_MOD_CONFLICT,
        )
        return False
    ir.async_delete_issue(hass, DOMAIN, ISSUE_BROWSER_MOD_CONFLICT)
    async_register_compat_services(hass)
    return True


async def async_setup_entry(
    hass: HomeAssistant, entry: BrowserControlConfigEntry
) -> bool:
    """Attach the entry to the hub and set up the platforms."""
    hub = hass.data[DATA_HUB]
    hub.entry = entry
    hub.activity_cooldown = float(
        entry.options.get(CONF_ACTIVITY_COOLDOWN, DEFAULT_ACTIVITY_COOLDOWN)
    )
    for browser in hub.browsers.values():
        hub.async_sync_device(browser)
    entry.runtime_data = BrowserControlData(
        hub=hub, compat_registered=_setup_compat(hass, entry)
    )
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(
    hass: HomeAssistant, entry: BrowserControlConfigEntry
) -> bool:
    """Unload platforms and detach the entry; connections stay open."""
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    if entry.runtime_data.compat_registered:
        async_remove_compat_services(hass)
    hub = entry.runtime_data.hub
    hub.entry = None
    hub.live_entities.clear()
    await hub.async_save()
    return True


async def async_remove_config_entry_device(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    device: DeviceEntry,
) -> bool:
    """Allow deleting a browser device unless the browser is connected."""
    hub = entry.runtime_data.hub
    for domain, browser_id in device.identifiers:
        if domain != DOMAIN or (browser := hub.browsers.get(browser_id)) is None:
            continue
        if browser.connected:
            return False
        del hub.browsers[browser_id]
        hub.actions.forget(browser_id)
        hub.live_entities.pop(browser_id, None)
        # Platforms must forget the unique_ids, or a reconnect gets no entities.
        async_dispatcher_send(hass, SIGNAL_BROWSER_REMOVED, browser_id)
        await hub.async_save()
    return True
