"""HA-side execution of popup and notification actions (§4, §6)."""

from __future__ import annotations

import copy
from collections import OrderedDict
from typing import TYPE_CHECKING, cast

import probatio as vol
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.script import Script, async_validate_actions_config

from .const import (
    BROWSER_MOD_DOMAIN,
    DOMAIN,
    EVENT_NOTIFICATION_ACTION,
    EVENT_POPUP_BUTTON,
    EVENT_POPUP_DISMISSED,
    EVENT_POPUP_TIMEOUT,
    MAX_PENDING_ACTIONS,
    JsonDict,
)

if TYPE_CHECKING:
    from homeassistant.core import Context, HomeAssistant
    from homeassistant.helpers.typing import ConfigType

type ActionSet = dict[str, list[ConfigType]]

NOTIFICATION_SLOT = "action"
_TARGET_KEYS = ("browser_id", "device_id", "user_id")


async def async_validate_action(hass: HomeAssistant, raw: object) -> list[ConfigType]:
    """Validate a Browser Mod style action (dict or list) as an HA script sequence."""
    try:
        sequence = cast("list[ConfigType]", cv.SCRIPT_SCHEMA(raw))
        return await async_validate_actions_config(hass, sequence)
    except vol.Invalid as err:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="invalid_action",
            translation_placeholders={"error": str(err)},
        ) from err


def _bind_to_browser(sequence: list[ConfigType], browser_id: str) -> list[ConfigType]:
    """Target untargeted browser_control/browser_mod steps at the source browser."""
    bound = copy.deepcopy(sequence)
    for step in bound:
        action = step.get("action")
        if not isinstance(action, str):
            continue
        if action.split(".", 1)[0] not in (DOMAIN, BROWSER_MOD_DOMAIN):
            continue
        data: JsonDict = step.setdefault("data", {})
        target: JsonDict = step.get("target") or {}
        if not any(key in data or key in target for key in _TARGET_KEYS):
            data["browser_id"] = [browser_id]
    return bound


class ActionManager:
    """Stores actions per browser until the matching event arrives."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the manager."""
        self._hass = hass
        self._pending: dict[str, OrderedDict[str, ActionSet]] = {}

    def store(self, browser_id: str, key: str, actions: ActionSet) -> None:
        """Remember actions for a popup tag or notification command id."""
        bucket = self._pending.setdefault(browser_id, OrderedDict())
        bucket.pop(key, None)
        bucket[key] = {
            slot: _bind_to_browser(seq, browser_id) for slot, seq in actions.items()
        }
        while len(bucket) > MAX_PENDING_ACTIONS:
            bucket.popitem(last=False)

    def pending(self, browser_id: str) -> dict[str, list[str]]:
        """Return the stored keys and slots of a browser (diagnostics/tests)."""
        bucket = self._pending.get(browser_id, OrderedDict())
        return {key: sorted(slots) for key, slots in bucket.items()}

    def rename(self, old_id: str, new_id: str) -> None:
        """Move stored actions to a new browser id."""
        if (bucket := self._pending.pop(old_id, None)) is not None:
            self._pending[new_id] = bucket

    def forget(self, browser_id: str) -> None:
        """Drop all actions of a browser."""
        self._pending.pop(browser_id, None)

    def handle_event(
        self, browser_id: str, event: str, data: JsonDict, context: Context
    ) -> None:
        """Run the stored action matching an extension event, if any."""
        found = self._resolve(browser_id, event, data)
        if found is None:
            return
        slot, sequence = found
        script = Script(self._hass, sequence, f"{DOMAIN} {event} {slot}", DOMAIN)
        variables: JsonDict = {"browser_id": browser_id, "event": event, "data": data}
        self._hass.async_create_task(
            script.async_run(run_variables=variables, context=context),
            f"{DOMAIN} action {browser_id} {event}",
            eager_start=True,
        )

    def _resolve(
        self, browser_id: str, event: str, data: JsonDict
    ) -> tuple[str, list[ConfigType]] | None:
        bucket = self._pending.get(browser_id)
        if not bucket:
            return None
        if event == EVENT_NOTIFICATION_ACTION:
            key = data.get("command_id") or data.get("tag")
            if key is None:
                key = next(
                    (k for k in reversed(bucket) if NOTIFICATION_SLOT in bucket[k]),
                    None,
                )
            slot = NOTIFICATION_SLOT
        else:
            key = data.get("tag")
            slot = {
                EVENT_POPUP_BUTTON: str(data.get("button", "")),
                EVENT_POPUP_DISMISSED: "dismiss",
                EVENT_POPUP_TIMEOUT: "timeout",
            }.get(event, "")
        if not slot or not isinstance(key, str) or key not in bucket:
            return None
        actions = bucket.pop(key)
        sequence = actions.get(slot)
        return None if sequence is None else (slot, sequence)
