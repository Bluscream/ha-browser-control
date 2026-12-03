"""Service actions (§6), including the optional browser_mod aliases."""

from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING, cast

import probatio as vol
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import device_registry as dr
from homeassistant.util.ulid import ulid_now

from .actions import NOTIFICATION_SLOT, ActionSet, async_validate_action
from .const import (
    ADMIN_SERVICES,
    BROWSER_ID_RE,
    BROWSER_MOD_COMMANDS,
    BROWSER_MOD_DOMAIN,
    BROWSER_MOD_SERVICES,
    COMMAND_CAPABILITY,
    DOMAIN,
    EXTRA_COMMANDS,
    POPUP_ACTION_FIELDS,
    RESPONSE_SERVICES,
    SERVICE_CHANGE_BROWSER_ID,
    SERVICE_DELAY,
    SERVICE_DEREGISTER_BROWSER,
    SERVICE_SEQUENCE,
    JsonDict,
)
from .hub import DATA_HUB, BrowserControlHub

if TYPE_CHECKING:
    from collections.abc import Callable, Coroutine

    from homeassistant.helpers.typing import VolDictType

    from .browser import Browser

_LOGGER = logging.getLogger(__name__)

TARGET_KEYS = ("browser_id", "device_id", "user_id", "area_id")
_TARGET_SCHEMA: VolDictType = {
    vol.Optional(key): vol.All(cv.ensure_list, [cv.string]) for key in TARGET_KEYS
}


def _schema(fields: VolDictType | None = None) -> vol.Schema:
    """Target fields plus command fields; unknown fields pass to the extension."""
    return vol.Schema({**_TARGET_SCHEMA, **(fields or {})}, extra=vol.ALLOW_EXTRA)


_TAB_ID = vol.Optional("tab_id")
COMMAND_SCHEMAS: dict[str, vol.Schema] = {
    "navigate": _schema({vol.Optional("path"): cv.string}),
    "popup": _schema(
        {
            vol.Required("content"): vol.Any(cv.string, dict, list),
            vol.Optional("tag"): cv.string,
        }
    ),
    "notification": _schema({vol.Required("message"): cv.string}),
    "javascript": _schema({vol.Required("code"): vol.Any(cv.string, dict, list)}),
    "open_tab": _schema({vol.Required("url"): cv.string}),
    "zoom": _schema({_TAB_ID: int, vol.Required("factor"): vol.Range(0.25, 5)}),
    "window": _schema(
        {
            vol.Required("state"): vol.In(
                ["normal", "minimized", "maximized", "fullscreen"]
            )
        }
    ),
    "media": _schema(
        {
            vol.Required("action"): vol.In(
                ["play", "pause", "toggle", "mute", "unmute", "volume", "seek"]
            )
        }
    ),
    "kiosk": _schema({vol.Required("enabled"): cv.boolean}),
    "screenshot": _schema({vol.Optional("format"): vol.In(["png", "jpeg"])}),
}
SEQUENCE_SCHEMA = _schema({vol.Required("sequence"): vol.All(cv.ensure_list, [dict])})
DELAY_SCHEMA = _schema({vol.Required("time"): vol.Coerce(float)})
CHANGE_ID_SCHEMA = vol.Schema(
    {
        vol.Required("current_browser_id"): cv.string,
        vol.Required("new_browser_id"): cv.string,
        vol.Optional("register"): cv.boolean,
        vol.Optional("refresh", default=True): cv.boolean,
    }
)
_ID_LIST = vol.All(cv.ensure_list, [cv.string])
DEREGISTER_SCHEMA = vol.Schema(
    {
        vol.Optional(key): _ID_LIST
        for key in (
            "browser_id",
            "device_id",
            "area_id",
            "browser_id_exclude",
            "device_id_exclude",
            "area_id_exclude",
        )
    }
)


def _err(*, key: str, **placeholders: str) -> ServiceValidationError:
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key=key,
        translation_placeholders=placeholders or None,
    )


def _loaded_hub(hass: HomeAssistant) -> BrowserControlHub:
    hub = hass.data.get(DATA_HUB)
    if hub is None or hub.entry is None:
        raise _err(key="not_loaded")
    return hub


async def _require_admin(hass: HomeAssistant, call: ServiceCall) -> None:
    """Allow admins and automations (no user in context)."""
    if (user_id := call.context.user_id) is None:
        return
    user = await hass.auth.async_get_user(user_id)
    if user is None or not user.is_admin:
        raise Unauthorized(context=call.context)


def _pop_list(data: JsonDict, key: str) -> list[str]:
    return cast("list[str]", data.pop(key, None) or [])


