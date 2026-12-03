"""Service action tests (§6)."""

from __future__ import annotations

import asyncio
import base64
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest
from homeassistant.core import Context, HomeAssistant, ServiceCall
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import issue_registry as ir
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_mock_service,
)

from custom_components.browser_control.const import DOMAIN
from custom_components.browser_control.hub import DATA_HUB

from .conftest import BrowserFactory, FakeBrowser, get_device

if TYPE_CHECKING:
    from homeassistant.auth.models import User


async def _call(
    hass: HomeAssistant, service: str, data: dict[str, object] | None = None
) -> None:
    await hass.services.async_call(DOMAIN, service, data or {}, blocking=True)


async def _assert_no_push(browser: FakeBrowser) -> None:
    with pytest.raises(TimeoutError):
        async with asyncio.timeout(0.05):
            await browser.client.receive_json()


@pytest.mark.usefixtures("entry")
async def test_routing_by_browser_id(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """browser_id targets one browser; target fields are stripped."""
    one = await connect_browser("browser_one")
    two = await connect_browser("browser_two")
    await _call(hass, "navigate", {"browser_id": "browser_one", "path": "/x"})
    push = await one.next_push()
    assert push["type"] == "command"
    assert push["command"] == "navigate"
    assert push["data"] == {"path": "/x"}
    assert push["want_result"] is False
    assert isinstance(push["command_id"], str)
    await _assert_no_push(two)


@pytest.mark.usefixtures("entry")
async def test_routing_by_device_id(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Device ids (browser_id field or device_id) resolve to their browser."""
    one = await connect_browser("browser_one")
    two = await connect_browser("browser_two")
    device = get_device(hass, "browser_two")
    assert device is not None
    await _call(hass, "console", {"browser_id": [device.id], "message": "hi"})
    assert (await two.next_push())["data"] == {"message": "hi"}
    await _call(hass, "console", {"device_id": device.id, "message": "yo"})
    assert (await two.next_push())["data"] == {"message": "yo"}
    await _assert_no_push(one)


@pytest.mark.usefixtures("entry")
async def test_routing_by_user_id(
    hass: HomeAssistant,
    connect_browser: BrowserFactory,
    hass_admin_user: User,
    hass_read_only_access_token: str,
) -> None:
    """user_id (person entity or user id) targets that user's browsers."""
    admin = await connect_browser("browser_admin")
    reader = await connect_browser(
        "browser_reader", access_token=hass_read_only_access_token
    )
    hass.states.async_set("person.admin", "home", {"user_id": hass_admin_user.id})
    await _call(hass, "console", {"user_id": "person.admin", "message": "p"})
    assert (await admin.next_push())["data"] == {"message": "p"}
    await _call(hass, "console", {"user_id": [hass_admin_user.id], "message": "u"})
    assert (await admin.next_push())["data"] == {"message": "u"}
    await _assert_no_push(reader)


@pytest.mark.usefixtures("entry")
async def test_routing_to_all(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Without targets every connected browser gets the command."""
    one = await connect_browser("browser_one")
    two = await connect_browser("browser_two")
    await _call(hass, "refresh")
    assert (await one.next_push())["command"] == "refresh"
    assert (await two.next_push())["command"] == "refresh"


@pytest.mark.usefixtures("entry")
async def test_unknown_browser(hass: HomeAssistant) -> None:
    """Unknown explicit targets are a validation error."""
    with pytest.raises(ServiceValidationError) as err:
        await _call(hass, "refresh", {"browser_id": "browser_ghost"})
    assert err.value.translation_key == "unknown_browser"


@pytest.mark.usefixtures("entry")
async def test_missing_capability(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Directly targeted browsers without the capability are refused."""
    browser = await connect_browser(caps=[])
    with pytest.raises(ServiceValidationError) as err:
        await _call(hass, "open_tab", {"browser_id": "browser_test", "url": "x"})
    assert err.value.translation_key == "unsupported"
    await _call(hass, "open_tab", {"url": "x"})
    await _assert_no_push(browser)


@pytest.mark.usefixtures("entry")
async def test_list_tabs_response(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """want_result round trip returns the extension's result as response."""
    browser = await connect_browser()
    task = hass.async_create_task(
        hass.services.async_call(
            DOMAIN,
            "list_tabs",
            {"browser_id": "browser_test"},
            blocking=True,
            return_response=True,
        )
    )
    push = await browser.next_push()
    assert push["command"] == "list_tabs"
    assert push["want_result"] is True
    tabs = {"tabs": [{"id": 1, "title": "A"}]}
    assert (await browser.result(push["command_id"], result=tabs))["success"]
    assert await task == tabs


@pytest.mark.usefixtures("entry")
async def test_response_needs_single_target(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Responses are refused when several browsers are targeted."""
    await connect_browser("browser_one")
    await connect_browser("browser_two")
    with pytest.raises(ServiceValidationError) as err:
        await hass.services.async_call(
            DOMAIN, "list_tabs", {}, blocking=True, return_response=True
        )
    assert err.value.translation_key == "single_target_required"


@pytest.mark.usefixtures("entry")
async def test_result_failure_and_timeout(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Failures and timeouts raise HomeAssistantError."""
    browser = await connect_browser()
    task = hass.async_create_task(_call(hass, "list_tabs"))
    push = await browser.next_push()
    await browser.result(push["command_id"], success=False, error="boom")
    with pytest.raises(HomeAssistantError) as err:
        await task
    assert err.value.translation_key == "command_failed"

    with (
        patch("custom_components.browser_control.browser.RESULT_TIMEOUT", 0.01),
        pytest.raises(HomeAssistantError) as err,
    ):
        await _call(hass, "list_tabs")
    assert err.value.translation_key == "command_timeout"


@pytest.mark.usefixtures("entry")
async def test_screenshot_updates_camera(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """The screenshot result feeds the camera entity."""
    browser = await connect_browser()
    task = hass.async_create_task(_call(hass, "screenshot", {"format": "png"}))
    push = await browser.next_push()
    assert push["data"] == {"format": "png"}
    image = base64.b64encode(b"PNGDATA").decode()
    await browser.result(
        push["command_id"], result={"image": image, "mime": "image/png"}
    )
    await task
    assert hass.data[DATA_HUB].browsers["browser_test"].screenshot == (
        b"PNGDATA",
        "image/png",
    )


@pytest.mark.usefixtures("entry")
async def test_sequence_and_delay(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Sequence runs steps HA-side; browser steps inherit the targets."""
    one = await connect_browser("browser_one")
    two = await connect_browser("browser_two")
    calls = async_mock_service(hass, "test", "record")
    loop = asyncio.get_running_loop()
    start = loop.time()
    await _call(
        hass,
        "sequence",
        {
            "browser_id": ["browser_one"],
            "sequence": [
                {"service": "browser_control.console", "data": {"message": "a"}},
                {"action": "browser_control.delay", "data": {"time": 50}},
                {"action": "test.record", "data": {"x": 1}},
            ],
        },
    )
    assert loop.time() - start >= 0.05
    assert (await one.next_push())["data"] == {"message": "a"}
    await _assert_no_push(two)
    assert len(calls) == 1
    assert calls[0].data == {"x": 1}


@pytest.mark.usefixtures("entry")
async def test_popup_actions_run_on_events(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Button actions run when popup_button arrives; tags are injected."""
    browser = await connect_browser()
    other = await connect_browser("browser_other")
    calls: list[ServiceCall] = async_mock_service(hass, "test", "record")
    await _call(
        hass,
        "popup",
        {
            "browser_id": "browser_test",
            "content": "Hello",
            "right_button": "OK",
            "right_button_action": {"action": "test.record", "data": {"b": "r"}},
            "dismiss_action": [
                {"action": "browser_control.console", "data": {"message": "bye"}}
            ],
        },
    )
    push = await browser.next_push()
    assert "right_button_action" not in push["data"]
    tag = push["data"]["tag"]
    assert (await browser.event("popup_button", tag=tag, button="right"))["success"]
    await hass.async_block_till_done()
    assert len(calls) == 1
    assert calls[0].data == {"b": "r"}
    # Consumed: a second event does nothing.
    await browser.event("popup_button", tag=tag, button="right")
    await hass.async_block_till_done()
    assert len(calls) == 1

    await _call(
        hass,
        "popup",
        {
            "browser_id": "browser_test",
            "content": "Again",
            "tag": "mine",
            "dismiss_action": {
                "action": "browser_control.console",
                "data": {"message": "bye"},
            },
        },
    )
    assert (await browser.next_push())["data"]["tag"] == "mine"
    await browser.event("popup_dismissed", tag="mine")
    await hass.async_block_till_done()
    # The dismiss action targets the originating browser only.
    assert (await browser.next_push())["data"] == {"message": "bye"}
    await _assert_no_push(other)


@pytest.mark.usefixtures("entry")
async def test_notification_action(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """notification_action runs the stored action (by command_id or latest)."""
    browser = await connect_browser()
    calls = async_mock_service(hass, "test", "record")
    data: dict[str, object] = {
        "message": "m",
        "action_text": "Go",
        "action": {"action": "test.record"},
    }
    await _call(hass, "notification", data)
    push = await browser.next_push()
    await browser.event("notification_action", command_id=push["command_id"])
    await hass.async_block_till_done()
    assert len(calls) == 1
    await _call(hass, "notification", data)
    await browser.next_push()
    await browser.event("notification_action")
    await hass.async_block_till_done()
    assert len(calls) == 2


@pytest.mark.usefixtures("entry")
async def test_invalid_action(hass: HomeAssistant) -> None:
    """Malformed actions are rejected before anything is sent."""
    with pytest.raises(ServiceValidationError) as err:
        await _call(hass, "popup", {"content": "x", "right_button_action": {"no": 1}})
    assert err.value.translation_key == "invalid_action"


@pytest.mark.usefixtures("entry")
async def test_admin_only(
    hass: HomeAssistant,
    connect_browser: BrowserFactory,
    hass_read_only_user: User,
    hass_admin_user: User,
) -> None:
    """Admin (or no user) is required for javascript and deregister_browser."""
    browser = await connect_browser()
    for service, data in (
        ("javascript", {"code": "1"}),
        ("deregister_browser", {"browser_id": "browser_test"}),
    ):
        with pytest.raises(Unauthorized):
            await hass.services.async_call(
                DOMAIN,
                service,
                data,
                blocking=True,
                context=Context(user_id=hass_read_only_user.id),
            )
    await hass.services.async_call(
        DOMAIN,
        "javascript",
        {"code": "1"},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )
    assert (await browser.next_push())["command"] == "javascript"
    await _call(hass, "javascript", {"code": "2"})
    assert (await browser.next_push())["data"] == {"code": "2"}


@pytest.mark.usefixtures("entry")
async def test_deregister_browser(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Deregister removes the device; exclude removes all others."""
    await connect_browser("browser_one")
    await connect_browser("browser_two")
    await connect_browser("browser_three")
    with pytest.raises(ServiceValidationError):
        await _call(hass, "deregister_browser")
    await _call(hass, "deregister_browser", {"browser_id": "browser_one"})
    assert get_device(hass, "browser_one") is None
    await _call(hass, "deregister_browser", {"browser_id_exclude": ["browser_two"]})
    await hass.async_block_till_done()
    assert set(hass.data[DATA_HUB].browsers) == {"browser_two"}
    assert get_device(hass, "browser_three") is None


@pytest.mark.usefixtures("entry")
async def test_change_browser_id_service(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """The service tells the extension, moves the browser and refreshes."""
    browser = await connect_browser("browser_old")
    device = get_device(hass, "browser_old")
    assert device is not None
    with pytest.raises(ServiceValidationError):
        await _call(
            hass,
            "change_browser_id",
            {"current_browser_id": device.id, "new_browser_id": "Bad"},
        )
    await _call(
        hass,
        "change_browser_id",
        {"current_browser_id": device.id, "new_browser_id": "browser_new"},
    )
    push = await browser.next_push()
    assert push["command"] == "change_browser_id"
    assert push["data"] == {"browser_id": "browser_new"}
    assert (await browser.next_push())["command"] == "refresh"
    await hass.async_block_till_done()
    assert "browser_new" in hass.data[DATA_HUB].browsers
    assert hass.states.get("sensor.browser_new_path") is not None


async def test_compat_aliases(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """With the switch on, browser_mod.* routes to the same handlers."""
    entry = MockConfigEntry(
        domain=DOMAIN, options={"register_browser_mod_services": True}
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.services.has_service("browser_mod", "popup")
    assert hass.services.has_service("browser_mod", "deregister_browser")
    assert not hass.services.has_service("browser_mod", "open_tab")
    browser = await connect_browser()
    await hass.services.async_call(
        "browser_mod", "navigate", {"path": "/z"}, blocking=True
    )
    assert (await browser.next_push())["data"] == {"path": "/z"}
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert not hass.services.has_service("browser_mod", "popup")


async def test_compat_refused_when_browser_mod_loaded(hass: HomeAssistant) -> None:
    """A repair issue is raised and nothing is registered."""
    hass.config.components.add("browser_mod")
    entry = MockConfigEntry(
        domain=DOMAIN, options={"register_browser_mod_services": True}
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert not hass.services.has_service("browser_mod", "popup")
    issue = ir.async_get(hass).async_get_issue(DOMAIN, "browser_mod_conflict")
    assert issue is not None
