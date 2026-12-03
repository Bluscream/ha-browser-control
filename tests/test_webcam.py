"""Webcam camera, frame command and webcam config entities (§8.3)."""

from __future__ import annotations

import base64
from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from homeassistant.components.camera import async_get_image
from homeassistant.const import STATE_OFF, STATE_ON
from homeassistant.exceptions import HomeAssistantError
from pytest_homeassistant_custom_component.components.diagnostics import (
    get_diagnostics_for_config_entry,
)

from custom_components.browser_control.browser import (
    ImageTooLargeError,
    decode_image,
)
from custom_components.browser_control.const import MAX_FRAME_BYTES
from custom_components.browser_control.hub import DATA_HUB, STORAGE_KEY

from .conftest import FakeBrowser

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import HomeAssistant, State
    from pytest_homeassistant_custom_component.common import MockConfigEntry
    from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

    from .conftest import BrowserFactory

CAMERA = "camera.browser_test_webcam"
SWITCH = "switch.browser_test_webcam"
INTERVAL = "number.browser_test_webcam_interval"
JPEG = b"\xff\xd8JPEGDATA"


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def _state(hass: HomeAssistant, entity_id: str) -> State:
    state = hass.states.get(entity_id)
    assert state is not None, entity_id
    return state


async def _service(
    hass: HomeAssistant, domain: str, service: str, entity_id: str, **data: object
) -> None:
    await hass.services.async_call(
        domain, service, {"entity_id": entity_id, **data}, blocking=True
    )


async def _webcam_browser(
    connect_browser: BrowserFactory, browser_id: str = "browser_test"
) -> FakeBrowser:
    """Connect with the webcam capability and consume the config push."""
    browser = await connect_browser(browser_id, caps=["webcam"])
    push = await browser.next_push()
    assert push["command"] == "webcam_config"
    assert push["data"] == {"interval": 5, "enabled": False}
    return browser