def _browsers_in_areas(hub: BrowserControlHub, areas: list[str]) -> set[str]:
    dev_reg = dr.async_get(hub.hass)
    found: set[str] = set()
    for area in areas:
        for device in dr.async_entries_for_area(dev_reg, area):
            if (browser := hub.browser_for_device(device.id)) is not None:
                found.add(browser.browser_id)
    return found


def _resolve_ids(hub: BrowserControlHub, raw_ids: list[str]) -> set[str]:
    """Map browser ids or device ids to browser ids; unknown ones are an error."""
    found: set[str] = set()
    for raw in raw_ids:
        browser = hub.browsers.get(raw) or hub.browser_for_device(raw)
        if browser is None:
            raise _err(key="unknown_browser", browser_id=raw)
        found.add(browser.browser_id)
    return found


def _users(hass: HomeAssistant, raw: list[str]) -> set[str]:
    """Map person entity ids (or plain user ids) to HA user ids."""
    users: set[str] = set()
    for item in raw:
        state = hass.states.get(item)
        user_id = state.attributes.get("user_id") if state else None
        users.add(user_id if isinstance(user_id, str) else item)
    return users


@callback
def resolve_targets(
    hub: BrowserControlHub, data: JsonDict, command: str
) -> list[Browser]:
    """Pop the target fields and return the connected browsers to address.

    Directly targeted browsers (browser_id/device_id) must support the command;
    implicit targets (all, user_id, area_id) without the capability are skipped.
    """
    direct = _resolve_ids(
        hub, _pop_list(data, "browser_id") + _pop_list(data, "device_id")
    )
    indirect = _browsers_in_areas(hub, _pop_list(data, "area_id"))
    if users_raw := _pop_list(data, "user_id"):
        users = _users(hub.hass, users_raw)
        indirect |= {b.browser_id for b in hub.browsers.values() if b.user_id in users}
    elif not direct and not indirect:
        indirect = set(hub.browsers)
    capability = COMMAND_CAPABILITY.get(command)
    targets: list[Browser] = []
    for browser_id in sorted(direct | indirect):
        browser = hub.browsers[browser_id]
        if not browser.has_capability(capability):
            if browser_id in direct:
                raise _err(key="unsupported", browser=browser.name, command=command)
            continue
        if not browser.connected:
            _LOGGER.debug("Skipping %s for disconnected %s", command, browser_id)
            continue
        targets.append(browser)
    return targets


async def _collect_actions(
    hass: HomeAssistant, command: str, data: JsonDict
) -> ActionSet:
    """Pop and validate the *_action fields of popup/notification."""
    fields = (
        POPUP_ACTION_FIELDS
        if command == "popup"
        else {"action": NOTIFICATION_SLOT}
        if command == "notification"
        else {}
    )
    actions: ActionSet = {}
    for field, slot in fields.items():
        if (raw := data.pop(field, None)) is not None:
            actions[slot] = await async_validate_action(hass, raw)
    return actions


async def async_handle_command(call: ServiceCall) -> ServiceResponse:
    """Forward a Browser Mod-compatible or extra command to the targets."""
    hass = call.hass
    hub = _loaded_hub(hass)
    command = call.service
    if command in ADMIN_SERVICES:
        await _require_admin(hass, call)
    data = dict(call.data)
    targets = resolve_targets(hub, data, command)
    actions = await _collect_actions(hass, command, data)
    if command in RESPONSE_SERVICES:
        return await _request(hub, command, data, targets, call)
    if command == "popup" and actions:
        data.setdefault("tag", ulid_now())
    for browser in targets:
        command_id = browser.send(command, data)
        if actions:
            key = data["tag"] if command == "popup" else command_id
            hub.actions.store(browser.browser_id, key, actions)
    return None


async def _request(
    hub: BrowserControlHub,
    command: str,
    data: JsonDict,
    targets: list[Browser],
    call: ServiceCall,
) -> ServiceResponse:
    if call.return_response and len(targets) != 1:
        raise _err(
            key="single_target_required", command=command, count=str(len(targets))
        )
    results = await asyncio.gather(*(b.request(command, data) for b in targets))
    if command == "screenshot":
        for browser, result in zip(targets, results, strict=True):
            browser.store_screenshot(result)
            hub.async_update(browser, {})
    return results[0] if call.return_response else None


