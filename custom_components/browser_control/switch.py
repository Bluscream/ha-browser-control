"""Switches: tab mute (§5), screensaver wake on input and webcam (§8)."""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import TYPE_CHECKING

from homeassistant.components.switch import SwitchEntity, SwitchEntityDescription
from homeassistant.const import EntityCategory

from .const import CAP_SCREEN, CAP_TABS, CAP_WEBCAM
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
class BrowserSwitchDescription(
    BrowserControlEntityDescription, SwitchEntityDescription
):
    """Switch description."""


@dataclass(frozen=True, kw_only=True)
class BrowserConfigSwitchDescription(BrowserSwitchDescription):
    """A switch backed by a field of the browser's HA-side config."""

    value_fn: Callable[[BrowserConfig], bool]
    update_fn: Callable[[BrowserConfig, bool], BrowserConfig]
    # Report the extension's `webcam_on` state as attribute `capturing`.
    reports_capturing: bool = False


MUTED = BrowserSwitchDescription(key="muted", capability=CAP_TABS)
CONFIG_SWITCHES: tuple[BrowserConfigSwitchDescription, ...] = (
    BrowserConfigSwitchDescription(
        key="screensaver_wake_on_input",
        value_fn=lambda c: c.screensaver_wake_on_input,
        update_fn=lambda c, v: replace(c, screensaver_wake_on_input=v),
        capability=CAP_SCREEN,
        entity_category=EntityCategory.CONFIG,
    ),
    BrowserConfigSwitchDescription(
        key="webcam",
        capability=CAP_WEBCAM,
        value_fn=lambda c: c.webcam_enabled,
        update_fn=lambda c, v: replace(c, webcam_enabled=v),
        reports_capturing=True,
    ),
)


def _entities(hub: BrowserControlHub, browser: Browser) -> list[Entity]:
    return [
        *build(MutedSwitch, (MUTED,))(hub, browser),
        *build(ConfigSwitch, CONFIG_SWITCHES)(hub, browser),
    ]


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up switches."""
    async_setup_browser_platform(hass, entry, async_add_entities, _entities)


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


class ConfigSwitch(BrowserControlEntity, SwitchEntity):
    """An HA-owned setting; persisted in the Store and pushed to the browser."""

    platform_domain = "switch"
    entity_description: BrowserConfigSwitchDescription

    @property
    def is_on(self) -> bool:
        """Return the stored value."""
        return self.entity_description.value_fn(self.browser.config)

    @property
    def extra_state_attributes(self) -> dict[str, bool | None] | None:
        """For the webcam switch, report whether the browser is capturing."""
        if not self.entity_description.reports_capturing:
            return None
        capturing = self.browser_state.get("webcam_on")
        return {"capturing": capturing if isinstance(capturing, bool) else None}

    async def async_turn_on(self, **_kwargs: object) -> None:
        """Enable the setting."""
        self._set(value=True)

    async def async_turn_off(self, **_kwargs: object) -> None:
        """Disable the setting."""
        self._set(value=False)

    def _set(self, *, value: bool) -> None:
        self.hub.async_set_config(
            self.browser,
            self.entity_description.update_fn(self.browser.config, value),
        )
