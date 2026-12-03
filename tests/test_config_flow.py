"""Config and options flow tests."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.config_entries import SOURCE_USER, ConfigEntryState
from homeassistant.data_entry_flow import FlowResultType

from custom_components.browser_control.const import (
    CONF_ACTIVITY_COOLDOWN,
    CONF_REGISTER_BROWSER_MOD_SERVICES,
    DOMAIN,
)
from custom_components.browser_control.hub import DATA_HUB

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.common import MockConfigEntry


async def test_user_flow_creates_entry(hass: HomeAssistant) -> None:
    """The user step confirms and creates a single entry."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "Browser Control"
    await hass.async_block_till_done()

    again = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    assert again["type"] is FlowResultType.ABORT
    assert again["reason"] == "single_instance_allowed"


async def test_options_flow_reloads(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Saving options stores them and reloads the entry with the new cooldown."""
    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert result["type"] is FlowResultType.FORM
    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {CONF_REGISTER_BROWSER_MOD_SERVICES: False, CONF_ACTIVITY_COOLDOWN: 42},
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done()
    assert entry.options[CONF_ACTIVITY_COOLDOWN] == 42
    assert entry.state is ConfigEntryState.LOADED
    assert hass.data[DATA_HUB].activity_cooldown == 42


async def test_unload(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    """Unloading detaches the hub from the entry."""
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert entry.state is ConfigEntryState.NOT_LOADED
    assert hass.data[DATA_HUB].entry is None
