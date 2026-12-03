"""Numbers: tab zoom (§5), screensaver timeout and webcam interval (§8)."""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import TYPE_CHECKING

from homeassistant.components.number import (
    NumberEntity,
    NumberEntityDescription,
    NumberMode,
)
from homeassistant.const import PERCENTAGE, EntityCategory, UnitOfTime
from homeassistant.exceptions import ServiceValidationError

from .const import (
    CAP_SCREEN,
    CAP_TABS,
    CAP_WEBCAM,
    DOMAIN,
    SCREENSAVER_TIMEOUT_MAX,
    SCREENSAVER_TIMEOUT_MIN,
    WEBCAM_INTERVAL_MAX,
    WEBCAM_INTERVAL_MIN,
)
from .entity import (
    BrowserControlEntity,
    BrowserControlEntityDescription,
    async_setup_browser_platform,
    build,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity import Entity
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from . import BrowserControlConfigEntry
    from .browser import Browser, BrowserConfig
    from .hub import BrowserControlHub

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class BrowserNumberDescription(
    BrowserControlEntityDescription, NumberEntityDescription
):
    """Number description."""


@dataclass(frozen=True, kw_only=True)
class BrowserConfigNumberDescription(BrowserNumberDescription):
    """A number backed by a field of the browser's HA-side config."""

    value_fn: Callable[[BrowserConfig], int]
    update_fn: Callable[[BrowserConfig, int], BrowserConfig]
    # Values between 0 (disabled) and this minimum are rejected.
    min_enabled: int = 0


ZOOM = BrowserNumberDescription(
    key="zoom",
    capability=CAP_TABS,
    native_min_value=25,
    native_max_value=500,
    native_step=5,
    native_unit_of_measurement=PERCENTAGE,
    mode=NumberMode.BOX,
)
CONFIG_NUMBERS: tuple[BrowserConfigNumberDescription, ...] = (
    BrowserConfigNumberDescription(
        key="screensaver_timeout",
        value_fn=lambda c: c.screensaver_timeout,
        update_fn=lambda c, v: replace(c, screensaver_timeout=v),
        min_enabled=SCREENSAVER_TIMEOUT_MIN,
        capability=CAP_SCREEN,
        entity_category=EntityCategory.CONFIG,
        native_min_value=0,
        native_max_value=SCREENSAVER_TIMEOUT_MAX,
        native_step=1,
        native_unit_of_measurement=UnitOfTime.SECONDS,
        mode=NumberMode.BOX,
    ),
    BrowserConfigNumberDescription(
        key="webcam_interval",
        value_fn=lambda c: c.webcam_interval,
        update_fn=lambda c, v: replace(c, webcam_interval=v),
        capability=CAP_WEBCAM,
        entity_category=EntityCategory.CONFIG,
        native_min_value=WEBCAM_INTERVAL_MIN,
        native_max_value=WEBCAM_INTERVAL_MAX,
        native_step=1,
        native_unit_of_measurement=UnitOfTime.SECONDS,
        mode=NumberMode.BOX,
    ),
)


def _entities(hub: BrowserControlHub, browser: Browser) -> list[Entity]:
    return [
        *build(ZoomNumber, (ZOOM,))(hub, browser),
        *build(ConfigNumber, CONFIG_NUMBERS)(hub, browser),
    ]


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up numbers."""
    async_setup_browser_platform(hass, entry, async_add_entities, _entities)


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


class ConfigNumber(BrowserControlEntity, NumberEntity):
    """An HA-owned setting; persisted in the Store and pushed to the browser."""

    platform_domain = "number"
    entity_description: BrowserConfigNumberDescription

    @property
    def native_value(self) -> float:
        """Return the stored value."""
        return self.entity_description.value_fn(self.browser.config)

    async def async_set_native_value(self, value: float) -> None:
        """Validate, store and push the value."""
        seconds = int(value)
        description = self.entity_description
        if 0 < seconds < description.min_enabled:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="invalid_screensaver_timeout",
                translation_placeholders={
                    "min": str(description.min_enabled),
                    "max": str(int(description.native_max_value or 0)),
                },
            )
        self.hub.async_set_config(
            self.browser, description.update_fn(self.browser.config, seconds)
        )
