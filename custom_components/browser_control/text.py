"""Text (§5): setting a value navigates the browser."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.components.text import TextEntity, TextEntityDescription

from .entity import (
    MAX_STATE_LENGTH,
    BrowserControlEntity,
    BrowserControlEntityDescription,
    async_setup_browser_platform,
    build,
    truncate,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from . import BrowserControlConfigEntry

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class BrowserTextDescription(BrowserControlEntityDescription, TextEntityDescription):
    """Text description."""


NAVIGATE = BrowserTextDescription(key="navigate", native_max=MAX_STATE_LENGTH)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the navigate text entity."""
    async_setup_browser_platform(
        hass, entry, async_add_entities, build(NavigateText, (NAVIGATE,))
    )


class NavigateText(BrowserControlEntity, TextEntity):
    """Shows the active URL; setting it calls `navigate`."""

    platform_domain = "text"
    entity_description: BrowserTextDescription

    @property
    def native_value(self) -> str | None:
        """Return the active tab URL."""
        return truncate(self.browser_state.get("url"))

    async def async_set_value(self, value: str) -> None:
        """Navigate to a URL or HA path."""
        self.send_command("navigate", {"path": value})
