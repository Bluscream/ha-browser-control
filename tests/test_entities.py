"""Entity platform tests (§5, §7)."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

import pytest
from homeassistant.const import STATE_OFF, STATE_ON
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import (
    async_fire_time_changed,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import HomeAssistant

    from .conftest import BrowserFactory

BASE_ENTITIES = {
    "sensor.browser_test_browser_id",
    "sensor.browser_test_path",
    "sensor.browser_test_visibility",
    "sensor.browser_test_user_agent",
    "sensor.browser_test_current_user",
    "sensor.browser_test_width",
    "sensor.browser_test_height",
    "sensor.browser_test_url",
    "sensor.browser_test_title",
    "binary_sensor.browser_test_fully_kiosk",
    "binary_sensor.browser_test_dark_mode",
    "binary_sensor.browser_test_activity",
    "button.browser_test_refresh",
    "button.browser_test_back",
    "button.browser_test_forward",
    "text.browser_test_navigate",
}
CAPABILITY_ENTITIES = {
    "tabs": {
        "sensor.browser_test_tabs",
        "select.browser_test_active_tab",
        "binary_sensor.browser_test_audible",
        "switch.browser_test_muted",
        "number.browser_test_zoom",
        "button.browser_test_new_tab",
        "button.browser_test_close_tab",
        "button.browser_test_next_tab",
        "button.browser_test_previous_tab",
    },
    "windows": {"sensor.browser_test_windows", "select.browser_test_window_state"},
    "screenshot": {
        "camera.browser_test_screenshot",
        "button.browser_test_take_screenshot",
    },
    "battery": {
        "sensor.browser_test_battery_level",
        "binary_sensor.browser_test_charging",
    },
    "idle": {"sensor.browser_test_idle_state"},
    "media": {"media_player.browser_test_media"},
    "screen": {
        "light.browser_test_screen",
        "binary_sensor.browser_test_screensaver_active",
        "number.browser_test_screensaver_timeout",
        "switch.browser_test_screensaver_wake_on_input",
    },
    "webcam": {
        "camera.browser_test_webcam",
        "switch.browser_test_webcam",
        "number.browser_test_webcam_interval",
    },
}


def _state(hass: HomeAssistant, entity_id: str) -> str:
    current = hass.states.get(entity_id)
    assert current is not None, entity_id
    return current.state


def _entity_ids(hass: HomeAssistant) -> set[str]:
    return {
        e.entity_id
        for e in er.async_get(hass).entities.values()
        if e.platform == "browser_control"
    }


@pytest.mark.usefixtures("entry")
async def test_no_capabilities_creates_base_entities(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Only capability-free entities exist without capabilities."""
    await connect_browser(caps=[])
    assert _entity_ids(hass) == BASE_ENTITIES


@pytest.mark.usefixtures("entry")
@pytest.mark.parametrize("capability", sorted(CAPABILITY_ENTITIES))
async def test_each_capability_adds_its_entities(
    hass: HomeAssistant,
    connect_browser: BrowserFactory,
    capability: str,
) -> None:
    """Every capability adds exactly its entities; reconnecting adds more."""
    await connect_browser(caps=[capability])
    assert _entity_ids(hass) == BASE_ENTITIES | CAPABILITY_ENTITIES[capability]
    await connect_browser(caps=sorted(CAPABILITY_ENTITIES))
    assert _entity_ids(hass) == BASE_ENTITIES.union(*CAPABILITY_ENTITIES.values())


