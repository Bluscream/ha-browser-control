"""Integration-wide registry of browsers, their connections and persistence."""

from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING, TypedDict

from homeassistant.core import Context, HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from .actions import ActionManager
from .browser import Browser, BrowserConfig, StoredBrowser
from .const import (
    DEFAULT_ACTIVITY_COOLDOWN,
    DOMAIN,
    EVENT_ACTIVITY,
    EVENT_BROWSER_CONTROL,
    SIGNAL_BROWSER_ADDED,
    SIGNAL_BROWSER_REMOVED,
    JsonDict,
    signal_browser_updated,
)

if TYPE_CHECKING:
    from homeassistant.components.websocket_api.connection import ActiveConnection
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.helpers.entity import Entity

_LOGGER = logging.getLogger(__name__)

STORAGE_KEY = f"{DOMAIN}.browsers"
STORAGE_VERSION = 1
SAVE_DELAY = 5


class StoreData(TypedDict):
    """Layout of the persisted store."""

    browsers: dict[str, StoredBrowser]


DATA_HUB: HassKey[BrowserControlHub] = HassKey(DOMAIN)


class BrowserControlHub:
    """Owns every Browser; outlives config entry reloads so connections survive."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the hub."""
        self.hass = hass
        self.browsers: dict[str, Browser] = {}
        self.actions = ActionManager(hass)
        self.entry: ConfigEntry | None = None
        self.activity_cooldown: float = DEFAULT_ACTIVITY_COOLDOWN
        self.live_entities: dict[str, set[Entity]] = {}
        self._store: Store[StoreData] = Store(hass, STORAGE_VERSION, STORAGE_KEY)

    async def async_load(self) -> None:
        """Load known browsers from storage."""
        data = await self._store.async_load()
        if data is None:
            return
        for browser_id, stored in data["browsers"].items():
            self.browsers.setdefault(
                browser_id, Browser.from_stored(browser_id, stored)
            )

    @callback
    def _data_to_save(self) -> StoreData:
        return StoreData(
            browsers={bid: b.to_stored() for bid, b in self.browsers.items()}
        )

    @callback
    def async_schedule_save(self) -> None:
        """Persist the known browsers (debounced)."""
        self._store.async_delay_save(self._data_to_save, SAVE_DELAY)

    async def async_save(self) -> None:
        """Persist the known browsers now."""
        await self._store.async_save(self._data_to_save())

    @callback
    def async_visible_to(self, user_id: str, *, is_admin: bool) -> list[str]:
        """Return the browser ids a user may see."""
        return sorted(
            bid for bid, b in self.browsers.items() if is_admin or b.user_id == user_id
        )

    @callback
    def async_connect(
        self,
        connection: ActiveConnection,
        subscription_id: int,
        info: JsonDict,
    ) -> Browser:
        """Attach a connect subscription; replaces any older one for the id."""
        browser_id: str = info["browser_id"]
        browser = self.browsers.get(browser_id)
        is_new = browser is None
        if browser is None:
            browser = Browser(browser_id=browser_id, name=info["name"])
            self.browsers[browser_id] = browser
        elif browser.connection is not None:
            self._replace(browser)
        old_caps = browser.capabilities
        browser.name = info["name"]
        browser.version = info["version"]
        browser.capabilities = frozenset(info["capabilities"])
        browser.user_id = connection.user.id if connection.user else None
        browser.last_seen = dt_util.utcnow().isoformat()
        browser.connection = connection
        browser.subscription_id = subscription_id
        browser.state["browserID"] = browser_id
        self.async_schedule_save()
        self.async_sync_device(browser)
        if is_new or old_caps != browser.capabilities:
            async_dispatcher_send(self.hass, SIGNAL_BROWSER_ADDED, browser)
        self._notify(browser)
        return browser

    @callback
    def async_push_config(self, browser: Browser) -> None:
        """Send the HA-owned settings (§8.2, §8.3) to a connected browser."""
        browser.push_screensaver_config()
        browser.push_webcam_config()

    @callback
    def async_set_config(self, browser: Browser, config: BrowserConfig) -> None:
        """Change HA-owned settings, persist them and push them if changed."""
        old = browser.config
        browser.config = config
        if config == old:
            return
        self.async_schedule_save()
        if browser.config.screensaver_payload() != old.screensaver_payload():
            browser.push_screensaver_config()
        if browser.config.webcam_payload() != old.webcam_payload():
            browser.push_webcam_config()
        self._notify(browser)

    @callback
    def async_frame(self, browser: Browser, image: bytes, mime: str) -> None:
        """Keep the latest webcam frame (memory only) and refresh the camera."""
        browser.set_webcam_frame(image, mime)
        self._notify(browser)

    @callback
    def _replace(self, browser: Browser) -> None:
        """Tell the previous subscription it was replaced and close it."""
        old_conn, old_sub = browser.connection, browser.subscription_id
        browser.push({"type": "replaced"})
        browser.detach()
        if old_conn is not None and old_sub is not None:
            unsub = old_conn.subscriptions.pop(old_sub, None)
            if unsub is not None:
                unsub()

    @callback
    def async_disconnect(self, browser: Browser, connection: ActiveConnection) -> None:
        """Mark the browser unavailable if this connection still owns it."""
        if browser.connection is not connection:
            return
        browser.detach()
        browser.last_seen = dt_util.utcnow().isoformat()
        self.async_schedule_save()
        self._notify(browser)

    @callback
    def async_update(self, browser: Browser, data: JsonDict) -> None:
        """Merge a partial state update."""
        browser.state.update(data)
        if data.get("activity") is True:
            browser.last_activity = dt_util.utcnow()
        browser.state["browserID"] = browser.browser_id
        self._notify(browser)

    @callback
    def async_event(
        self, browser: Browser, event: str, data: JsonDict, context: Context
    ) -> None:
        """Fire the bus event and run any stored action."""
        self.hass.bus.async_fire(
            EVENT_BROWSER_CONTROL,
            {**data, "browser_id": browser.browser_id, "event": event},
            context=context,
        )
        if event == EVENT_ACTIVITY:
            browser.state["activity"] = True
            browser.last_activity = dt_util.utcnow()
            if "activityType" in data:
                browser.state["activityType"] = data["activityType"]
            self._notify(browser)
        self.actions.handle_event(browser.browser_id, event, data, context)

    @callback
    def async_sync_device(self, browser: Browser) -> None:
        """Create or refresh the device of a browser for the loaded entry."""
        if self.entry is None:
            return
        dr.async_get(self.hass).async_get_or_create(
            config_entry_id=self.entry.entry_id,
            identifiers={(DOMAIN, browser.browser_id)},
            name=browser.name,
            manufacturer="Browser Control",
            model="Browser extension",
            sw_version=browser.version or None,
        )

    async def async_change_browser_id(self, old_id: str, new_id: str) -> Browser:
        """Move device, entities, state and connection to a new id."""
        browser = self.browsers.pop(old_id)
        live = self.live_entities.pop(old_id, set())
        await asyncio.gather(*(entity.async_remove() for entity in live))
        async_dispatcher_send(self.hass, SIGNAL_BROWSER_REMOVED, old_id)
        browser.browser_id = new_id
        browser.state["browserID"] = new_id
        self.browsers[new_id] = browser
        self.actions.rename(old_id, new_id)
        _move_registries(self.hass, old_id, new_id)
        self.async_schedule_save()
        async_dispatcher_send(self.hass, SIGNAL_BROWSER_ADDED, browser)
        self._notify(browser)
        return browser

    @callback
    def async_remove_browser(self, browser_id: str) -> None:
        """Forget a browser: close its subscription, remove device and entities."""
        browser = self.browsers.pop(browser_id, None)
        if browser is not None and browser.connection is not None:
            conn, sub = browser.connection, browser.subscription_id
            browser.detach()
            if sub is not None:
                conn.subscriptions.pop(sub, None)
        self.actions.forget(browser_id)
        async_dispatcher_send(self.hass, SIGNAL_BROWSER_REMOVED, browser_id)
        dev_reg = dr.async_get(self.hass)
        for device in dev_reg.async_get_devices(identifiers={(DOMAIN, browser_id)}):
            dev_reg.async_remove_device(device.id)
        self.async_schedule_save()

    @callback
    def browser_for_device(self, device_id: str) -> Browser | None:
        """Return the browser behind a device id."""
        device = dr.async_get(self.hass).async_get(device_id)
        if device is None:
            return None
        for domain, ident in device.identifiers:
            if domain == DOMAIN:
                return self.browsers.get(ident)
        return None

    @callback
    def _notify(self, browser: Browser) -> None:
        async_dispatcher_send(self.hass, signal_browser_updated(browser.browser_id))


