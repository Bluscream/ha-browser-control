import { fakeBrowser } from "@webext-core/fake-browser";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommandDispatcher } from "../src/lib/commands.js";
import { CommandError, type JsonObject } from "../src/lib/protocol.js";
import { HA_URL, setup, type FakeSetup } from "./fakes.js";

let env: FakeSetup;
let dispatcher: CommandDispatcher;

/** Tab 0 = HA (active), tab 1 = example.com. */
beforeEach(async () => {
  env = await setup();
  dispatcher = new CommandDispatcher(env.platform, env.context);
});

const run = (command: string, data: JsonObject = {}) => dispatcher.run(command, data, "01JCMD");

async function failure(command: string, data: JsonObject = {}): Promise<string> {
  try {
    await run(command, data);
  } catch (error) {
    if (error instanceof CommandError) return error.code;
    throw error;
  }
  throw new Error("expected a failure");
}

describe("Browser Mod commands", () => {
  it("navigate: a full URL loads in the target tab", async () => {
    await run("navigate", { path: "https://example.org/x", tab_id: 1 });
    expect(env.platform.updateTab).toHaveBeenCalledWith(1, { url: "https://example.org/x" });
  });

  it("navigate: an HA path on an HA tab uses in-app navigation", async () => {
    await run("navigate", { path: "/lovelace/1" });
    expect(env.mainCalls).toEqual([{ tabId: 0, name: "haNavigate", args: ["/lovelace/1"] }]);
    expect(env.platform.updateTab).not.toHaveBeenCalled();
  });

  it("navigate: an HA path on another tab loads <ha_url><path>", async () => {
    await run("navigate", { path: "config", tab_id: 1 });
    expect(env.platform.updateTab).toHaveBeenCalledWith(1, { url: `${HA_URL}/config` });
  });

  it("navigate: requires a path", async () => {
    expect(await failure("navigate")).toBe("invalid_format");
  });

  it("refresh: clears localStorage keys on HA tabs, then reloads", async () => {
    await run("refresh", { local_storage_items: ["a", "b"] });
    expect(env.pageCommands[0]?.command).toEqual({ kind: "page-command", command: "clear_local_storage", data: { keys: ["a", "b"] } });
    expect(env.platform.reloadTab).toHaveBeenCalledWith(0, false);
  });

  it("refresh: never touches localStorage of non-HA tabs", async () => {
    await run("refresh", { tab_id: 1, local_storage_items: ["a"] });
    expect(env.pageCommands).toEqual([]);
    expect(env.platform.reloadTab).toHaveBeenCalledWith(1, false);
  });

  it("popup: Markdown content goes to the page overlay", async () => {
    const result = await run("popup", { title: "Hi", content: "**x**", tab_id: 1 });
    expect(result).toEqual({ popup_id: "p1" });
    expect(env.pageCommands[0]?.command.data).toMatchObject({ title: "Hi", content: "**x**", card: false, needs_ha: false });
  });

  it("popup: a card config renders through HA's helpers on an HA tab", async () => {
    const card = { type: "entities", entities: ["light.a"] };
    await run("popup", { title: "Card", content: card });
    expect(env.pageCommands[0]?.command.data).toMatchObject({ card: true, needs_ha: false, content: "" });
    expect(env.mainCalls).toEqual([{ tabId: 0, name: "haRenderCard", args: ["p1", card] }]);
  });

  it("popup: a card config on a non-HA tab shows the needs-HA note", async () => {
    await run("popup", { title: "Card", content: { type: "entities" }, tab_id: 1 });
    expect(env.pageCommands[0]?.command.data).toMatchObject({ card: false, needs_ha: true });
    expect(env.mainCalls).toEqual([]);
  });

  it("close_popup and set_popup_style are forwarded to the page", async () => {
    await run("close_popup", { all: true });
    await run("set_popup_style", { tag: "t", style: "wide" });
    expect(env.pageCommands.map((entry) => entry.command.command)).toEqual(["close_popup", "set_popup_style"]);
  });

  it("more_info: HA tab dispatches hass-more-info", async () => {
    await run("more_info", { entity: "light.kitchen", large: true });
    expect(env.mainCalls).toEqual([{ tabId: 0, name: "haMoreInfo", args: ["light.kitchen", null, true] }]);
  });

  it("more_info: other tabs open the history page in a new tab", async () => {
    await run("more_info", { entity: "light.kitchen", tab_id: 1 });
    const tabs = await fakeBrowser.tabs.query({});
    expect(tabs.map((tab) => tab.url)).toContain(`${HA_URL}/history?entity_id=light.kitchen`);
  });

  it("notification: in-page toast while the tab is visible", async () => {
    expect(await run("notification", { message: "hello" })).toEqual({ shown: "page" });
    expect(env.pageCommands[0]?.command).toMatchObject({ command: "notification", data: { message: "hello", command_id: "01JCMD" } });
    expect(env.platform.notify).not.toHaveBeenCalled();
  });

  it("notification: system notification when the tab is hidden or system is set", async () => {
    env.context.visible.clear();
    expect(await run("notification", { message: "hidden", action_text: "Open" })).toEqual({ shown: "system" });
    expect(env.platform.notify).toHaveBeenCalledWith({ id: "bc_01JCMD", title: "Home Assistant", message: "hidden", actionText: "Open" });
    env.context.visible.add(0);
    expect(await run("notification", { message: "forced", system: true })).toEqual({ shown: "system" });
  });

  it("notification: falls back to the system when the page has no content script", async () => {
    env.platform.sendToPage.mockRejectedValueOnce(new Error("Receiving end does not exist"));
    expect(await run("notification", { message: "x" })).toEqual({ shown: "system" });
  });

  it("set_theme: HA tabs only", async () => {
    await run("set_theme", { theme: "dark", dark: "dark" });
    expect(env.mainCalls[0]?.name).toBe("haSetTheme");
    expect(await failure("set_theme", { tab_id: 1 })).toBe("unsupported_on_page");
  });

  it("console: runs in the page", async () => {
    await run("console", { message: "hi" });
    expect(env.pageCommands[0]?.command).toMatchObject({ command: "console", data: { message: "hi" } });
  });
});