@pytest.mark.usefixtures("entry")
async def test_activity_cooldown(
    hass: HomeAssistant,
    connect_browser: BrowserFactory,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Activity stays on for the cooldown after the last input."""
    browser = await connect_browser()
    entity_id = "binary_sensor.browser_test_activity"
    await browser.update(activity=True, activityType="pointer")
    await hass.async_block_till_done()
    assert _state(hass, entity_id) == STATE_ON
    attrs = hass.states.get(entity_id)
    assert attrs is not None
    assert attrs.attributes["activityType"] == "pointer"
    freezer.tick(timedelta(seconds=10))
    await browser.event("activity")
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=10))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert _state(hass, entity_id) == STATE_ON
    freezer.tick(timedelta(seconds=6))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert _state(hass, entity_id) == STATE_OFF


@pytest.mark.usefixtures("entry")
async def test_state_entities(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Extras reflect their state keys."""
    browser = await connect_browser()
    tabs = [
        {
            "id": 7,
            "window_id": 1,
            "index": 0,
            "url": "https://a",
            "title": "A",
            "active": True,
        },
        {
            "id": 8,
            "window_id": 1,
            "index": 1,
            "url": "https://b",
            "title": "B",
            "active": False,
        },
        {
            "id": 9,
            "window_id": 2,
            "index": 0,
            "url": "https://c",
            "title": "C",
            "active": True,
        },
    ]
    await browser.update(
        url="https://a",
        tabs=tabs,
        windows=2,
        zoom=1.25,
        muted=True,
        audible=False,
        window_state="maximized",
        idle_state="idle",
        battery_level=55,
        charging=True,
        media={"state": "playing", "title": "Song", "volume": 0.5, "position": 3},
    )
    await hass.async_block_till_done()

    assert _state(hass, "sensor.browser_test_tabs") == "3"
    assert _state(hass, "sensor.browser_test_windows") == "2"
    assert _state(hass, "number.browser_test_zoom") == "125.0"
    assert _state(hass, "switch.browser_test_muted") == STATE_ON
    assert _state(hass, "binary_sensor.browser_test_audible") == STATE_OFF
    assert _state(hass, "select.browser_test_window_state") == "maximized"
    assert _state(hass, "select.browser_test_active_tab") == "0: A"
    select = hass.states.get("select.browser_test_active_tab")
    assert select is not None
    assert select.attributes["options"] == ["0: A", "1: B"]
    assert _state(hass, "sensor.browser_test_idle_state") == "idle"
    assert _state(hass, "sensor.browser_test_battery_level") == "55"
    assert _state(hass, "binary_sensor.browser_test_charging") == STATE_ON
    assert _state(hass, "text.browser_test_navigate") == "https://a"
    assert _state(hass, "media_player.browser_test_media") == "playing"


@pytest.mark.usefixtures("entry")
async def test_entity_commands(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Entity actions push the matching commands."""
    browser = await connect_browser()
    await browser.update(
        url="https://a",
        tabs=[
            {
                "id": 8,
                "window_id": 1,
                "index": 1,
                "title": "B",
                "active": True,
                "url": "https://a",
            }
        ],
    )
    await hass.async_block_till_done()
    cases: list[tuple[str, str, dict[str, object], str, dict[str, object]]] = [
        (
            "button",
            "press",
            {"entity_id": "button.browser_test_refresh"},
            "refresh",
            {},
        ),
        (
            "button",
            "press",
            {"entity_id": "button.browser_test_next_tab"},
            "switch_tab",
            {"direction": "next"},
        ),
        (
            "select",
            "select_option",
            {"entity_id": "select.browser_test_active_tab", "option": "1: B"},
            "switch_tab",
            {"tab_id": 8},
        ),
        (
            "select",
            "select_option",
            {"entity_id": "select.browser_test_window_state", "option": "minimized"},
            "window",
            {"state": "minimized"},
        ),
        (
            "switch",
            "turn_on",
            {"entity_id": "switch.browser_test_muted"},
            "mute_tab",
            {"muted": True},
        ),
        (
            "number",
            "set_value",
            {"entity_id": "number.browser_test_zoom", "value": 150},
            "zoom",
            {"factor": 1.5},
        ),
        (
            "text",
            "set_value",
            {"entity_id": "text.browser_test_navigate", "value": "/lovelace"},
            "navigate",
            {"path": "/lovelace"},
        ),
        (
            "media_player",
            "media_pause",
            {"entity_id": "media_player.browser_test_media"},
            "media",
            {"action": "pause"},
        ),
        (
            "media_player",
            "volume_mute",
            {"entity_id": "media_player.browser_test_media", "is_volume_muted": True},
            "media",
            {"action": "mute"},
        ),
    ]
    for domain, service, data, command, payload in cases:
        await hass.services.async_call(domain, service, data, blocking=True)
        push = await browser.next_push()
        assert (push["command"], push["data"]) == (command, payload), service
