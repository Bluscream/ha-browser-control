"""Light (§8.1): the Screen; off = blackout, brightness dims the page."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.components.light import LightEntity, LightEntityDescription
from homeassistant.components.light.const import ATTR_BRIGHTNESS, ColorMode

from .const import CAP_SCREEN, CMD_SCREEN_OFF, CMD_SCREEN_ON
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
MIN_BRIGHTNESS = 1
MAX_BRIGHTNESS = 255


@dataclass(frozen=True, kw_only=True)
class BrowserLightDescription(BrowserControlEntityDescription, LightEntityDescription):
    """Light description."""


SCREEN = BrowserLightDescription(key="screen", capability=CAP_SCREEN)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the screen light."""
    async_setup_browser_platform(
        hass, entry, async_add_entities, build(ScreenLight, (SCREEN,))
    )


class ScreenLight(BrowserControlEntity, LightEntity):
    """The page overlay of every tab: on, dimmed or blacked out."""

    platform_domain = "light"
    entity_description: BrowserLightDescription
    _attr_color_mode = ColorMode.BRIGHTNESS

    @property
    def supported_color_modes(self) -> set[ColorMode]:
        """Return the only supported mode: brightness."""
        return {ColorMode.BRIGHTNESS}

    @property
    def is_on(self) -> bool | None:
        """Return the reported screen_on state."""
        value = self.browser_state.get("screen_on")
        return value if isinstance(value, bool) else None

    @property
    def brightness(self) -> int | None:
        """Return the reported screen_brightness (1-255)."""
        value = self.browser_state.get("screen_brightness")
        if not isinstance(value, int) or isinstance(value, bool):
            return None
        return max(MIN_BRIGHTNESS, min(MAX_BRIGHTNESS, value))

    async def async_turn_on(self, **kwargs: object) -> None:
        """Show (and optionally dim) the page."""
        data: dict[str, int] = {}
        if isinstance(brightness := kwargs.get(ATTR_BRIGHTNESS), int):
            data["brightness"] = max(MIN_BRIGHTNESS, min(MAX_BRIGHTNESS, brightness))
        self.send_command(CMD_SCREEN_ON, data)

    async def async_turn_off(self, **_kwargs: object) -> None:
        """Black out the page."""
        self.send_command(CMD_SCREEN_OFF, {})
