"""Screen light, screensaver config entities and the wake trigger (§8.1, §8.2)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
from homeassistant.components.device_automation import DeviceAutomationType
from homeassistant.const import STATE_OFF, STATE_ON
from homeassistant.exceptions import ServiceValidationError
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_get_device_automations,
    async_mock_service,
)

from custom_components.browser_control.const import DOMAIN
from custom_components.browser_control.hub import DATA_HUB, STORAGE_KEY

from .conftest import FakeBrowser, get_device

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State

    from .conftest import BrowserFactory

LIGHT = "light.browser_test_screen"
TIMEOUT = "number.browser_test_screensaver_timeout"
WAKE = "switch.browser_test_screensaver_wake_on_input"
SCREENSAVER = "binary_sensor.browser_test_screensaver_active"


async def _service(
    hass: HomeAssistant, domain: str, service: str, entity_id: str, **data: object
) -> None:
    await hass.services.async_call(
        domain, service, {"entity_id": entity_id, **data}, blocking=True
    )


async def _screen_browser(connect_browser: BrowserFactory) -> FakeBrowser:
    """Connect with the screen capability and consume the config push."""
    browser = await connect_browser(caps=["screen"])
    push = await browser.next_push()
    assert push["command"] == "screensaver_config"
    assert push["data"] == {"timeout": 0, "wake_on_input": True}
    assert push["want_result"] is False
    return browser


def _state(hass: HomeAssistant, entity_id: str) -> State:
    state = hass.states.get(entity_id)
    assert state is not None, entity_id
    return state


@pytest.mark.usefixtures("entry")
async def test_screen_light_state_and_commands(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """State comes from screen_on/screen_brightness; on/off send commands."""
    browser = await _screen_browser(connect_browser)
    await browser.update(screen_on=True, screen_brightness=128)
    await hass.async_block_till_done()
    state = _state(hass, LIGHT)
    assert state.state == STATE_ON
    assert state.attributes["brightness"] == 128
    assert state.attributes["supported_color_modes"] == ["brightness"]
    await browser.update(screen_on=False)
    await hass.async_block_till_done()
    assert _state(hass, LIGHT).state == STATE_OFF

    await _service(hass, "light", "turn_on", LIGHT, brightness=50)
    push = await browser.next_push()
    assert (push["command"], push["data"]) == ("screen_on", {"brightness": 50})
    await _service(hass, "light", "turn_on", LIGHT)
    push = await browser.next_push()
    assert (push["command"], push["data"]) == ("screen_on", {})
    await _service(hass, "light", "turn_off", LIGHT)
    push = await browser.next_push()
    assert (push["command"], push["data"]) == ("screen_off", {})


@pytest.mark.usefixtures("entry")
async def test_screensaver_binary_sensor(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """screensaver_active drives the Screensaver binary sensor."""
    browser = await _screen_browser(connect_browser)
    await browser.update(screensaver_active=True)
    await hass.async_block_till_done()
    assert _state(hass, SCREENSAVER).state == STATE_ON
    await browser.update(screensaver_active=False)
    await hass.async_block_till_done()
    assert _state(hass, SCREENSAVER).state == STATE_OFF


@pytest.mark.usefixtures("entry")
async def test_screensaver_config_pushed_on_change(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Changing a config entity pushes screensaver_config; invalid values fail."""
    browser = await _screen_browser(connect_browser)
    assert _state(hass, TIMEOUT).state == "0"
    assert _state(hass, WAKE).state == STATE_ON

    await _service(hass, "number", "set_value", TIMEOUT, value=60)
    push = await browser.next_push()
    assert push["command"] == "screensaver_config"
    assert push["data"] == {"timeout": 60, "wake_on_input": True}
    assert _state(hass, TIMEOUT).state == "60"

    await _service(hass, "switch", "turn_off", WAKE)
    push = await browser.next_push()
    assert push["data"] == {"timeout": 60, "wake_on_input": False}
    assert _state(hass, WAKE).state == STATE_OFF

    with pytest.raises(ServiceValidationError) as err:
        await _service(hass, "number", "set_value", TIMEOUT, value=5)
    assert err.value.translation_key == "invalid_screensaver_timeout"

    await _service(hass, "number", "set_value", TIMEOUT, value=0)
    push = await browser.next_push()
    assert push["data"] == {"timeout": 0, "wake_on_input": False}


@pytest.mark.usefixtures("entry")
async def test_screensaver_config_pushed_on_reconnect(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """A reconnect gets the current settings again."""
    browser = await _screen_browser(connect_browser)
    await _service(hass, "number", "set_value", TIMEOUT, value=300)
    await browser.next_push()
    again = await connect_browser(caps=["screen"])
    push = await again.next_push()
    assert push["command"] == "screensaver_config"
    assert push["data"] == {"timeout": 300, "wake_on_input": True}


@pytest.mark.usefixtures("entry")
async def test_no_config_push_without_screen(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Browsers without the screen capability get no screensaver push."""
    browser = await connect_browser(caps=[])
    assert (await browser.update(path="/x"))["success"]
    assert hass.states.get(LIGHT) is None


async def test_screensaver_config_persisted(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    connect_browser: BrowserFactory,
) -> None:
    """Settings are restored from the Store and pushed on connect."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "minor_version": 1,
        "key": STORAGE_KEY,
        "data": {
            "browsers": {
                "browser_test": {
                    "name": "Chrome on Linux",
                    "version": "1.0.0",
                    "capabilities": ["screen"],
                    "user_id": None,
                    "last_seen": None,
                    "config": {
                        "screensaver_timeout": 120,
                        "screensaver_wake_on_input": False,
                    },
                }
            }
        },
    }
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    browser = await connect_browser(caps=["screen"])
    push = await browser.next_push()
    assert push["data"] == {"timeout": 120, "wake_on_input": False}
    assert _state(hass, TIMEOUT).state == "120"
    assert _state(hass, WAKE).state == STATE_OFF

    await _service(hass, "number", "set_value", TIMEOUT, value=30)
    await browser.next_push()
    await hass.data[DATA_HUB].async_save()
    stored = hass_storage[STORAGE_KEY]["data"]["browsers"]["browser_test"]
    assert stored["config"]["screensaver_timeout"] == 30
    assert stored["config"]["screensaver_wake_on_input"] is False
    assert stored["config"]["webcam_interval"] == 5


@pytest.mark.usefixtures("entry")
async def test_screen_wake_request_trigger(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """screen_wake_request is a device trigger of browsers with a screen."""
    browser = await _screen_browser(connect_browser)
    await connect_browser("browser_plain", caps=[])
    device = get_device(hass, "browser_test")
    plain = get_device(hass, "browser_plain")
    assert device is not None
    assert plain is not None
    triggers = await async_get_device_automations(
        hass, DeviceAutomationType.TRIGGER, device.id
    )
    assert "screen_wake_request" in {t["type"] for t in triggers}
    plain_triggers = await async_get_device_automations(
        hass, DeviceAutomationType.TRIGGER, plain.id
    )
    assert "screen_wake_request" not in {t["type"] for t in plain_triggers}

    calls = async_mock_service(hass, "test", "record")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "trigger": {
                    "platform": "device",
                    "domain": DOMAIN,
                    "device_id": device.id,
                    "type": "screen_wake_request",
                },
                "action": {"action": "test.record"},
            }
        },
    )
    await browser.event("activity")
    await browser.event("screen_wake_request")
    await hass.async_block_till_done()
    assert len(calls) == 1
