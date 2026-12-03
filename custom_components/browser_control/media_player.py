"""Media player (§5): first media element of the target tab."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from homeassistant.components.media_player import (
    MediaPlayerEntity,
    MediaPlayerEntityDescription,
)
from homeassistant.components.media_player.const import (
    MediaPlayerEntityFeature,
    MediaPlayerState,
)
from homeassistant.core import callback
from homeassistant.util import dt as dt_util

from .const import CAP_MEDIA, JsonDict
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

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class BrowserMediaDescription(
    BrowserControlEntityDescription, MediaPlayerEntityDescription
):
    """Media player description."""


MEDIA = BrowserMediaDescription(key="media", capability=CAP_MEDIA)

_STATES = {
    "playing": MediaPlayerState.PLAYING,
    "paused": MediaPlayerState.PAUSED,
    "idle": MediaPlayerState.IDLE,
}


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BrowserControlConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the media player."""
    async_setup_browser_platform(
        hass, entry, async_add_entities, build(BrowserMediaPlayer, (MEDIA,))
    )


def _float(value: object) -> float | None:
    if isinstance(value, int | float) and not isinstance(value, bool):
        return float(value)
    return None


class BrowserMediaPlayer(BrowserControlEntity, MediaPlayerEntity):
    """Controls media in the target tab via the `media` command."""

    platform_domain = "media_player"
    entity_description: BrowserMediaDescription
    _attr_supported_features = (
        MediaPlayerEntityFeature.PLAY
        | MediaPlayerEntityFeature.PAUSE
        | MediaPlayerEntityFeature.VOLUME_SET
        | MediaPlayerEntityFeature.VOLUME_MUTE
        | MediaPlayerEntityFeature.SEEK
    )
    _last_position: float | None = None

    @property
    def _media(self) -> JsonDict:
        media = self.browser_state.get("media")
        return media if isinstance(media, dict) else {}

    @callback
    def _handle_update(self) -> None:
        position = _float(self._media.get("position"))
        if position != self._last_position:
            self._last_position = position
            self._attr_media_position_updated_at = dt_util.utcnow()
        super()._handle_update()

    @property
    def state(self) -> MediaPlayerState:
        """Return playing, paused or idle."""
        return _STATES.get(str(self._media.get("state")), MediaPlayerState.IDLE)

    @property
    def media_title(self) -> str | None:
        """Return the media title."""
        title = self._media.get("title")
        return title if isinstance(title, str) else None

    @property
    def media_duration(self) -> int | None:
        """Return the duration in seconds."""
        duration = _float(self._media.get("duration"))
        return None if duration is None else int(duration)

    @property
    def media_position(self) -> int | None:
        """Return the position in seconds."""
        return None if self._last_position is None else int(self._last_position)

    @property
    def volume_level(self) -> float | None:
        """Return the volume (0..1)."""
        return _float(self._media.get("volume"))

    @property
    def is_volume_muted(self) -> bool | None:
        """Return True if muted."""
        muted = self._media.get("muted")
        return muted if isinstance(muted, bool) else None

    async def async_media_play(self) -> None:
        """Play."""
        self.send_command("media", {"action": "play"})

    async def async_media_pause(self) -> None:
        """Pause."""
        self.send_command("media", {"action": "pause"})

    async def async_set_volume_level(self, volume: float) -> None:
        """Set the volume (0..1)."""
        self.send_command("media", {"action": "volume", "value": volume})

    async def async_mute_volume(self, mute: bool) -> None:  # noqa: FBT001 -- MediaPlayerEntity API signature.
        """Mute or unmute."""
        self.send_command("media", {"action": "mute" if mute else "unmute"})

    async def async_media_seek(self, position: float) -> None:
        """Seek to a position in seconds."""
        self.send_command("media", {"action": "seek", "value": position})