describe("tab and window extras", () => {
  it("open_tab: new tab in the current window, or a new window", async () => {
    const result = await run("open_tab", { url: "https://example.net/", active: false });
    expect(result).toMatchObject({ tab_id: expect.any(Number) as number });
    expect(await run("open_tab", { url: "https://example.net/", window: "new" })).toEqual({ tab_id: 99 });
    expect(env.platform.createWindow).toHaveBeenCalledWith({ url: "https://example.net/", focused: true });
    await run("open_tab", { url: "https://example.net/", incognito: true });
    expect(env.platform.createWindow).toHaveBeenLastCalledWith({ url: "https://example.net/", focused: true, incognito: true });
  });

  it("open_tab: without url opens the browser's new-tab page (HA's New tab button)", async () => {
    const createTab = vi.spyOn(env.platform, "createTab");
    await run("open_tab", {});
    expect(createTab).toHaveBeenLastCalledWith({ active: true });
    await run("open_tab", { url: "", window: "new" });
    expect(env.platform.createWindow).toHaveBeenLastCalledWith({ focused: true });
  });

  it("close_tab: the target tab, or every tab matching the glob", async () => {
    expect(await run("close_tab")).toEqual({ closed: [0] });
    expect(await run("close_tab", { match: "https://example.com/*" })).toEqual({ closed: [1] });
    expect(await run("close_tab", { match: "*nothing*" })).toEqual({ closed: [] });
    expect(env.platform.removeTabs).toHaveBeenCalledTimes(2);
  });

  it("switch_tab: by id, index, match and direction", async () => {
    expect(await run("switch_tab", { tab_id: 1 })).toEqual({ tab_id: 1 });
    expect(env.platform.updateWindow).toHaveBeenCalledWith(0, { focused: true });
    expect(await run("switch_tab", { index: 0 })).toEqual({ tab_id: 0 });
    expect(await run("switch_tab", { match: "*example.com*" })).toEqual({ tab_id: 1 });
    expect(await run("switch_tab", { direction: "next" })).toEqual({ tab_id: 0 });
    expect(await failure("switch_tab", { match: "nope" })).toBe("not_found");
    expect(await failure("switch_tab")).toBe("invalid_format");
  });

  it("reload_tab, go_back, go_forward, duplicate_tab", async () => {
    await run("reload_tab", { bypass_cache: true });
    expect(env.platform.reloadTab).toHaveBeenCalledWith(0, true);
    await run("go_back", { tab_id: 1 });
    expect(env.platform.goBack).toHaveBeenCalledWith(1);
    await run("go_forward");
    expect(env.platform.goForward).toHaveBeenCalledWith(0);
    expect(await run("duplicate_tab")).toEqual({ tab_id: 42 });
  });

  it("pin_tab and mute_tab: explicit value or toggle", async () => {
    expect(await run("pin_tab")).toEqual({ tab_id: 0, pinned: true });
    expect(await run("pin_tab")).toEqual({ tab_id: 0, pinned: false });
    expect(await run("mute_tab", { muted: true })).toEqual({ tab_id: 0, muted: true });
    expect(await run("mute_tab")).toEqual({ tab_id: 0, muted: false });
  });

  it("zoom: 0.25–5 only", async () => {
    await run("zoom", { factor: 1.5 });
    expect(env.platform.setZoom).toHaveBeenCalledWith(0, 1.5);
    expect(await failure("zoom", { factor: 9 })).toBe("invalid_format");
  });

  it("window and kiosk set the window state", async () => {
    await run("window", { state: "maximized" });
    expect(env.platform.updateWindow).toHaveBeenCalledWith(0, { state: "maximized" });
    expect(await failure("window", { state: "huge" })).toBe("invalid_format");
    await run("kiosk", { enabled: true });
    expect(env.platform.updateWindow).toHaveBeenLastCalledWith(0, { state: "fullscreen" });
    await run("kiosk", { enabled: false, window_id: 7 });
    expect(env.platform.updateWindow).toHaveBeenLastCalledWith(7, { state: "normal" });
  });

  it("screenshot: base64 without the data: prefix", async () => {
    expect(await run("screenshot", { format: "png" })).toEqual({ image: "QUJD", mime: "image/png" });
    expect(await failure("screenshot", { tab_id: 1 })).toBe("tab_not_visible");
  });

  it("list_tabs: honours the privacy switch", async () => {
    const full = await run("list_tabs");
    expect(full?.tabs).toEqual([
      expect.objectContaining({ id: 0, url: `${HA_URL}/lovelace/0`, active: true }),
      expect.objectContaining({ id: 1, url: "https://example.com/a", active: false }),
    ]);
    env.context.current = { ...env.context.current, reportTabDetails: false };
    const bare = await run("list_tabs");
    expect(JSON.stringify(bare)).not.toContain("example.com");
  });

  it("scroll, media, fullscreen_element run in the page", async () => {
    await run("scroll", { to: "bottom" });
    await run("media", { action: "pause" });
    await run("fullscreen_element", { selector: "video" });
    expect(env.pageCommands.map((entry) => entry.command.command)).toEqual(["scroll", "media", "fullscreen_element"]);
    expect(await failure("media")).toBe("invalid_format");
  });

  it("page errors surface as the page's error code", async () => {
    env.platform.sendToPage.mockResolvedValueOnce({ ok: false, error: "no_media" });
    expect(await failure("media", { action: "play" })).toBe("no_media");
    env.platform.sendToPage.mockRejectedValueOnce(new Error("gone"));
    expect(await failure("scroll", { to: "top" })).toBe("no_content_script");
  });

  it("unknown commands are unsupported", async () => {
    expect(dispatcher.supports("fly")).toBe(false);
    expect(await failure("fly")).toBe("unsupported_command");
  });
});

