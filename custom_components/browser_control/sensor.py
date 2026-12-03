"""Sensors for Browser Mod-compatible and extra state keys (§5)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import PERCENTAGE, EntityCategory

from .const import (
    CAP_BATTERY,
    CAP_IDLE,
    CAP_TABS,
    CAP_WINDOWS,
    MAX_TABS_LISTED,
    JsonDict,
)
from .entity import (
    BrowserControlEntity,
    BrowserControlEntityDescription,
    async_setup_browser_platform,
    build,
    truncate,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
    from homeassistant.helpers.typing import StateType

    from . import BrowserControlConfigEntry
    from .browser import Browser

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class BrowserSensorDescription(
    BrowserControlEntityDescription, SensorEntityDescription
):
    """Sensor description with value and attribute getters."""

    value_fn: Callable[[Browser], StateType] | None = None
    attrs_fn: Callable[[Browser], JsonDict] | None = None


def _number(browser: Browser, key: str) -> StateType:
    value = browser.state.get(key)
    return (
        value
        if isinstance(value, int | float) and not isinstance(value, bool)
        else None
    )


def _tabs(browser: Browser) -> list[JsonDict]:
    tabs = browser.state.get("tabs")
    return [t for t in tabs if isinstance(t, dict)] if isinstance(tabs, list) else []


def _path_attrs(browser: Browser) -> JsonDict:
    path = str(browser.state.get("path") or "")
    return {
        "pathSegments": path.split("/"),
        "url": browser.state.get("url"),
        "title": browser.state.get("title"),
    }


_DIAG = EntityCategory.DIAGNOSTIC
DESCRIPTIONS: tuple[BrowserSensorDescription, ...] = (
    BrowserSensorDescription(
        key="browserID", entity_category=_DIAG, value_fn=lambda b: b.browser_id
    ),
    BrowserSensorDescription(key="path", entity_category=_DIAG, attrs_fn=_path_attrs),
    BrowserSensorDescription(key="visibility", entity_category=_DIAG),
    BrowserSensorDescription(key="userAgent", entity_category=_DIAG),
    BrowserSensorDescription(key="currentUser", entity_category=_DIAG),
    BrowserSensorDescription(
        key="width",
        entity_category=_DIAG,
        native_unit_of_measurement="px",
        value_fn=lambda b: _number(b, "width"),
    ),
    BrowserSensorDescription(
        key="height",
        entity_category=_DIAG,
        native_unit_of_measurement="px",
        value_fn=lambda b: _number(b, "height"),
    ),
    BrowserSensorDescription(
        key="battery_level",
        capability=CAP_BATTERY,
        device_class=SensorDeviceClass.BATTERY,
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement=PERCENTAGE,
        entity_category=_DIAG,
        value_fn=lambda b: _number(b, "battery_level"),
    ),
    BrowserSensorDescription(key="url"),
    BrowserSensorDescription(key="title"),
    BrowserSensorDescription(
        key="tabs",
        capability=CAP_TABS,
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda b: len(_tabs(b)) if "tabs" in b.state else None,
        attrs_fn=lambda b: {"tabs": _tabs(b)[:MAX_TABS_LISTED]},
    ),
    BrowserSensorDescription(
        key="windows",
        capability=CAP_WINDOWS,
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda b: _number(b, "windows"),
    ),
    BrowserSensorDescription(
        key="idle_state",
        capability=CAP_IDLE,
        device_class=SensorDeviceClass.ENUM,
        options=["active", "idle", "locked"],
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up sensors."""
    async_setup_browser_platform(
        hass, entry, async_add_entities, build(BrowserSensor, DESCRIPTIONS)
    )


class BrowserSensor(BrowserControlEntity, SensorEntity):
    """A sensor reflecting one state key."""

    platform_domain = "sensor"
    entity_description: BrowserSensorDescription

    @property
    def native_value(self) -> StateType:
        """Return the state value."""
        if self.entity_description.value_fn is not None:
            return self.entity_description.value_fn(self.browser)
        return truncate(self.browser_state.get(self.entity_description.key))

    @property
    def extra_state_attributes(self) -> JsonDict | None:
        """Return extra attributes."""
        if self.entity_description.attrs_fn is None:
            return None
        return self.entity_description.attrs_fn(self.browser)
