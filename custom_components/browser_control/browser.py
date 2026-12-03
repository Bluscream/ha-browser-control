"""Runtime model of one connected (or known) browser."""

from __future__ import annotations

import asyncio
import base64
import binascii
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, TypedDict

from homeassistant.components.websocket_api.messages import event_message
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.util.ulid import ulid_now

from .const import DOMAIN, RESULT_TIMEOUT, JsonDict

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.components.websocket_api.connection import ActiveConnection


class StoredBrowser(TypedDict):
    """Persisted metadata of a known browser."""

    name: str
    version: str
    capabilities: list[str]
    user_id: str | None
    last_seen: str | None


@dataclass
class Browser:
    """A browser known to the integration."""

    browser_id: str
    name: str
    version: str = ""
    capabilities: frozenset[str] = frozenset()
    user_id: str | None = None
    last_seen: str | None = None
    state: JsonDict = field(default_factory=dict)
    connection: ActiveConnection | None = None
    subscription_id: int | None = None
    screenshot: tuple[bytes, str] | None = None
    last_activity: datetime | None = None
    _pending: dict[str, asyncio.Future[JsonDict]] = field(default_factory=dict)

    @classmethod
    def from_stored(cls, browser_id: str, stored: StoredBrowser) -> Browser:
        """Create a disconnected browser from persisted metadata."""
        return cls(
            browser_id=browser_id,
            name=stored["name"],
            version=stored["version"],
            capabilities=frozenset(stored["capabilities"]),
            user_id=stored["user_id"],
            last_seen=stored["last_seen"],
        )

    def to_stored(self) -> StoredBrowser:
        """Return persistable metadata."""
        return StoredBrowser(
            name=self.name,
            version=self.version,
            capabilities=sorted(self.capabilities),
            user_id=self.user_id,
            last_seen=self.last_seen,
        )

    @property
    def connected(self) -> bool:
        """Return True while the browser holds an open connect subscription."""
        return self.connection is not None

    def has_capability(self, capability: str | None) -> bool:
        """Return True if the capability is supported (None = always)."""
        return capability is None or capability in self.capabilities

    def store_screenshot(self, result: JsonDict) -> None:
        """Keep the image of a screenshot result (base64 or data URL)."""
        image = str(result.get("image", ""))
        mime = str(result.get("mime") or "image/png")
        if image.startswith("data:"):
            header, _, image = image.partition(",")
            mime = header.removeprefix("data:").split(";", 1)[0] or mime
        try:
            self.screenshot = (base64.b64decode(image, validate=True), mime)
        except binascii.Error as err:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="invalid_screenshot",
                translation_placeholders={"browser": self.name},
            ) from err

    def push(self, message: JsonDict) -> None:
        """Push a raw subscription event to the browser, if connected."""
        if self.connection is None or self.subscription_id is None:
            return
        self.connection.send_message(event_message(self.subscription_id, message))

    def send(
        self, command: str, data: JsonDict, *, command_id: str | None = None
    ) -> str:
        """Send a fire-and-forget command and return its command id."""
        command_id = command_id or ulid_now()
        self._push_command(command_id, command, data, want_result=False)
        return command_id

    async def request(self, command: str, data: JsonDict) -> JsonDict:
        """Send a command with want_result and wait for the extension's answer."""
        if not self.connected:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="not_connected",
                translation_placeholders={"browser_id": self.browser_id},
            )
        command_id = ulid_now()
        future: asyncio.Future[JsonDict] = asyncio.get_running_loop().create_future()
        self._pending[command_id] = future
        self._push_command(command_id, command, data, want_result=True)
        try:
            async with asyncio.timeout(RESULT_TIMEOUT):
                return await future
        except TimeoutError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="command_timeout",
                translation_placeholders={
                    "browser_id": self.browser_id,
                    "command": command,
                },
            ) from err
        finally:
            self._pending.pop(command_id, None)

    def resolve(
        self, command_id: str, *, success: bool, result: JsonDict, error: str | None
    ) -> bool:
        """Complete a pending request. Return False if it is unknown."""
        future = self._pending.get(command_id)
        if future is None or future.done():
            return False
        if success:
            future.set_result(result)
        else:
            future.set_exception(
                HomeAssistantError(
                    translation_domain=DOMAIN,
                    translation_key="command_failed",
                    translation_placeholders={
                        "browser_id": self.browser_id,
                        "error": error or "unknown",
                    },
                )
            )
        return True

    def detach(self) -> None:
        """Forget the connection and fail every pending request."""
        self.connection = None
        self.subscription_id = None
        for future in self._pending.values():
            if not future.done():
                future.set_exception(
                    HomeAssistantError(
                        translation_domain=DOMAIN,
                        translation_key="not_connected",
                        translation_placeholders={"browser_id": self.browser_id},
                    )
                )
        self._pending.clear()

    def _push_command(
        self, command_id: str, command: str, data: JsonDict, *, want_result: bool
    ) -> None:
        self.push(
            {
                "type": "command",
                "command_id": command_id,
                "command": command,
                "data": data,
                "want_result": want_result,
            }
        )