describe("§8 screen, screensaver and webcam commands", () => {
  it("screen_on / screen_off reach the screen controller", async () => {
    await run("screen_on", { brightness: 128 });
    await run("screen_on");
    await run("screen_off");
    expect(env.context.screen.screenOn.mock.calls).toEqual([[128], [undefined]]);
    expect(env.context.screen.screenOff).toHaveBeenCalledTimes(1);
  });

  it("screen_on rejects a brightness outside 1–255", async () => {
    expect(await failure("screen_on", { brightness: 0 })).toBe("invalid_format");
    expect(await failure("screen_on", { brightness: 256 })).toBe("invalid_format");
    expect(env.context.screen.screenOn).not.toHaveBeenCalled();
  });

  it("screensaver_config validates the timeout; wake_on_input defaults to true", async () => {
    await run("screensaver_config", { timeout: 60 });
    await run("screensaver_config", { timeout: 0, wake_on_input: false });
    expect(env.context.screen.configureScreensaver.mock.calls).toEqual([[60, true], [0, false]]);
    expect(await failure("screensaver_config", { timeout: 5 })).toBe("invalid_format");
    expect(await failure("screensaver_config", {})).toBe("invalid_format");
  });

  it("webcam_config passes interval and switch; interval must be 1–60", async () => {
    await run("webcam_config", { interval: 5, enabled: true });
    await run("webcam_config", { enabled: false });
    expect(env.context.webcam.configure.mock.calls).toEqual([[5, true], [undefined, false]]);
    expect(await failure("webcam_config", { interval: 0 })).toBe("invalid_format");
    expect(await failure("webcam_config", { interval: 61 })).toBe("invalid_format");
  });

  it("webcam_snapshot returns {image, mime}", async () => {
    expect(await run("webcam_snapshot")).toEqual({ image: "SU1H", mime: "image/jpeg" });
  });

  it("webcam_snapshot surfaces the controller's error code", async () => {
    env.context.webcam.snapshot.mockRejectedValueOnce(new CommandError("webcam_off"));
    expect(await failure("webcam_snapshot")).toBe("webcam_off");
  });
});
