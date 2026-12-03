"""Base entity and platform helper shared by every Browser Control platform."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, ClassVar

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity import Entity, EntityDescription

from .const import (
    DOMAIN,
    SIGNAL_BROWSER_ADDED,
    SIGNAL_BROWSER_REMOVED,
    JsonDict,
    signal_browser_updated,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from .browser import Browser
    from .hub import BrowserControlHub

MAX_STATE_LENGTH = 255
_CAMEL = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")


def snake(key: str) -> str:
    """Convert a state key such as userAgent to user_agent."""
    return _CAMEL.sub("_", key).lower()


def truncate(value: object) -> str | None:
    """Return a state string capped at HA's 255 character limit."""
    if value is None:
        return None
    text = str(value)
    if len(text) <= MAX_STATE_LENGTH:
        return text
    return f"{text[: MAX_STATE_LENGTH - 5]}..."


@dataclass(frozen=True, kw_only=True)
class BrowserControlEntityDescription(EntityDescription):
    """Description with the capability (§7) an entity requires."""

    capability: str | None = None


class BrowserControlEntity(Entity):
    """An entity belonging to one browser; available while it is connected."""

    _attr_has_entity_name = True
    _attr_should_poll = False
    platform_domain: ClassVar[str]

    def __init__(
        self,
        hub: BrowserControlHub,
        browser: Browser,
        description: BrowserControlEntityDescription,
    ) -> None:
        """Initialize the entity."""
        self.hub = hub
        self.browser = browser
        self.entity_description = description
        browser_id = browser.browser_id
        self._attr_unique_id = f"{browser_id}_{description.key}"
        self._attr_translation_key = description.translation_key or snake(
            description.key
        )
        self.entity_id = f"{self.platform_domain}.{browser_id}_{snake(description.key)}"
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, browser_id)})

    @property
    def available(self) -> bool:
        """Return True while the browser has an open connect subscription."""
        return self.browser.connected

    @property
    def browser_state(self) -> JsonDict:
        """Return the last reported state of the browser."""
        return self.browser.state

    async def async_added_to_hass(self) -> None:
        """Subscribe to browser updates."""
        browser_id = self.browser.browser_id
        self.hub.live_entities.setdefault(browser_id, set()).add(self)
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass, signal_browser_updated(browser_id), self._handle_update
            )
        )
        self.async_on_remove(self._forget)

    @callback
    def _forget(self) -> None:
        self.hub.live_entities.get(self.browser.browser_id, set()).discard(self)

    @callback
    def _handle_update(self) -> None:
        self.async_write_ha_state()

    def send_command(self, command: str, data: JsonDict) -> None:
        """Send a command to the browser or raise if it is offline."""
        if not self.browser.connected:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="not_connected",
                translation_placeholders={"browser_id": self.browser.browser_id},
            )
        self.browser.send(command, data)


type EntityFactory = Callable[[BrowserControlHub, Browser], Iterable[Entity]]


@callback
def async_setup_browser_platform(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
    factory: EntityFactory,
) -> None:
    """Add entities for known browsers now and for new ones as they connect."""
    hub: BrowserControlHub = entry.runtime_data.hub
    added: dict[str, set[str | None]] = {}

    @callback
    def _add(browser: Browser) -> None:
        seen = added.setdefault(browser.browser_id, set())
        new = [e for e in factory(hub, browser) if e.unique_id not in seen]
        seen.update(e.unique_id for e in new)
        if new:
            async_add_entities(new)

    @callback
    def _removed(browser_id: str) -> None:
        added.pop(browser_id, None)

    entry.async_on_unload(async_dispatcher_connect(hass, SIGNAL_BROWSER_ADDED, _add))
    entry.async_on_unload(
        async_dispatcher_connect(hass, SIGNAL_BROWSER_REMOVED, _removed)
    )
    for browser in list(hub.browsers.values()):
        _add(browser)


def build[D: BrowserControlEntityDescription](
    cls: Callable[[BrowserControlHub, Browser, D], Entity],
    descriptions: Iterable[D],
) -> EntityFactory:
    """Return a factory creating `cls` for each description the browser supports."""
    descs = tuple(descriptions)

    def _factory(hub: BrowserControlHub, browser: Browser) -> list[Entity]:
        return [
            cls(hub, browser, d) for d in descs if browser.has_capability(d.capability)
        ]

    return _factory
