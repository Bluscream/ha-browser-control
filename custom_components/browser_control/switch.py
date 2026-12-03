"""Switch (§5): mute the target tab."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.components.switch import SwitchEntity, SwitchEntityDescription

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
class BrowserSwitchDescription(
    BrowserControlEntityDescription, SwitchEntityDescription
):
    """Switch description."""


MUTED = BrowserSwitchDescription(key="muted", capability=CAP_TABS)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up switches."""
    async_setup_browser_platform(
        hass, entry, async_add_entities, build(MutedSwitch, (MUTED,))
    )


class MutedSwitch(BrowserControlEntity, SwitchEntity):
    """Whether the target tab is muted."""

    platform_domain = "switch"
    entity_description: BrowserSwitchDescription

    @property
    def is_on(self) -> bool | None:
        """Return the reported mute state."""
        value = self.browser_state.get("muted")
        return value if isinstance(value, bool) else None

    async def async_turn_on(self, **_kwargs: object) -> None:
        """Mute the tab."""
        self.send_command("mute_tab", {"muted": True})

    async def async_turn_off(self, **_kwargs: object) -> None:
        """Unmute the tab."""
        self.send_command("mute_tab", {"muted": False})
