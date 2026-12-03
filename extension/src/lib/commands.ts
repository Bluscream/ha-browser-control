/** §4 command dispatch: every HA → extension command, executed against a `Platform`. */
import { checkJavascriptAllowed } from "./javascript.js";
import { errorText } from "./log.js";
import { haMoreInfo, haNavigate, haRenderCard, haSetTheme } from "./main-world.js";
import type { PageCommand, PageCommandName } from "./messages.js";
import type { DispatchContext, Platform } from "./platform.js";
import { bool, CommandError, isJsonObject, num, str, strList, type JsonObject } from "./protocol.js";
import { validScreensaverTimeout } from "./screen.js";
import { haOrigin } from "./settings.js";
import { MAX_INTERVAL_S, MIN_INTERVAL_S } from "./webcam.js";
import { isHaTab, neighbourTab, resolveTargetTab, tabMatches, toTabInfo, urlMatches, type TabLike } from "./tabs.js";

export type CommandResult = JsonObject | undefined;
type Handler = (data: JsonObject, commandId: string) => Promise<CommandResult>;

const FULL_URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const WINDOW_STATES = new Set(["normal", "minimized", "maximized", "fullscreen"]);

function invalid(detail: string): CommandError {
  return new CommandError("invalid_format", detail);
}

function tabIdOf(tab: TabLike): number {
  if (tab.id === undefined) throw new CommandError("no_target_tab");
  return tab.id;
}

function windowIdOf(tab: TabLike): number {
  if (tab.windowId === undefined) throw new CommandError("no_target_tab");
  return tab.windowId;
}

export class CommandDispatcher {
  private readonly handlers: Record<string, Handler>;

  constructor(private readonly platform: Platform, private readonly context: DispatchContext) {
    this.handlers = { ...this.browserModHandlers(), ...this.tabHandlers(), ...this.pageHandlers(), ...this.deviceHandlers() };
  }

  supports(command: string): boolean {
    return Object.hasOwn(this.handlers, command);
  }

  /** Runs one command; throws `CommandError` (or a platform error) on failure. */
  async run(command: string, data: JsonObject, commandId: string): Promise<CommandResult> {
    const handler = this.handlers[command];
    if (handler === undefined) throw new CommandError("unsupported_command", command);
    return handler(data, commandId);
  }

  // ---- helpers -----------------------------------------------------------------------------

  private async target(data: JsonObject): Promise<TabLike> {
    const tab = await resolveTargetTab(this.platform, num(data, "tab_id"));
    if (tab === undefined) throw new CommandError("no_target_tab");
    return tab;
  }

  private haUrl(): string {
    const url = this.context.settings().haUrl;
    if (url === "") throw new CommandError("not_configured", "no Home Assistant URL set");
    return url;
  }

  private onHa(tab: TabLike): boolean {
    return isHaTab(tab, haOrigin(this.context.settings().haUrl));
  }

  private async page(tab: TabLike, command: PageCommandName, data: JsonObject): Promise<CommandResult> {
    const message: PageCommand = { kind: "page-command", command, data };
    let reply;
    try {
      reply = await this.platform.sendToPage(tabIdOf(tab), message);
    } catch (error) {
      throw new CommandError("no_content_script", errorText(error));
    }
    if (!reply.ok) throw new CommandError(reply.error);
    return reply.result;
  }

  private async focusTab(tab: TabLike): Promise<CommandResult> {
    await this.platform.updateTab(tabIdOf(tab), { active: true });
    await this.platform.updateWindow(windowIdOf(tab), { focused: true });
    return { tab_id: tabIdOf(tab) };
  }

  private async windowId(data: JsonObject): Promise<number> {
    const given = num(data, "window_id");
    if (given !== undefined) return given;
    const window = await this.platform.lastFocusedNormalWindow();
    if (window?.id === undefined) throw new CommandError("no_window");
    return window.id;
  }

  // ---- Browser Mod commands ----------------------------------------------------------------

