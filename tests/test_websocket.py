"""WebSocket command tests (§3)."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.browser_control.const import DOMAIN, EVENT_BROWSER_CONTROL

from .conftest import BrowserFactory, FakeBrowser, get_device

if TYPE_CHECKING:
    from homeassistant.core import Event, HomeAssistant
    from pytest_homeassistant_custom_component.typing import WebSocketGenerator


async def test_connect_creates_device_and_entities(
    hass: HomeAssistant, entry: MockConfigEntry, connect_browser: BrowserFactory
) -> None:
    """Connect registers the device and the Browser Mod sensors."""
    await connect_browser("browser_ab12cd34")
    device = get_device(hass, "browser_ab12cd34")
    assert device is not None
    assert device.name == "Chrome on Linux"
    assert device.sw_version == "1.0.0"
    assert device.config_entry_id == entry.entry_id
    state = hass.states.get("sensor.browser_ab12cd34_browser_id")
    assert state is not None
    assert state.state == "browser_ab12cd34"
    ent = er.async_get(hass).async_get("sensor.browser_ab12cd34_path")
    assert ent is not None
    assert ent.unique_id == "browser_ab12cd34_path"


@pytest.mark.usefixtures("entry")
async def test_update_merges_state(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Updates merge shallowly and drive the sensors."""
    browser = await connect_browser()
    assert (await browser.update(path="/lovelace/0", width=1024))["success"]
    assert (await browser.update(height=768))["success"]
    await hass.async_block_till_done()
    path = hass.states.get("sensor.browser_test_path")
    assert path is not None
    assert path.state == "/lovelace/0"
    assert path.attributes["pathSegments"] == ["", "lovelace", "0"]
    width = hass.states.get("sensor.browser_test_width")
    assert width is not None
    assert width.state == "1024"
    height = hass.states.get("sensor.browser_test_height")
    assert height is not None
    assert height.state == "768"


@pytest.mark.usefixtures("entry")
async def test_disconnect_marks_unavailable(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Unsubscribing closes the browser; entities become unavailable."""
    browser = await connect_browser()
    reply = await browser.raw("unsubscribe_events", subscription=browser.sub_id)
    assert reply["success"]
    await hass.async_block_till_done()
    state = hass.states.get("sensor.browser_test_path")
    assert state is not None
    assert state.state == STATE_UNAVAILABLE


@pytest.mark.usefixtures("entry")
async def test_socket_loss_marks_unavailable(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Closing the socket marks the browser unavailable."""
    browser = await connect_browser()
    await browser.client.close()
    await hass.async_block_till_done()
    state = hass.states.get("sensor.browser_test_path")
    assert state is not None
    assert state.state == STATE_UNAVAILABLE


@pytest.mark.usefixtures("entry")
async def test_second_connect_replaces_first(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """The older subscription gets `replaced`; the new one owns the browser."""
    first = await connect_browser()
    second = await connect_browser()
    assert await first.next_push() == {"type": "replaced"}
    assert (await first.update(path="/x"))["error"]["code"] == "unauthorized"
    assert (await second.update(path="/y"))["success"]
    state = hass.states.get("sensor.browser_test_path")
    assert state is not None
    assert state.state == "/y"


@pytest.mark.usefixtures("hass")
@pytest.mark.usefixtures("entry")
async def test_result_and_unknown_command(connect_browser: BrowserFactory) -> None:
    """An unknown command id answers not_found."""
    browser = await connect_browser()
    reply = await browser.result("01UNKNOWN")
    assert reply["error"]["code"] == "not_found"


@pytest.mark.usefixtures("entry")
async def test_event_fires_bus_event(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Events become browser_control_event with browser_id and data."""
    events: list[Event] = []
    hass.bus.async_listen(EVENT_BROWSER_CONTROL, events.append)
    browser = await connect_browser()
    assert (await browser.event("custom", foo="bar"))["success"]
    await hass.async_block_till_done()
    assert len(events) == 1
    assert events[0].data == {
        "browser_id": "browser_test",
        "event": "custom",
        "foo": "bar",
    }


@pytest.mark.usefixtures("entry")
async def test_update_requires_connection(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Updates for unconnected browsers are not_found; bad ids invalid_format."""
    browser = FakeBrowser(await hass_ws_client(hass), "browser_nope")
    assert (await browser.update(path="/"))["error"]["code"] == "not_found"
    bad = await browser.call("update", browser_id="Bad-ID", data={})
    assert bad["error"]["code"] == "invalid_format"


async def test_not_set_up(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Without a loaded entry, connect answers not_found."""
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    assert await hass.config_entries.async_unload(entry.entry_id)
    browser = FakeBrowser(await hass_ws_client(hass), "browser_test")
    assert (await browser.connect())["error"]["code"] == "not_found"


@pytest.mark.usefixtures("hass")
@pytest.mark.usefixtures("entry")
async def test_info(connect_browser: BrowserFactory) -> None:
    """Info returns version, protocol and visible browsers."""
    browser = await connect_browser()
    reply = await browser.call("info")
    assert reply["result"] == {
        "version": "0.1.0",
        "protocol": 1,
        "browsers": ["browser_test"],
    }


@pytest.mark.usefixtures("entry")
async def test_non_admin_cannot_claim_foreign_browser(
    hass: HomeAssistant,
    connect_browser: BrowserFactory,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """A browser registered by one user cannot be taken over by a non-admin."""
    await connect_browser()
    other = FakeBrowser(
        await hass_ws_client(hass, hass_read_only_access_token), "browser_test"
    )
    assert (await other.connect())["error"]["code"] == "unauthorized"
    info = await other.call("info")
    assert info["result"]["browsers"] == []


@pytest.mark.usefixtures("entry")
async def test_change_browser_id(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Device, entities and the subscription move to the new id."""
    browser = await connect_browser("browser_old")
    await browser.update(path="/a")
    ent_reg = er.async_get(hass)
    ent_reg.async_update_entity("sensor.browser_old_url", new_entity_id="sensor.mine")
    reply = await browser.call(
        "change_browser_id",
        current_browser_id="browser_old",
        new_browser_id="browser_new",
    )
    assert reply["success"], reply
    await hass.async_block_till_done()
    assert hass.states.get("sensor.browser_old_path") is None
    assert ent_reg.async_get("sensor.browser_new_path") is not None
    renamed = ent_reg.async_get("sensor.mine")
    assert renamed is not None
    assert renamed.unique_id == "browser_new_url"
    dev = get_device(hass, "browser_new")
    assert dev is not None
    browser.browser_id = "browser_new"
    assert (await browser.update(path="/b"))["success"]
    await hass.async_block_till_done()
    state = hass.states.get("sensor.browser_new_path")
    assert state is not None
    assert state.state == "/b"
    browser_id_state = hass.states.get("sensor.browser_new_browser_id")
    assert browser_id_state is not None
    assert browser_id_state.state == "browser_new"
    again = await browser.call(
        "change_browser_id",
        current_browser_id="browser_old",
        new_browser_id="browser_new",
    )
    assert again["success"]