async def _enabled_webcam(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> FakeBrowser:
    """Connect, then turn the Webcam switch on and consume that push."""
    browser = await _webcam_browser(connect_browser)
    await _service(hass, "switch", "turn_on", SWITCH)
    push = await browser.next_push()
    assert push["data"] == {"interval": 5, "enabled": True}
    return browser


async def _frame(browser: FakeBrowser, **fields: object) -> dict[str, Any]:
    payload: dict[str, object] = {
        "browser_id": browser.browser_id,
        "kind": "webcam",
        "mime": "image/jpeg",
        "image": _b64(JPEG),
        **fields,
    }
    return await browser.call("frame", **payload)


@pytest.mark.usefixtures("entry")
async def test_webcam_entities_and_config_push(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Switch and interval push webcam_config; reconnect pushes it again."""
    browser = await _webcam_browser(connect_browser)
    assert _state(hass, SWITCH).state == STATE_OFF
    assert _state(hass, INTERVAL).state == "5"
    assert _state(hass, CAMERA).state == "idle"
    assert hass.states.get("camera.browser_test_screenshot") is None
    with pytest.raises(HomeAssistantError):
        await async_get_image(hass, CAMERA)

    await _service(hass, "switch", "turn_on", SWITCH)
    push = await browser.next_push()
    assert (push["command"], push["data"]) == (
        "webcam_config",
        {"interval": 5, "enabled": True},
    )
    await _service(hass, "number", "set_value", INTERVAL, value=12)
    push = await browser.next_push()
    assert push["data"] == {"interval": 12, "enabled": True}
    assert _state(hass, SWITCH).state == STATE_ON
    assert _state(hass, INTERVAL).state == "12"

    await browser.update(webcam_on=True)
    await hass.async_block_till_done()
    assert _state(hass, SWITCH).attributes["capturing"] is True

    again = await connect_browser(caps=["webcam"])
    push = await again.next_push()
    assert push["data"] == {"interval": 12, "enabled": True}


@pytest.mark.usefixtures("entry")
async def test_frame_feeds_camera(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """A valid frame becomes the camera image (fresh: no snapshot request)."""
    browser = await _enabled_webcam(hass, connect_browser)
    reply = await _frame(browser)
    assert reply["success"], reply
    image = await async_get_image(hass, CAMERA)
    assert image.content == JPEG
    assert image.content_type == "image/jpeg"


@pytest.mark.usefixtures("entry")
@pytest.mark.parametrize(
    "fields",
    [
        {"image": "not base64!"},
        {"image": ""},
        {"kind": "screen"},
        {"mime": "text/html"},
        {"image": _b64(b"x" * (MAX_FRAME_BYTES + 1))},
    ],
    ids=["bad_base64", "empty", "bad_kind", "bad_mime", "too_large"],
)
async def test_frame_rejected(
    hass: HomeAssistant, connect_browser: BrowserFactory, fields: dict[str, object]
) -> None:
    """Invalid or oversized frames are refused with invalid_format."""
    browser = await _webcam_browser(connect_browser)
    reply = await _frame(browser, **fields)
    assert not reply["success"]
    assert reply["error"]["code"] == "invalid_format"
    assert hass.data[DATA_HUB].browsers["browser_test"].webcam_frame is None


@pytest.mark.usefixtures("entry")
async def test_frame_at_size_cap_accepted(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """A frame of exactly the cap is accepted."""
    browser = await _webcam_browser(connect_browser)
    reply = await _frame(browser, image=_b64(b"x" * MAX_FRAME_BYTES))
    assert reply["success"], reply
    frame = hass.data[DATA_HUB].browsers["browser_test"].webcam_frame
    assert frame is not None
    assert len(frame.image) == MAX_FRAME_BYTES


def test_decode_image_cap() -> None:
    """decode_image enforces the cap before and after decoding."""
    data, mime = decode_image(f"data:image/png;base64,{_b64(JPEG)}", "image/jpeg")
    assert (data, mime) == (JPEG, "image/png")
    with pytest.raises(ImageTooLargeError):
        decode_image(_b64(b"x" * 10), "image/jpeg", max_bytes=9)
    with pytest.raises(ImageTooLargeError):
        decode_image("A" * 100, "image/jpeg", max_bytes=9)


@pytest.mark.usefixtures("entry")
async def test_frame_only_from_owning_socket(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Another socket may not send frames for a browser it does not own."""
    await _webcam_browser(connect_browser)
    other = await connect_browser("browser_other", caps=[])
    intruder = FakeBrowser(other.client, "browser_test")
    reply = await _frame(intruder)
    assert not reply["success"]
    assert reply["error"]["code"] == "unauthorized"
    unknown = FakeBrowser(other.client, "browser_nope")
    reply = await _frame(unknown)
    assert reply["error"]["code"] == "not_found"
    assert hass.data[DATA_HUB].browsers["browser_test"].webcam_frame is None


@pytest.mark.usefixtures("entry")
async def test_stale_frame_requests_snapshot(
    hass: HomeAssistant,
    connect_browser: BrowserFactory,
    freezer: FrozenDateTimeFactory,
) -> None:
    """A frame older than 2x the interval triggers webcam_snapshot first."""
    browser = await _enabled_webcam(hass, connect_browser)
    assert (await _frame(browser))["success"]
    freezer.tick(timedelta(seconds=9))
    assert (await async_get_image(hass, CAMERA)).content == JPEG

    freezer.tick(timedelta(seconds=2))
    task = hass.async_create_task(async_get_image(hass, CAMERA))
    push = await browser.next_push()
    assert push["command"] == "webcam_snapshot"
    assert push["want_result"] is True
    fresh = b"\xff\xd8FRESH"
    reply = await browser.result(
        push["command_id"], result={"image": _b64(fresh), "mime": "image/jpeg"}
    )
    assert reply["success"], reply
    assert (await task).content == fresh


@pytest.mark.usefixtures("entry")
async def test_snapshot_failure_serves_old_frame(
    hass: HomeAssistant,
    connect_browser: BrowserFactory,
    freezer: FrozenDateTimeFactory,
) -> None:
    """If the snapshot fails the stale frame is still served."""
    browser = await _enabled_webcam(hass, connect_browser)
    assert (await _frame(browser))["success"]
    freezer.tick(timedelta(seconds=30))
    task = hass.async_create_task(async_get_image(hass, CAMERA))
    push = await browser.next_push()
    await browser.result(push["command_id"], success=False, error="no_camera")
    assert (await task).content == JPEG


@pytest.mark.usefixtures("entry")
async def test_no_frame_and_snapshot_fails(
    hass: HomeAssistant, connect_browser: BrowserFactory
) -> None:
    """Without any frame a failed snapshot leaves the camera without image."""
    browser = await _enabled_webcam(hass, connect_browser)
    task = hass.async_create_task(async_get_image(hass, CAMERA))
    push = await browser.next_push()
    await browser.result(push["command_id"], result={"image": "@@"})
    with pytest.raises(HomeAssistantError):
        await task


async def test_webcam_config_persisted_and_diagnostics(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_storage: dict[str, Any],
    entry: MockConfigEntry,
    connect_browser: BrowserFactory,
) -> None:
    """Webcam settings are stored; diagnostics never contain image bytes."""
    browser = await _webcam_browser(connect_browser)
    await _service(hass, "number", "set_value", INTERVAL, value=30)
    await browser.next_push()
    await _service(hass, "switch", "turn_on", SWITCH)
    await browser.next_push()
    assert (await _frame(browser))["success"]
    await hass.data[DATA_HUB].async_save()
    stored = hass_storage[STORAGE_KEY]["data"]["browsers"]["browser_test"]
    assert stored["config"]["webcam_interval"] == 30
    assert stored["config"]["webcam_enabled"] is True
    assert "webcam_frame" not in stored

    result = await get_diagnostics_for_config_entry(hass, hass_client, entry)
    diag = result["browsers"]["browser_test"]
    assert diag["webcam_frame"]["size"] == len(JPEG)
    assert diag["webcam_frame"]["mime"] == "image/jpeg"
    assert _b64(JPEG) not in str(result)
    assert "image" not in diag["webcam_frame"]
