"""Selects (§5): active tab and window state."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.components.select import SelectEntity, SelectEntityDescription
from homeassistant.exceptions import ServiceValidationError

from .const import CAP_TABS, CAP_WINDOWS, DOMAIN, JsonDict
from .entity import (
    BrowserControlEntity,
    BrowserControlEntityDescription,
    async_setup_browser_platform,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity import Entity
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from . import BrowserControlConfigEntry
    from .browser import Browser
    from .hub import BrowserControlHub

PARALLEL_UPDATES = 0

WINDOW_STATES = ["normal", "minimized", "maximized", "fullscreen"]


@dataclass(frozen=True, kw_only=True)
class BrowserSelectDescription(
    BrowserControlEntityDescription, SelectEntityDescription
):
    """Select description."""


ACTIVE_TAB = BrowserSelectDescription(key="active_tab", capability=CAP_TABS)
WINDOW_STATE = BrowserSelectDescription(
    key="window_state", capability=CAP_WINDOWS, options=WINDOW_STATES
)


def _entities(hub: BrowserControlHub, browser: Browser) -> list[Entity]:
    entities: list[Entity] = []
    if browser.has_capability(CAP_TABS):
        entities.append(ActiveTabSelect(hub, browser, ACTIVE_TAB))
    if browser.has_capability(CAP_WINDOWS):
        entities.append(WindowStateSelect(hub, browser, WINDOW_STATE))
    return entities


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up selects."""
    async_setup_browser_platform(hass, entry, async_add_entities, _entities)


def _label(tab: JsonDict) -> str:
    return f"{tab.get('index')}: {tab.get('title') or tab.get('url') or ''}"


class ActiveTabSelect(BrowserControlEntity, SelectEntity):
    """Tabs of the focused window; selecting one switches to it."""

    platform_domain = "select"
    entity_description: BrowserSelectDescription

    def _window_tabs(self) -> tuple[list[JsonDict], JsonDict | None]:
        raw = self.browser_state.get("tabs")
        tabs = [t for t in raw if isinstance(t, dict)] if isinstance(raw, list) else []
        active = [t for t in tabs if t.get("active")]
        current = next(
            (t for t in active if t.get("url") == self.browser_state.get("url")),
            active[0] if active else None,
        )
        if current is None:
            return tabs, None
        window = current.get("window_id")
        return [t for t in tabs if t.get("window_id") == window], current

    @property
    def options(self) -> list[str]:
        """Return the tabs of the focused window."""
        return [_label(t) for t in self._window_tabs()[0]]

    @property
    def current_option(self) -> str | None:
        """Return the active tab."""
        current = self._window_tabs()[1]
        return None if current is None else _label(current)

    async def async_select_option(self, option: str) -> None:
        """Switch to the chosen tab."""
        tab = next((t for t in self._window_tabs()[0] if _label(t) == option), None)
        if tab is None:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="unknown_tab",
                translation_placeholders={"tab": option},
            )
        self.send_command("switch_tab", {"tab_id": tab.get("id")})


class WindowStateSelect(BrowserControlEntity, SelectEntity):
    """State of the focused window."""

    platform_domain = "select"
    entity_description: BrowserSelectDescription

    @property
    def current_option(self) -> str | None:
        """Return the reported window state."""
        value = self.browser_state.get("window_state")
        return value if value in WINDOW_STATES else None

    async def async_select_option(self, option: str) -> None:
        """Change the window state."""
        self.send_command("window", {"state": option})
