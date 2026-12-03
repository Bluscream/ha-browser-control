"""Number (§5): zoom of the target tab in percent."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.components.number import (
    NumberEntity,
    NumberEntityDescription,
    NumberMode,
)
from homeassistant.const import PERCENTAGE

from .const import CAP_TABS
from .entity import (
    BrowserControlEntity,
    BrowserControlEntityDescription,
    async_setup_browser_platform,
    build,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from . import BrowserControlConfigEntry

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class BrowserNumberDescription(
    BrowserControlEntityDescription, NumberEntityDescription
):
    """Number description."""


ZOOM = BrowserNumberDescription(
    key="zoom",
    capability=CAP_TABS,
    native_min_value=25,
    native_max_value=500,
    native_step=5,
    native_unit_of_measurement=PERCENTAGE,
    mode=NumberMode.BOX,
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up numbers."""
    async_setup_browser_platform(
        hass, entry, async_add_entities, build(ZoomNumber, (ZOOM,))
    )


class ZoomNumber(BrowserControlEntity, NumberEntity):
    """Zoom of the target tab; state key `zoom` is a factor (1.0 = 100 %)."""

    platform_domain = "number"
    entity_description: BrowserNumberDescription

    @property
    def native_value(self) -> float | None:
        """Return the zoom in percent."""
        value = self.browser_state.get("zoom")
        if not isinstance(value, int | float) or isinstance(value, bool):
            return None
        return round(float(value) * 100, 1)

    async def async_set_native_value(self, value: float) -> None:
        """Set the zoom."""
        self.send_command("zoom", {"factor": value / 100})
