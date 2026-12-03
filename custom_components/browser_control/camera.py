"""Cameras: the last screenshot (§5) and the browser webcam (§8.3)."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING

from homeassistant.components.camera import Camera, CameraEntityDescription
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from .const import (
    CAP_SCREENSHOT,
    CAP_WEBCAM,
    CMD_WEBCAM_SNAPSHOT,
    WEBCAM_SNAPSHOT_TIMEOUT,
)
from .entity import (
    BrowserControlEntity,
    BrowserControlEntityDescription,
    async_setup_browser_platform,
    build,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity import Entity
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from . import BrowserControlConfigEntry
    from .browser import Browser
    from .hub import BrowserControlHub

_LOGGER = logging.getLogger(__name__)

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class BrowserCameraDescription(
    BrowserControlEntityDescription, CameraEntityDescription
):
    """Camera description."""


SCREENSHOT = BrowserCameraDescription(key="screenshot", capability=CAP_SCREENSHOT)
WEBCAM = BrowserCameraDescription(key="webcam", capability=CAP_WEBCAM)


def _entities(hub: BrowserControlHub, browser: Browser) -> list[Entity]:
    return [
        *build(ScreenshotCamera, (SCREENSHOT,))(hub, browser),
        *build(WebcamCamera, (WEBCAM,))(hub, browser),
    ]


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the screenshot and webcam cameras."""
    async_setup_browser_platform(hass, entry, async_add_entities, _entities)


class ScreenshotCamera(BrowserControlEntity, Camera):
    """Serves the image returned by the last `screenshot` command."""

    platform_domain = "camera"
    entity_description: BrowserCameraDescription

    def __init__(
        self,
        hub: BrowserControlHub,
        browser: Browser,
        description: BrowserCameraDescription,
    ) -> None:
        """Initialize both bases."""
        BrowserControlEntity.__init__(self, hub, browser, description)
        Camera.__init__(self)

    @callback
    def _handle_update(self) -> None:
        if self.browser.screenshot is not None:
            self.content_type = self.browser.screenshot[1]
        super()._handle_update()

    async def async_camera_image(
        self,
        width: int | None = None,  # noqa: ARG002 -- Camera API; the image is served unscaled.
        height: int | None = None,  # noqa: ARG002 -- Camera API; the image is served unscaled.
    ) -> bytes | None:
        """Return the last screenshot."""
        return None if self.browser.screenshot is None else self.browser.screenshot[0]


class WebcamCamera(BrowserControlEntity, Camera):
    """Serves the latest webcam frame; refreshes it on demand when stale."""

    platform_domain = "camera"
    entity_description: BrowserCameraDescription

    def __init__(
        self,
        hub: BrowserControlHub,
        browser: Browser,
        description: BrowserCameraDescription,
    ) -> None:
        """Initialize both bases."""
        BrowserControlEntity.__init__(self, hub, browser, description)
        Camera.__init__(self)
        self.content_type = "image/jpeg"

    @property
    def is_on(self) -> bool:
        """Return True while the webcam switch is on."""
        return self.browser.config.webcam_enabled

    @callback
    def _handle_update(self) -> None:
        if self.browser.webcam_frame is not None:
            self.content_type = self.browser.webcam_frame.mime
        super()._handle_update()

    def _is_stale(self) -> bool:
        frame = self.browser.webcam_frame
        if frame is None:
            return True
        max_age = timedelta(seconds=2 * self.browser.config.webcam_interval)
        return dt_util.utcnow() - frame.received > max_age

    async def async_camera_image(
        self,
        width: int | None = None,  # noqa: ARG002 -- Camera API; the image is served unscaled.
        height: int | None = None,  # noqa: ARG002 -- Camera API; the image is served unscaled.
    ) -> bytes | None:
        """Return the latest frame, requesting a fresh one if it is stale."""
        if self._is_stale() and self.browser.connected:
            try:
                result = await self.browser.request(
                    CMD_WEBCAM_SNAPSHOT, {}, wait=WEBCAM_SNAPSHOT_TIMEOUT
                )
                fresh = self.browser.store_webcam_result(result)
            except HomeAssistantError as err:
                _LOGGER.debug(
                    "%s: webcam_snapshot failed: %s", self.browser.browser_id, err
                )
            else:
                self.content_type = fresh.mime
        frame = self.browser.webcam_frame
        return None if frame is None else frame.image
