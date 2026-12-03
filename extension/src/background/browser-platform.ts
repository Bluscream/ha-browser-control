/** `Platform` over the real extension APIs (webextension-polyfill, plus `chrome.*` where only Chrome has it). */
import browser from "webextension-polyfill";
import { errorText, log } from "../lib/log.js";
import { injectScriptElement } from "../lib/main-world.js";
import { isPageReply, type PageCommand, type PageReply } from "../lib/messages.js";
import type { NotificationRequest, Platform, UserScriptOutcome } from "../lib/platform.js";
import type { JsonValue } from "../lib/protocol.js";
import type { TabLike, WindowLike } from "../lib/tabs.js";

/** A `chrome.*` namespace if this browser has it (Firefox lacks offscreen, both may lack userScripts). */
export function chromeApi<K extends keyof typeof chrome>(key: K): (typeof chrome)[K] | undefined {
  if (typeof chrome === "undefined" || !(key in chrome)) return undefined;
  return chrome[key];
}

/** Chrome ≥ 135 with "Allow user scripts" on: `userScripts.execute` works. */
export async function userScriptsAvailable(): Promise<boolean> {
  const api = chromeApi("userScripts");
  if (api === undefined || !("execute" in api)) return false;
  try {
    await api.getScripts();
    return true;
  } catch (error) {
    log.debug("userScripts not enabled", errorText(error));
    return false;
  }
}

export const isFirefox = (): boolean => browser.runtime.getURL("").startsWith("moz-extension:");

const MARKER = "data-ha-browser-control-js";
type WindowState = "normal" | "minimized" | "maximized" | "fullscreen";
const WINDOW_STATES: readonly WindowState[] = ["normal", "minimized", "maximized", "fullscreen"];

export class BrowserPlatform implements Platform {
  async lastFocusedNormalWindow(): Promise<WindowLike | undefined> {
    try {
      const last = await browser.windows.getLastFocused();
      if (last.type === undefined || last.type === "normal") return last;
    } catch (error) {
      log.debug("no last focused window", errorText(error));
    }
    const all = await this.allWindows();
    return all.find((window) => window.focused) ?? all[0];
  }

  queryTabs(query: { windowId?: number; active?: boolean }): Promise<TabLike[]> {
    return browser.tabs.query(query);
  }

  getTab(tabId: number): Promise<TabLike> {
    return browser.tabs.get(tabId);
  }

  allTabs(): Promise<TabLike[]> {
    return browser.tabs.query({});
  }

  allWindows(): Promise<WindowLike[]> {
    return browser.windows.getAll({ windowTypes: ["normal"] });
  }

  createTab(props: { url?: string; active: boolean; windowId?: number; pinned?: boolean }): Promise<TabLike> {
    return browser.tabs.create(props);
  }

  createWindow(props: { url?: string; incognito?: boolean; focused: boolean }): Promise<{ tabs?: TabLike[] | undefined }> {
    return browser.windows.create(props);
  }

  async updateTab(tabId: number, props: { url?: string; active?: boolean; pinned?: boolean; muted?: boolean }): Promise<void> {
    await browser.tabs.update(tabId, props);
  }

  removeTabs(tabIds: number[]): Promise<void> {
    return browser.tabs.remove(tabIds);
  }

  reloadTab(tabId: number, bypassCache: boolean): Promise<void> {
    return browser.tabs.reload(tabId, { bypassCache });
  }

  goBack(tabId: number): Promise<void> {
    return browser.tabs.goBack(tabId);
  }

  goForward(tabId: number): Promise<void> {
    return browser.tabs.goForward(tabId);
  }

  duplicateTab(tabId: number): Promise<TabLike | undefined> {
    return browser.tabs.duplicate(tabId);
  }

  setZoom(tabId: number, factor: number): Promise<void> {
    return browser.tabs.setZoom(tabId, factor);
  }

  async updateWindow(windowId: number, props: { state?: string; focused?: boolean }): Promise<void> {
    const state = WINDOW_STATES.find((known) => known === props.state);
    await browser.windows.update(windowId, {
      ...(state === undefined ? {} : { state }),
      ...(props.focused === undefined ? {} : { focused: props.focused }),
    });
  }

  captureVisibleTab(windowId: number, format: "png" | "jpeg", quality: number | undefined): Promise<string> {
    return browser.tabs.captureVisibleTab(windowId, { format, ...(quality === undefined ? {} : { quality }) });
  }

  async sendToPage(tabId: number, command: PageCommand): Promise<PageReply> {
    const reply: unknown = await browser.tabs.sendMessage(tabId, command, { frameId: 0 });
    if (!isPageReply(reply)) throw new Error("no answer from the page");
    return reply;
  }

  async runMain<const A extends JsonValue[]>(tabId: number, func: (...args: A) => unknown, args: A): Promise<unknown> {
    const [first] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args });
    const result: unknown = first?.result;
    return result;
  }

  async runUserScript(tabId: number, code: string): Promise<UserScriptOutcome> {
    const api = chromeApi("userScripts");
    if (api !== undefined && "execute" in api) {
      try {
        await api.execute({ target: { tabId }, world: "MAIN", js: [{ code }], injectImmediately: true });
        return "ok";
      } catch (error) {
        log.debug("userScripts.execute failed, falling back to a script element", errorText(error));
      }
    }
    const outcome = await this.runMain(tabId, injectScriptElement, [code, MARKER]);
    return outcome === "ok" ? "ok" : "csp_blocked";
  }

  async notify(request: NotificationRequest): Promise<void> {
    const options = {
      type: "basic" as const,
      iconUrl: browser.runtime.getURL("icons/icon-128.png"),
      title: request.title,
      message: request.message,
    };
    // Firefox has no notification buttons: there a click on the notification itself is the action.
    if (request.actionText !== undefined && !isFirefox()) {
      await chrome.notifications.create(request.id, { ...options, buttons: [{ title: request.actionText }] });
      return;
    }
    await browser.notifications.create(request.id, options);
  }
}