  private browserModHandlers(): Record<string, Handler> {
    return {
      navigate: async (data) => {
        const path = str(data, "path");
        if (path === undefined || path === "") throw invalid("path is required");
        const tab = await this.target(data);
        if (FULL_URL.test(path)) {
          await this.platform.updateTab(tabIdOf(tab), { url: path });
        } else if (this.onHa(tab)) {
          await this.platform.runMain(tabIdOf(tab), haNavigate, [path.startsWith("/") ? path : `/${path}`]);
        } else {
          await this.platform.updateTab(tabIdOf(tab), { url: `${this.haUrl()}${path.startsWith("/") ? "" : "/"}${path}` });
        }
        return undefined;
      },
      refresh: async (data) => {
        const tab = await this.target(data);
        const keys = strList(data, "local_storage_items");
        if (keys.length > 0 && this.onHa(tab)) await this.page(tab, "clear_local_storage", { keys });
        await this.platform.reloadTab(tabIdOf(tab), false);
        return undefined;
      },
      popup: (data) => this.popup(data),
      close_popup: async (data) => this.page(await this.target(data), "close_popup", data),
      set_popup_style: async (data) => this.page(await this.target(data), "set_popup_style", data),
      more_info: async (data) => {
        const entity = str(data, "entity");
        if (entity === undefined || entity === "") throw invalid("entity is required");
        const tab = await this.target(data);
        if (this.onHa(tab)) {
          await this.platform.runMain(tabIdOf(tab), haMoreInfo, [entity, str(data, "view") ?? null, bool(data, "large") ?? false]);
        } else {
          await this.platform.createTab({ url: `${this.haUrl()}/history?entity_id=${encodeURIComponent(entity)}`, active: true });
        }
        return undefined;
      },
      notification: (data, commandId) => this.notification(data, commandId),
      set_theme: async (data) => {
        const tab = await this.target(data);
        if (!this.onHa(tab)) throw new CommandError("unsupported_on_page");
        const done = await this.platform.runMain(tabIdOf(tab), haSetTheme, [data]);
        if (done !== true) throw new CommandError("unsupported_on_page", "no <home-assistant> element");
        return undefined;
      },
      console: async (data) => this.page(await this.target(data), "console", data),
      javascript: async (data) => {
        const code = str(data, "code");
        if (code === undefined) throw invalid("code is required");
        const tab = await this.target(data);
        checkJavascriptAllowed(this.context.settings(), tab.url);
        const outcome = await this.platform.runUserScript(tabIdOf(tab), code);
        if (outcome !== "ok") throw new CommandError(outcome);
        return undefined;
      },
    };
  }

  private async popup(data: JsonObject): Promise<CommandResult> {
    const tab = await this.target(data);
    const content = data.content;
    const card = isJsonObject(content);
    const onHa = this.onHa(tab);
    const result = await this.page(tab, "popup", { ...data, content: card ? "" : content ?? "", card: card && onHa, needs_ha: card && !onHa });
    const popupId = result === undefined ? undefined : str(result, "popup_id");
    if (isJsonObject(content) && onHa && popupId !== undefined) {
      const rendered = await this.platform.runMain(tabIdOf(tab), haRenderCard, [popupId, content]);
      if (rendered !== true) throw new CommandError("card_render_failed");
    }
    return result;
  }

  private async notification(data: JsonObject, commandId: string): Promise<CommandResult> {
    const message = str(data, "message") ?? "";
    const tab = await this.target(data);
    const settings = this.context.settings();
    const tabId = tabIdOf(tab);
    const wantSystem = bool(data, "system") === true || !this.context.pageVisible(tabId);
    const actionText = str(data, "action_text");
    const system = async (): Promise<CommandResult> => {
      await this.platform.notify({ id: `bc_${commandId}`, title: "Home Assistant", message, ...(actionText === undefined ? {} : { actionText }) });
      return { shown: "system" };
    };
    if (wantSystem && settings.systemNotifications) return system();
    try {
      await this.page(tab, "notification", { ...data, command_id: commandId });
      return { shown: "page" };
    } catch (error) {
      if (!settings.systemNotifications) throw error;
      return system();
    }
  }

  // ---- tab and window extras ---------------------------------------------------------------

  private tabHandlers(): Record<string, Handler> {
    const toggled = async (data: JsonObject, key: "pinned" | "muted"): Promise<CommandResult> => {
      const tab = await this.target(data);
      const current = key === "pinned" ? tab.pinned : tab.mutedInfo?.muted ?? false;
      const value = bool(data, key) ?? !current;
      await this.platform.updateTab(tabIdOf(tab), { [key]: value });
      return { tab_id: tabIdOf(tab), [key]: value };
    };
    return {
      open_tab: (data) => this.openTab(data),
      close_tab: async (data) => {
        const match = str(data, "match");
        const ids = match === undefined
          ? [tabIdOf(await this.target(data))]
          : (await this.platform.allTabs()).filter((tab) => tab.url !== undefined && urlMatches(tab.url, match)).map(tabIdOf);
        if (ids.length > 0) await this.platform.removeTabs(ids);
        return { closed: ids };
      },
      switch_tab: (data) => this.switchTab(data),
      reload_tab: async (data) => {
        await this.platform.reloadTab(tabIdOf(await this.target(data)), bool(data, "bypass_cache") ?? false);
        return undefined;
      },
      go_back: async (data) => {
        await this.platform.goBack(tabIdOf(await this.target(data)));
        return undefined;
      },
      go_forward: async (data) => {
        await this.platform.goForward(tabIdOf(await this.target(data)));
        return undefined;
      },
      duplicate_tab: async (data) => {
        const copy = await this.platform.duplicateTab(tabIdOf(await this.target(data)));
        return copy?.id === undefined ? undefined : { tab_id: copy.id };
      },
      pin_tab: (data) => toggled(data, "pinned"),
      mute_tab: (data) => toggled(data, "muted"),
      zoom: async (data) => {
        const factor = num(data, "factor");
        if (factor === undefined || factor < 0.25 || factor > 5) throw invalid("factor must be 0.25–5");
        await this.platform.setZoom(tabIdOf(await this.target(data)), factor);
        return undefined;
      },
      window: async (data) => {
        const state = str(data, "state");
        if (state === undefined || !WINDOW_STATES.has(state)) throw invalid("state must be normal, minimized, maximized or fullscreen");
        await this.platform.updateWindow(await this.windowId(data), { state });
        return undefined;
      },
      screenshot: (data) => this.screenshot(data),
      list_tabs: async () => {
        const details = this.context.settings().reportTabDetails;
        const tabs = (await this.platform.allTabs()).map((tab) => toTabInfo(tab, details)).filter((tab) => tab !== undefined);
        return { tabs: tabs.map((tab) => ({ ...tab })) };
      },
      kiosk: async (data) => {
        const enabled = bool(data, "enabled");
        if (enabled === undefined) throw invalid("enabled is required");
        await this.platform.updateWindow(await this.windowId(data), { state: enabled ? "fullscreen" : "normal" });
        return undefined;
      },
    };
  }

