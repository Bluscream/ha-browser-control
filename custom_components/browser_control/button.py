"""Buttons (§5) that send one command each."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from homeassistant.components.button import ButtonEntity, ButtonEntityDescription

from .const import CAP_SCREENSHOT, CAP_TABS, JsonDict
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
class BrowserButtonDescription(
    BrowserControlEntityDescription, ButtonEntityDescription
):
    """Button description with the command it sends."""

    command: str
    data: JsonDict = field(default_factory=dict)


DESCRIPTIONS: tuple[BrowserButtonDescription, ...] = (
    BrowserButtonDescription(key="refresh", command="refresh"),
    BrowserButtonDescription(key="back", command="go_back"),
    BrowserButtonDescription(key="forward", command="go_forward"),
    BrowserButtonDescription(key="new_tab", command="open_tab", capability=CAP_TABS),
    BrowserButtonDescription(key="close_tab", command="close_tab", capability=CAP_TABS),
    BrowserButtonDescription(
        key="next_tab",
        command="switch_tab",
        data={"direction": "next"},
        capability=CAP_TABS,
    ),
    BrowserButtonDescription(
        key="previous_tab",
        command="switch_tab",
        data={"direction": "previous"},
        capability=CAP_TABS,
    ),
    BrowserButtonDescription(
        key="take_screenshot", command="screenshot", capability=CAP_SCREENSHOT
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up buttons."""
    async_setup_browser_platform(
        hass, entry, async_add_entities, build(BrowserButton, DESCRIPTIONS)
    )


class BrowserButton(BrowserControlEntity, ButtonEntity):
    """Sends its command when pressed."""

    platform_domain = "button"
    entity_description: BrowserButtonDescription

    async def async_press(self) -> None:
        """Send the command; screenshots wait for the image."""
        description = self.entity_description
        if description.command == "screenshot":
            result = await self.browser.request("screenshot", dict(description.data))
            self.browser.store_screenshot(result)
            self.hub.async_update(self.browser, {})
            return
        self.send_command(description.command, dict(description.data))