async def async_handle_sequence(call: ServiceCall) -> None:
    """Run each step HA-side; browser steps inherit the call's targets."""
    _loaded_hub(call.hass)
    targets = {k: v for k, v in call.data.items() if k in TARGET_KEYS}
    for step in call.data["sequence"]:
        action = step.get("action") or step.get("service")
        if not isinstance(action, str) or "." not in action:
            raise _err(key="invalid_action", error=f"step without action: {step}")
        domain, service = action.split(".", 1)
        step_data = dict(step.get("data") or {})
        if domain in (DOMAIN, BROWSER_MOD_DOMAIN) and not any(
            k in step_data for k in TARGET_KEYS
        ):
            step_data.update(targets)
        await call.hass.services.async_call(
            domain, service, step_data, blocking=True, context=call.context
        )


async def async_handle_delay(call: ServiceCall) -> None:
    """Wait `time` milliseconds."""
    _loaded_hub(call.hass)
    await asyncio.sleep(float(call.data["time"]) / 1000)


async def async_handle_change_browser_id(call: ServiceCall) -> None:
    """Rename a browser HA-side and tell the extension its new id."""
    hub = _loaded_hub(call.hass)
    (current,) = _resolve_ids(hub, [call.data["current_browser_id"]])
    new: str = call.data["new_browser_id"]
    if not BROWSER_ID_RE.match(new):
        raise _err(key="invalid_browser_id", browser_id=new)
    if new == current:
        return
    if new in hub.browsers:
        raise _err(key="browser_id_in_use", browser_id=new)
    browser = hub.browsers[current]
    browser.send(SERVICE_CHANGE_BROWSER_ID, {"browser_id": new})
    await hub.async_change_browser_id(current, new)
    if call.data["refresh"]:
        browser.send("refresh", {})


async def async_handle_deregister(call: ServiceCall) -> None:
    """Forget browsers (Browser Mod semantics for include/exclude)."""
    hub = _loaded_hub(call.hass)
    await _require_admin(call.hass, call)
    data = dict(call.data)
    include = _resolve_ids(
        hub, _pop_list(data, "browser_id") + _pop_list(data, "device_id")
    ) | _browsers_in_areas(hub, _pop_list(data, "area_id"))
    exclude = _resolve_ids(
        hub,
        _pop_list(data, "browser_id_exclude") + _pop_list(data, "device_id_exclude"),
    ) | _browsers_in_areas(hub, _pop_list(data, "area_id_exclude"))
    has_exclude = bool(
        call.data.get("browser_id_exclude")
        or call.data.get("device_id_exclude")
        or call.data.get("area_id_exclude")
    )
    if not include and not has_exclude:
        raise _err(key="nothing_to_deregister")
    if has_exclude:
        include |= set(hub.browsers) - exclude
    for browser_id in sorted(include):
        hub.async_remove_browser(browser_id)
    await hub.async_save()


type Handler = Callable[[ServiceCall], Coroutine[None, None, ServiceResponse]]


def _service_table() -> dict[str, tuple[Handler, vol.Schema, SupportsResponse]]:
    table: dict[str, tuple[Handler, vol.Schema, SupportsResponse]] = {}
    for command in (*BROWSER_MOD_COMMANDS, *EXTRA_COMMANDS):
        table[command] = (
            async_handle_command,
            COMMAND_SCHEMAS.get(command, _schema()),
            SupportsResponse.OPTIONAL
            if command in RESPONSE_SERVICES
            else SupportsResponse.NONE,
        )
    table[SERVICE_SEQUENCE] = (
        async_handle_sequence,
        SEQUENCE_SCHEMA,
        SupportsResponse.NONE,
    )
    table[SERVICE_DELAY] = (async_handle_delay, DELAY_SCHEMA, SupportsResponse.NONE)
    table[SERVICE_CHANGE_BROWSER_ID] = (
        async_handle_change_browser_id,
        CHANGE_ID_SCHEMA,
        SupportsResponse.NONE,
    )
    table[SERVICE_DEREGISTER_BROWSER] = (
        async_handle_deregister,
        DEREGISTER_SCHEMA,
        SupportsResponse.NONE,
    )
    return table


SERVICES = _service_table()


@callback
def async_register_services(hass: HomeAssistant) -> None:
    """Register every browser_control service."""
    for name, (handler, schema, response) in SERVICES.items():
        hass.services.async_register(DOMAIN, name, handler, schema, response)


@callback
def async_register_compat_services(hass: HomeAssistant) -> None:
    """Alias every Browser Mod service under the browser_mod domain."""
    for name in BROWSER_MOD_SERVICES:
        handler, schema, response = SERVICES[name]
        hass.services.async_register(
            BROWSER_MOD_DOMAIN, name, handler, schema, response
        )


@callback
def async_remove_compat_services(hass: HomeAssistant) -> None:
    """Remove the browser_mod aliases we registered."""
    for name in BROWSER_MOD_SERVICES:
        hass.services.async_remove(BROWSER_MOD_DOMAIN, name)
