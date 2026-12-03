"""Device triggers for browser_control_event."""

from __future__ import annotations

from typing import TYPE_CHECKING

import probatio as vol
from homeassistant.components.device_automation import DEVICE_TRIGGER_BASE_SCHEMA
from homeassistant.components.homeassistant.triggers import event as event_trigger
from homeassistant.const import (
    CONF_DEVICE_ID,
    CONF_DOMAIN,
    CONF_EVENT_DATA,
    CONF_PLATFORM,
    CONF_TYPE,
)
from homeassistant.helpers import device_registry as dr

from .const import (
    DEVICE_TRIGGER_TYPES,
    DOMAIN,
    EVENT_BROWSER_CONTROL,
    TRIGGER_CAPABILITY,
)
from .hub import DATA_HUB

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant
    from homeassistant.helpers.trigger import TriggerActionType, TriggerInfo
    from homeassistant.helpers.typing import ConfigType

TRIGGER_SCHEMA = DEVICE_TRIGGER_BASE_SCHEMA.extend(
    {vol.Required(CONF_TYPE): vol.In(DEVICE_TRIGGER_TYPES)}
)


def _browser_id(hass: HomeAssistant, device_id: str) -> str | None:
    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        return None
    return next((i for d, i in device.identifiers if d == DOMAIN), None)


async def async_get_triggers(
    hass: HomeAssistant, device_id: str
) -> list[dict[str, str]]:
    """List the triggers of a browser device (capability-gated ones if supported)."""
    if (browser_id := _browser_id(hass, device_id)) is None:
        return []
    hub = hass.data.get(DATA_HUB)
    browser = None if hub is None else hub.browsers.get(browser_id)
    return [
        {
            CONF_PLATFORM: "device",
            CONF_DOMAIN: DOMAIN,
            CONF_DEVICE_ID: device_id,
            CONF_TYPE: trigger_type,
        }
        for trigger_type in DEVICE_TRIGGER_TYPES
        if browser is None
        or browser.has_capability(TRIGGER_CAPABILITY.get(trigger_type))
    ]


async def async_attach_trigger(
    hass: HomeAssistant,
    config: ConfigType,
    action: TriggerActionType,
    trigger_info: TriggerInfo,
) -> CALLBACK_TYPE:
    """Attach an event trigger for this browser and event type."""
    browser_id = _browser_id(hass, config[CONF_DEVICE_ID])
    event_config = event_trigger.TRIGGER_SCHEMA(
        {
            CONF_PLATFORM: "event",
            event_trigger.CONF_EVENT_TYPE: EVENT_BROWSER_CONTROL,
            CONF_EVENT_DATA: {
                "browser_id": browser_id,
                "event": config[CONF_TYPE],
            },
        }
    )
    return await event_trigger.async_attach_trigger(
        hass, event_config, action, trigger_info, platform_type="device"
    )
