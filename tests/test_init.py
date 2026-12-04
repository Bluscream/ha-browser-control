"""Setup, persistence, diagnostics, device triggers and repo hygiene."""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

import pytest
from homeassistant.components.device_automation import DeviceAutomationType
from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.helpers import device_registry as dr
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_get_device_automations,
    async_mock_service,
)
from pytest_homeassistant_custom_component.components.diagnostics import (
    get_diagnostics_for_config_entry,
)

from custom_components.browser_control import async_remove_config_entry_device
from custom_components.browser_control.const import DOMAIN
from custom_components.browser_control.hub import DATA_HUB, STORAGE_KEY

from .conftest import ALL_CAPS, BrowserFactory, get_device

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

ROOT = Path(__file__).parent.parent
MAX_LINES = 1000


def test_no_python_file_over_limit() -> None:
    """Every .py file stays at or below 1000 lines."""
    too_long = {
        str(path.relative_to(ROOT)): n
        for path in [*ROOT.glob("custom_components/**/*.py"), *ROOT.glob("tests/*.py")]
        if (n := len(path.read_text(encoding="utf-8").splitlines())) > MAX_LINES
    }
    assert too_long == {}


async def test_reload_keeps_connection(
    hass: HomeAssistant, entry: MockConfigEntry, connect_browser: BrowserFactory
) -> None:
    """Entities come back after a reload and stay available."""
    browser = await connect_browser()
    await browser.update(path="/kept")
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    state = hass.states.get("sensor.browser_test_path")
    assert state is not None
    assert state.state == "/kept"
    assert (await browser.update(path="/after"))["success"]


async def test_restored_from_store_unavailable(
    hass: HomeAssistant, hass_storage: dict[str, Any], connect_browser: BrowserFactory
) -> None:
    """Known browsers are restored from storage as unavailable entities."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "minor_version": 1,
        "key": STORAGE_KEY,
        "data": {
            "browsers": {
                "browser_test": {
                    "name": "Firefox on Linux",
                    "version": "1.0.0",
                    "capabilities": ["media"],
                    "user_id": None,
                    "last_seen": None,
                }
            }
        },
    }
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    for entity_id in ("sensor.browser_test_path", "media_player.browser_test_media"):
        state = hass.states.get(entity_id)
        assert state is not None, entity_id
        assert state.state == STATE_UNAVAILABLE
    await connect_browser()
    state = hass.states.get("media_player.browser_test_media")
    assert state is not None
    assert state.state != STATE_UNAVAILABLE


@pytest.mark.usefixtures("entry")
async def test_store_saved(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    connect_browser: BrowserFactory,
) -> None:
    """Connected browsers are written to storage."""
    await connect_browser()
    await hass.data[DATA_HUB].async_save()
    stored = hass_storage[STORAGE_KEY]["data"]["browsers"]["browser_test"]
    assert stored["capabilities"] == sorted(ALL_CAPS)
    assert stored["name"] == "Chrome on Linux"


async def test_diagnostics_caps_tabs(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    entry: MockConfigEntry,
    connect_browser: BrowserFactory,
) -> None:
    """Diagnostics include browsers with a capped tabs list."""
    browser = await connect_browser()
    await browser.update(tabs=[{"id": i} for i in range(40)])
    result = await get_diagnostics_for_config_entry(hass, hass_client, entry)
    diag = result["browsers"]["browser_test"]
    assert diag["connected"] is True
    assert len(diag["state"]["tabs"]) == 25
    assert diag["state"]["tabs_total"] == 40


@pytest.mark.usefixtures("entry")
async def test_device_triggers(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Device triggers list the event types and fire on browser events."""
    browser = await connect_browser()
    device = get_device(hass, "browser_test")
    assert device is not None
    triggers = await async_get_device_automations(
        hass, DeviceAutomationType.TRIGGER, device.id
    )
    assert {t["type"] for t in triggers if t["domain"] == DOMAIN} == {
        "popup_button",
        "popup_dismissed",
        "popup_timeout",
        "notification_action",
        "activity",
    }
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
                    "type": "popup_button",
                },
                "action": {"action": "test.record"},
            }
        },
    )
    await browser.event("popup_dismissed")
    await browser.event("popup_button", button="left")
    await hass.async_block_till_done()
    assert len(calls) == 1


async def test_remove_device(
    hass: HomeAssistant, entry: MockConfigEntry, connect_browser: BrowserFactory
) -> None:
    """Connected browsers cannot be removed from the UI; disconnected can."""
    browser = await connect_browser()
    hub = hass.data[DATA_HUB]
    device = get_device(hass, "browser_test")
    assert device is not None
    assert not await async_remove_config_entry_device(hass, entry, device)
    await browser.client.close()
    await hass.async_block_till_done()
    assert await async_remove_config_entry_device(hass, entry, device)
    assert "browser_test" not in hub.browsers
    dr.async_get(hass).async_remove_device(device.id)
    await hass.async_block_till_done()
    assert hass.states.get("sensor.browser_test_path") is None
    # Reconnecting after the removal recreates the device and its entities.
    await connect_browser()
    assert get_device(hass, "browser_test") is not None
    assert hass.states.get("sensor.browser_test_path") is not None