@callback
def _move_registries(hass: HomeAssistant, old_id: str, new_id: str) -> None:
    """Re-key the device and entity registry entries of a browser."""
    dev_reg = dr.async_get(hass)
    ent_reg = er.async_get(hass)
    for device in dev_reg.async_get_devices(identifiers={(DOMAIN, old_id)}):
        _move_device(dev_reg, ent_reg, device, old_id, new_id)


@callback
def _move_device(
    dev_reg: dr.DeviceRegistry,
    ent_reg: er.EntityRegistry,
    device: dr.DeviceEntry,
    old_id: str,
    new_id: str,
) -> None:
    for entry in er.async_entries_for_device(
        ent_reg, device.id, include_disabled_entities=True
    ):
        if entry.platform != DOMAIN or not entry.unique_id.startswith(f"{old_id}_"):
            continue
        suffix = entry.unique_id.removeprefix(f"{old_id}_")
        new_entity_id: str | None = None
        default_prefix = f"{entry.domain}.{old_id}_"
        if entry.entity_id.startswith(default_prefix):
            candidate = f"{entry.domain}.{new_id}_" + entry.entity_id.removeprefix(
                default_prefix
            )
            if ent_reg.async_is_registered(candidate):
                _LOGGER.warning(
                    "Not renaming %s: %s exists", entry.entity_id, candidate
                )
            else:
                new_entity_id = candidate
        ent_reg.async_update_entity(
            entry.entity_id,
            new_unique_id=f"{new_id}_{suffix}",
            new_entity_id=new_entity_id or entry.entity_id,
        )
    dev_reg.async_update_device(device.id, new_identifiers={(DOMAIN, new_id)})
