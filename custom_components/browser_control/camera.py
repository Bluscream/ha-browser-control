"""Camera (§5): the image of the last screenshot."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.components.camera import Camera, CameraEntityDescription
from homeassistant.core import callback

from .const import CAP_SCREENSHOT
from .entity import (
    BrowserControlEntity,
    BrowserControlEntityDescription,
    async_setup_browser_platform,
    build,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from . import BrowserControlConfigEntry
    from .browser import Browser
    from .hub import BrowserControlHub

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class BrowserCameraDescription(
    BrowserControlEntityDescription, CameraEntityDescription
):
    """Camera description."""


SCREENSHOT = BrowserCameraDescription(key="screenshot", capability=CAP_SCREENSHOT)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the screenshot camera."""
    async_setup_browser_platform(
        hass, entry, async_add_entities, build(ScreenshotCamera, (SCREENSHOT,))
    )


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
