"""Runtime model of one connected (or known) browser."""

from __future__ import annotations

import asyncio
import base64
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, NotRequired, TypedDict

from homeassistant.components.websocket_api.messages import event_message
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.util import dt as dt_util
from homeassistant.util.ulid import ulid_now

from .const import (
    CAP_SCREEN,
    CAP_WEBCAM,
    CMD_SCREENSAVER_CONFIG,
    CMD_WEBCAM_CONFIG,
    DOMAIN,
    MAX_FRAME_BYTES,
    RESULT_TIMEOUT,
    WEBCAM_INTERVAL_DEFAULT,
    JsonDict,
)

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.components.websocket_api.connection import ActiveConnection


class ImageTooLargeError(ValueError):
    """A base64 image decodes to more bytes than allowed."""


def decode_image(
    image: str, mime: str, *, max_bytes: int | None = None
) -> tuple[bytes, str]:
    """Decode a base64 image or data URL; raise ValueError if invalid."""
    if image.startswith("data:"):
        header, _, image = image.partition(",")
        mime = header.removeprefix("data:").split(";", 1)[0] or mime
    # 4 base64 characters carry 3 bytes; reject oversized input before decoding.
    if max_bytes is not None and len(image) > 4 * -(-max_bytes // 3):
        raise ImageTooLargeError(max_bytes)
    data = base64.b64decode(image, validate=True)
    if not data:
        msg = "empty image"
        raise ValueError(msg)
    if max_bytes is not None and len(data) > max_bytes:
        raise ImageTooLargeError(max_bytes)
    return data, mime


class StoredConfig(TypedDict, total=False):
    """Persisted HA-side settings of a browser (§8)."""

    screensaver_timeout: int
    screensaver_wake_on_input: bool
    webcam_enabled: bool
    webcam_interval: int


@dataclass(frozen=True, kw_only=True)
class BrowserConfig:
    """Settings owned by HA and pushed to the extension (§8.2, §8.3)."""

    screensaver_timeout: int = 0
    screensaver_wake_on_input: bool = True
    webcam_enabled: bool = False
    webcam_interval: int = WEBCAM_INTERVAL_DEFAULT

    def to_stored(self) -> StoredConfig:
        """Return the persistable form."""
        return StoredConfig(
            screensaver_timeout=self.screensaver_timeout,
            screensaver_wake_on_input=self.screensaver_wake_on_input,
            webcam_enabled=self.webcam_enabled,
            webcam_interval=self.webcam_interval,
        )

    def screensaver_payload(self) -> JsonDict:
        """Return the data of the screensaver_config command."""
        return {
            "timeout": self.screensaver_timeout,
            "wake_on_input": self.screensaver_wake_on_input,
        }

    def webcam_payload(self) -> JsonDict:
        """Return the data of the webcam_config command."""
        return {"interval": self.webcam_interval, "enabled": self.webcam_enabled}


@dataclass(frozen=True)
class WebcamFrame:
    """The latest webcam frame; kept in memory only."""

    image: bytes
    mime: str
    received: datetime


class StoredBrowser(TypedDict):
    """Persisted metadata of a known browser."""

    name: str
    version: str
    capabilities: list[str]
    user_id: str | None
    last_seen: str | None
    config: NotRequired[StoredConfig]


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
    config: BrowserConfig = field(default_factory=BrowserConfig)
    webcam_frame: WebcamFrame | None = None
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
            config=BrowserConfig(**stored.get("config", {})),
        )

    def to_stored(self) -> StoredBrowser:
        """Return persistable metadata."""
        return StoredBrowser(
            name=self.name,
            version=self.version,
            capabilities=sorted(self.capabilities),
            user_id=self.user_id,
            last_seen=self.last_seen,
            config=self.config.to_stored(),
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
        try:
            self.screenshot = decode_image(image, mime)
        except ValueError as err:  # binascii.Error is a ValueError
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="invalid_screenshot",
                translation_placeholders={"browser": self.name},
            ) from err

    def set_webcam_frame(self, image: bytes, mime: str) -> WebcamFrame:
        """Keep a decoded webcam frame as the latest one."""
        self.webcam_frame = WebcamFrame(image, mime, dt_util.utcnow())
        return self.webcam_frame

    def store_webcam_result(self, result: JsonDict) -> WebcamFrame:
        """Keep the image of a webcam_snapshot result (validated, size-capped)."""
        image = str(result.get("image", ""))
        mime = str(result.get("mime") or "image/jpeg")
        try:
            data, mime = decode_image(image, mime, max_bytes=MAX_FRAME_BYTES)
        except ValueError as err:  # binascii.Error is a ValueError
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="invalid_frame",
                translation_placeholders={"browser": self.name},
            ) from err
        return self.set_webcam_frame(data, mime)

    def push_screensaver_config(self) -> None:
        """Send screensaver_config if the browser supports the screen (§8.2)."""
        if self.has_capability(CAP_SCREEN):
            self.send(CMD_SCREENSAVER_CONFIG, self.config.screensaver_payload())

    def push_webcam_config(self) -> None:
        """Send webcam_config if the browser supports the webcam (§8.3)."""
        if self.has_capability(CAP_WEBCAM):
            self.send(CMD_WEBCAM_CONFIG, self.config.webcam_payload())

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

    async def request(
        self, command: str, data: JsonDict, *, wait: float = RESULT_TIMEOUT
    ) -> JsonDict:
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
            async with asyncio.timeout(wait):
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
