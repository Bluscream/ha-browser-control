"""Binary sensors: FullyKiosk, charging, dark mode, activity, audio, screensaver."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING

from homeassistant.components.binary_sensor import (
    BinarySensorEntity,
    BinarySensorEntityDescription,
)
from homeassistant.components.binary_sensor.const import BinarySensorDeviceClass
from homeassistant.const import EntityCategory
from homeassistant.core import callback
from homeassistant.helpers.event import async_track_point_in_utc_time
from homeassistant.util import dt as dt_util

from .const import CAP_BATTERY, CAP_SCREEN, CAP_TABS, JsonDict
from .entity import (
    BrowserControlEntity,
    BrowserControlEntityDescription,
    async_setup_browser_platform,
)

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant
    from homeassistant.helpers.entity import Entity
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from . import BrowserControlConfigEntry
    from .browser import Browser
    from .hub import BrowserControlHub

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class BrowserBinarySensorDescription(
    BrowserControlEntityDescription, BinarySensorEntityDescription
):
    """Binary sensor description."""


_DIAG = EntityCategory.DIAGNOSTIC
DESCRIPTIONS: tuple[BrowserBinarySensorDescription, ...] = (
    BrowserBinarySensorDescription(key="fullyKiosk", entity_category=_DIAG),
    BrowserBinarySensorDescription(
        key="charging",
        capability=CAP_BATTERY,
        device_class=BinarySensorDeviceClass.BATTERY_CHARGING,
        entity_category=_DIAG,
    ),
    BrowserBinarySensorDescription(key="darkMode", entity_category=_DIAG),
    BrowserBinarySensorDescription(
        key="audible", capability=CAP_TABS, device_class=BinarySensorDeviceClass.SOUND
    ),
    BrowserBinarySensorDescription(key="screensaver_active", capability=CAP_SCREEN),
)
ACTIVITY = BrowserBinarySensorDescription(
    key="activity", device_class=BinarySensorDeviceClass.MOTION
)


def _entities(hub: BrowserControlHub, browser: Browser) -> list[Entity]:
    entities: list[Entity] = [
        BrowserBinarySensor(hub, browser, d)
        for d in DESCRIPTIONS
        if browser.has_capability(d.capability)
    ]
    entities.append(ActivityBinarySensor(hub, browser, ACTIVITY))
    return entities


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up binary sensors."""
    async_setup_browser_platform(hass, entry, async_add_entities, _entities)


class BrowserBinarySensor(BrowserControlEntity, BinarySensorEntity):
    """A binary sensor reflecting one boolean state key."""

    platform_domain = "binary_sensor"
    entity_description: BrowserBinarySensorDescription

    @property
    def is_on(self) -> bool | None:
        """Return the reported value."""
        value = self.browser_state.get(self.entity_description.key)
        return value if isinstance(value, bool) else None


class ActivityBinarySensor(BrowserBinarySensor):
    """On for `activity_cooldown` seconds after the last reported input."""

    _expire_unsub: CALLBACK_TYPE | None = None
    _scheduled_for: datetime | None = None

    @property
    def is_on(self) -> bool:
        """Return True within the cooldown after the last activity."""
        last = self.browser.last_activity
        if last is None:
            return False
        return dt_util.utcnow() < last + self._cooldown

    @property
    def _cooldown(self) -> timedelta:
        return timedelta(seconds=self.hub.activity_cooldown)

    @property
    def extra_state_attributes(self) -> JsonDict:
        """Return the type of the last activity."""
        return {"activityType": self.browser_state.get("activityType", "unknown")}

    async def async_added_to_hass(self) -> None:
        """Subscribe and cancel the expiry timer on removal."""
        await super().async_added_to_hass()
        self.async_on_remove(self._cancel_expiry)

    @callback
    def _cancel_expiry(self) -> None:
        if self._expire_unsub is not None:
            self._expire_unsub()
            self._expire_unsub = None

    @callback
    def _handle_update(self) -> None:
        last = self.browser.last_activity
        if last is not None and last != self._scheduled_for:
            self._cancel_expiry()
            self._scheduled_for = last
            self._expire_unsub = async_track_point_in_utc_time(
                self.hass, self._expired, last + self._cooldown
            )
        super()._handle_update()

    @callback
    def _expired(self, _now: datetime) -> None:
        self._expire_unsub = None
        self.async_write_ha_state()
