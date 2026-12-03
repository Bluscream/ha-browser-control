"""Shared fixtures for Browser Control tests."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any

import pytest
from homeassistant.helpers import device_registry as dr
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.browser_control.const import DOMAIN

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.typing import (
        MockHAClientWebSocket,
        WebSocketGenerator,
    )

pytest_plugins = "pytest_homeassistant_custom_component"

ALL_CAPS = [
    "tabs",
    "windows",
    "screenshot",
    "notifications",
    "battery",
    "userscripts",
    "idle",
    "media",
]


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations: None) -> None:
    """Load custom_components in every test."""
    return enable_custom_integrations


class FakeBrowser:
    """Plays the extension side of the protocol over a test WebSocket."""

    def __init__(self, client: MockHAClientWebSocket, browser_id: str) -> None:
        """Wrap a client."""
        self.client = client
        self.browser_id = browser_id
        self.sub_id = 0

    async def connect(
        self, caps: list[str] | None = None, name: str = "Chrome on Linux"
    ) -> dict[str, Any]:
        """Send connect; return the result message."""
        msg = await self.call(
            "connect",
            browser_id=self.browser_id,
            name=name,
            version="1.0.0",
            capabilities=ALL_CAPS if caps is None else caps,
        )
        self.sub_id = msg["id"]
        return msg

    async def call(self, command: str, **fields: object) -> dict[str, Any]:
        """Send a browser_control/<command> and return the reply."""
        return await self.raw(f"{DOMAIN}/{command}", **fields)

    async def raw(self, message_type: str, **fields: object) -> dict[str, Any]:
        """Send any WebSocket command and return the reply."""
        await self.client.send_json_auto_id({"type": message_type, **fields})
        msg: dict[str, Any] = await self.client.receive_json()
        return msg

    async def update(self, **data: object) -> dict[str, Any]:
        """Send a state update."""
        return await self.call("update", browser_id=self.browser_id, data=data)

    async def event(self, event: str, **data: object) -> dict[str, Any]:
        """Report an event."""
        return await self.call(
            "event", browser_id=self.browser_id, event=event, data=data
        )

    async def result(
        self, command_id: str, *, success: bool = True, **extra: object
    ) -> dict[str, Any]:
        """Answer a command."""
        return await self.call(
            "result",
            browser_id=self.browser_id,
            command_id=command_id,
            success=success,
            **extra,
        )

    async def next_push(self) -> dict[str, Any]:
        """Return the next subscription event payload."""
        msg = await self.client.receive_json()
        assert msg["type"] == "event", msg
        assert msg["id"] == self.sub_id
        event: dict[str, Any] = msg["event"]
        return event


def get_device(hass: HomeAssistant, browser_id: str) -> dr.DeviceEntry | None:
    """Return the device of a browser id."""
    devices = dr.async_get(hass).async_get_devices(identifiers={(DOMAIN, browser_id)})
    return devices[0] if devices else None


type BrowserFactory = Callable[..., Awaitable[FakeBrowser]]


@pytest.fixture
async def entry(hass: HomeAssistant) -> MockConfigEntry:
    """Set up the integration with default options."""
    config_entry = MockConfigEntry(domain=DOMAIN, title="Browser Control", options={})
    config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(config_entry.entry_id)
    await hass.async_block_till_done()
    return config_entry


@pytest.fixture
def connect_browser(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> BrowserFactory:
    """Return a factory connecting a FakeBrowser on its own socket."""

    async def _connect(
        browser_id: str = "browser_test",
        caps: list[str] | None = None,
        access_token: str | None = None,
    ) -> FakeBrowser:
        client = (
            await hass_ws_client(hass)
            if access_token is None
            else await hass_ws_client(hass, access_token)
        )
        browser = FakeBrowser(client, browser_id)
        msg = await browser.connect(caps)
        assert msg["success"], msg
        await hass.async_block_till_done()
        return browser

    return _connect