  private async openTab(data: JsonObject): Promise<CommandResult> {
    // no url (HA's "New tab" button) opens the browser's own new-tab page
    const given = str(data, "url");
    const url = given === "" ? undefined : given;
    const active = bool(data, "active") ?? true;
    const where = data.window;
    if (where === "new" || bool(data, "incognito") === true) {
      const created = await this.platform.createWindow({ ...(url === undefined ? {} : { url }), focused: active, ...(bool(data, "incognito") === true ? { incognito: true } : {}) });
      const id = created.tabs?.[0]?.id;
      return id === undefined ? {} : { tab_id: id };
    }
    const windowId = typeof where === "number" ? where : undefined;
    const pinned = bool(data, "pinned");
    const tab = await this.platform.createTab({
      ...(url === undefined ? {} : { url }),
      active,
      ...(windowId === undefined ? {} : { windowId }),
      ...(pinned === undefined ? {} : { pinned }),
    });
    return { tab_id: tabIdOf(tab) };
  }

  private async switchTab(data: JsonObject): Promise<CommandResult> {
    const tabId = num(data, "tab_id");
    if (tabId !== undefined) return this.focusTab(await this.platform.getTab(tabId));
    const match = str(data, "match");
    if (match !== undefined) {
      const found = (await this.platform.allTabs()).find((tab) => tabMatches(tab, match));
      if (found === undefined) throw new CommandError("not_found", "no tab matches");
      return this.focusTab(found);
    }
    const window = await this.platform.lastFocusedNormalWindow();
    const tabs = await this.platform.queryTabs(window?.id === undefined ? {} : { windowId: window.id });
    const index = num(data, "index");
    const direction = str(data, "direction");
    let chosen: TabLike | undefined;
    if (index !== undefined) chosen = tabs.find((tab) => tab.index === index);
    else if (direction === "next" || direction === "previous") chosen = neighbourTab(tabs, direction);
    else throw invalid("one of tab_id, index, match or direction is required");
    if (chosen === undefined) throw new CommandError("not_found", "no such tab");
    return this.focusTab(chosen);
  }

  private async screenshot(data: JsonObject): Promise<CommandResult> {
    const tab = await this.target(data);
    if (!tab.active) throw new CommandError("tab_not_visible", "only the active tab of a window can be captured");
    const format = str(data, "format") === "jpeg" ? "jpeg" : "png";
    const dataUrl = await this.platform.captureVisibleTab(windowIdOf(tab), format, num(data, "quality"));
    const comma = dataUrl.indexOf(",");
    return { image: comma < 0 ? dataUrl : dataUrl.slice(comma + 1), mime: `image/${format}` };
  }

  // ---- in-page extras ----------------------------------------------------------------------

  private pageHandlers(): Record<string, Handler> {
    return {
      scroll: async (data) => this.page(await this.target(data), "scroll", data),
      media: async (data) => {
        if (str(data, "action") === undefined) throw invalid("action is required");
        return this.page(await this.target(data), "media", data);
      },
      fullscreen_element: async (data) => this.page(await this.target(data), "fullscreen_element", data),
    };
  }

  // ---- §8 screen, screensaver, webcam ------------------------------------------------------

  private deviceHandlers(): Record<string, Handler> {
    const { screen, webcam } = this.context;
    return {
      screen_on: async (data) => {
        const brightness = num(data, "brightness");
        if (brightness !== undefined && (brightness < 1 || brightness > 255)) throw invalid("brightness must be 1–255");
        await screen.screenOn(brightness);
        return undefined;
      },
      screen_off: async () => {
        await screen.screenOff();
        return undefined;
      },
      screensaver_config: async (data) => {
        const timeout = num(data, "timeout");
        if (timeout === undefined || !validScreensaverTimeout(timeout)) throw invalid("timeout must be 0 or 10–86400");
        await screen.configureScreensaver(timeout, bool(data, "wake_on_input") ?? true);
        return undefined;
      },
      webcam_config: async (data) => {
        const interval = num(data, "interval");
        if (interval !== undefined && (interval < MIN_INTERVAL_S || interval > MAX_INTERVAL_S)) throw invalid("interval must be 1–60");
        await webcam.configure(interval, bool(data, "enabled"));
        return undefined;
      },
      webcam_snapshot: async () => ({ ...(await webcam.snapshot()) }),
    };
  }
}
