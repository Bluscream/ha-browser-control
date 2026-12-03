"""WebSocket commands used by the browser extension (§3)."""

from __future__ import annotations

from typing import TYPE_CHECKING

import probatio as vol
from homeassistant.components.websocket_api import async_register_command
from homeassistant.components.websocket_api.const import (
    ERR_INVALID_FORMAT,
    ERR_NOT_FOUND,
    ERR_UNAUTHORIZED,
)
from homeassistant.components.websocket_api.decorators import (
    async_response,
    websocket_command,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.loader import async_get_integration

from .browser import ImageTooLargeError, decode_image
from .const import (
    BROWSER_ID_RE,
    DOMAIN,
    FRAME_KIND_WEBCAM,
    FRAME_MIMES,
    MAX_FRAME_BYTES,
    PROTOCOL_VERSION,
    JsonDict,
)
from .hub import DATA_HUB, BrowserControlHub

if TYPE_CHECKING:
    from homeassistant.components.websocket_api.connection import ActiveConnection

    from .browser import Browser

BROWSER_ID = vol.All(cv.string, vol.Match(BROWSER_ID_RE))


@callback
def async_register_websocket_commands(hass: HomeAssistant) -> None:
    """Register every browser_control/* command."""
    for handler in (
        ws_connect,
        ws_update,
        ws_result,
        ws_event,
        ws_frame,
        ws_change_browser_id,
        ws_info,
    ):
        async_register_command(hass, handler)


def _hub(
    hass: HomeAssistant, connection: ActiveConnection, msg: JsonDict
) -> BrowserControlHub | None:
    """Return the hub of a loaded entry or answer not_found."""
    hub = hass.data.get(DATA_HUB)
    if hub is None or hub.entry is None:
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Browser Control is not set up")
        return None
    return hub


def _owned_browser(
    hass: HomeAssistant, connection: ActiveConnection, msg: JsonDict, key: str
) -> Browser | None:
    """Return the browser if this socket holds its connect subscription."""
    if (hub := _hub(hass, connection, msg)) is None:
        return None
    browser = hub.browsers.get(msg[key])
    if browser is None or browser.connection is None:
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Browser is not connected")
        return None
    if browser.connection is not connection:
        connection.send_error(
            msg["id"],
            ERR_UNAUTHORIZED,
            "Browser is connected on another socket",
        )
        return None
    return browser


def _may_claim(connection: ActiveConnection, browser: Browser | None) -> bool:
    """Non-admins may only take over browsers registered by themselves."""
    if browser is None or browser.user_id is None or connection.user.is_admin:
        return True
    return browser.user_id == connection.user.id


@websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/connect",
        vol.Required("browser_id"): BROWSER_ID,
        vol.Required("name"): cv.string,
        vol.Required("version"): cv.string,
        vol.Required("capabilities"): vol.All(cv.ensure_list, [cv.string]),
    }
)
@callback
def ws_connect(
    hass: HomeAssistant, connection: ActiveConnection, msg: JsonDict
) -> None:
    """Subscribe a browser; pushes commands as subscription events."""
    if (hub := _hub(hass, connection, msg)) is None:
        return
    if not _may_claim(connection, hub.browsers.get(msg["browser_id"])):
        connection.send_error(
            msg["id"],
            ERR_UNAUTHORIZED,
            "Browser belongs to another user",
        )
        return
    msg_id: int = msg["id"]
    connection.send_result(msg_id)
    browser = hub.async_connect(connection, msg_id, msg)

    @callback
    def _closed() -> None:
        hub.async_disconnect(browser, connection)

    connection.subscriptions[msg_id] = _closed
    hub.async_push_config(browser)


@websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/update",
        vol.Required("browser_id"): BROWSER_ID,
        vol.Required("data"): dict,
    }
)
@callback
def ws_update(hass: HomeAssistant, connection: ActiveConnection, msg: JsonDict) -> None:
    """Merge a partial state update."""
    if (browser := _owned_browser(hass, connection, msg, "browser_id")) is None:
        return
    hass.data[DATA_HUB].async_update(browser, msg["data"])
    connection.send_result(msg["id"])


@websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/result",
        vol.Required("browser_id"): BROWSER_ID,
        vol.Required("command_id"): cv.string,
        vol.Required("success"): cv.boolean,
        vol.Optional("result", default=dict): dict,
        vol.Optional("error"): cv.string,
    }
)
@callback
def ws_result(hass: HomeAssistant, connection: ActiveConnection, msg: JsonDict) -> None:
    """Complete a command that was sent with want_result."""
    if (browser := _owned_browser(hass, connection, msg, "browser_id")) is None:
        return
    if not browser.resolve(
        msg["command_id"],
        success=msg["success"],
        result=msg["result"],
        error=msg.get("error"),
    ):
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Unknown or expired command_id")
        return
    connection.send_result(msg["id"])


@websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/event",
        vol.Required("browser_id"): BROWSER_ID,
        vol.Required("event"): cv.string,
        vol.Optional("data", default=dict): dict,
    }
)
@callback
def ws_event(hass: HomeAssistant, connection: ActiveConnection, msg: JsonDict) -> None:
    """Fire browser_control_event and run stored actions."""
    if (browser := _owned_browser(hass, connection, msg, "browser_id")) is None:
        return
    connection.send_result(msg["id"])
    hass.data[DATA_HUB].async_event(
        browser, msg["event"], msg["data"], connection.context(msg)
    )


@websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/frame",
        vol.Required("browser_id"): BROWSER_ID,
        vol.Required("kind"): vol.In([FRAME_KIND_WEBCAM]),
        vol.Required("mime"): vol.In(FRAME_MIMES),
        vol.Required("image"): cv.string,
    }
)
@callback
def ws_frame(hass: HomeAssistant, connection: ActiveConnection, msg: JsonDict) -> None:
    """Store the latest webcam frame of the browser this socket owns (§8.3)."""
    if (browser := _owned_browser(hass, connection, msg, "browser_id")) is None:
        return
    try:
        image, mime = decode_image(msg["image"], msg["mime"], max_bytes=MAX_FRAME_BYTES)
    except ImageTooLargeError:
        connection.send_error(
            msg["id"], ERR_INVALID_FORMAT, f"Frame exceeds {MAX_FRAME_BYTES} bytes"
        )
        return
    except ValueError:  # binascii.Error is a ValueError
        connection.send_error(msg["id"], ERR_INVALID_FORMAT, "Invalid base64 image")
        return
    hass.data[DATA_HUB].async_frame(browser, image, mime)
    connection.send_result(msg["id"])


@websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/change_browser_id",
        vol.Required("current_browser_id"): BROWSER_ID,
        vol.Required("new_browser_id"): BROWSER_ID,
    }
)
@async_response
async def ws_change_browser_id(
    hass: HomeAssistant, connection: ActiveConnection, msg: JsonDict
) -> None:
    """Move a browser to a new id."""
    if (hub := _hub(hass, connection, msg)) is None:
        return
    current: str = msg["current_browser_id"]
    new: str = msg["new_browser_id"]
    browser = hub.browsers.get(current)
    target = hub.browsers.get(new)
    if browser is None and target is not None and _may_claim(connection, target):
        # Already moved (e.g. by the change_browser_id service): idempotent.
        connection.send_result(msg["id"], {"browser_id": new})
        return
    if browser is None:
        connection.send_error(msg["id"], ERR_NOT_FOUND, "Unknown browser")
        return
    owns = browser.connection is connection or (
        browser.connection is None and _may_claim(connection, browser)
    )
    if not (owns or connection.user.is_admin):
        connection.send_error(
            msg["id"], ERR_UNAUTHORIZED, "Not allowed for this browser"
        )
        return
    if target is not None and current != new:
        connection.send_error(msg["id"], ERR_INVALID_FORMAT, "new_browser_id is in use")
        return
    if current != new:
        await hub.async_change_browser_id(current, new)
    connection.send_result(msg["id"], {"browser_id": new})


@websocket_command({vol.Required("type"): f"{DOMAIN}/info"})
@async_response
async def ws_info(
    hass: HomeAssistant, connection: ActiveConnection, msg: JsonDict
) -> None:
    """Return integration version, protocol and the browsers visible to the user."""
    if (hub := _hub(hass, connection, msg)) is None:
        return
    integration = await async_get_integration(hass, DOMAIN)
    connection.send_result(
        msg["id"],
        {
            "version": str(integration.version),
            "protocol": PROTOCOL_VERSION,
            "browsers": hub.async_visible_to(
                connection.user.id, is_admin=connection.user.is_admin
            ),
        },
    )
