/** Test doubles: a `Platform` over @webext-core/fake-browser's in-memory tabs, plus spies. */
import { fakeBrowser } from "@webext-core/fake-browser";
import { vi } from "vitest";
import type { Logger } from "../src/lib/log.js";
import type { PageCommand, PageReply } from "../src/lib/messages.js";
import type { DispatchContext, Platform } from "../src/lib/platform.js";
import { DEFAULT_SETTINGS, type KeyValueArea, type Settings } from "../src/lib/settings.js";
import type { TabLike } from "../src/lib/tabs.js";

export const HA_URL = "https://ha.example.invalid";

export const silentLog: Logger = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

export function testSettings(patch: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, haUrl: HA_URL, browserId: "browser_test0001", name: "Test on Linux", ...patch };
}

export interface FakeSetup {
  platform: Platform & {
    sendToPage: ReturnType<typeof vi.fn<(tabId: number, command: PageCommand) => Promise<PageReply>>>;
  };
  context: DispatchContext & {
    current: Settings;
    visible: Set<number>;
    screen: { [K in keyof DispatchContext["screen"]]: ReturnType<typeof vi.fn<DispatchContext["screen"][K]>> };
    webcam: { [K in keyof DispatchContext["webcam"]]: ReturnType<typeof vi.fn<DispatchContext["webcam"][K]>> };
  };
  pageCommands: { tabId: number; command: PageCommand }[];
  mainCalls: { tabId: number; name: string; args: unknown[] }[];
  mainResult: { value: unknown };
}

// The fake has no tab positions or mute state: kept here and merged into what it returns.
const indexes = new Map<number, number>();
const mutes = new Map<number, boolean>();

function plain(tab: TabLike): TabLike {
  if (tab.id === undefined) return { ...tab };
  const muted = mutes.get(tab.id);
  return { ...tab, index: indexes.get(tab.id) ?? tab.index, ...(muted === undefined ? {} : { mutedInfo: { muted } }) };
}

/** Fresh fake browser with the given tab URLs in window 0; the first one is active. */
export async function setup(urls: string[] = [`${HA_URL}/lovelace/0`, "https://example.com/a"]): Promise<FakeSetup> {
  fakeBrowser.reset();
  indexes.clear();
  mutes.clear();
  // The fake starts with one blank tab (id 0); replace its URL and add the others.
  await fakeBrowser.tabs.update(0, { url: urls[0] ?? "about:blank", active: true });
  for (const [offset, url] of urls.slice(1).entries()) {
    const tab = await fakeBrowser.tabs.create({ url, active: false, windowId: 0 });
    // The fake gives every new tab index 0; remember their real positions.
    if (tab.id !== undefined) indexes.set(tab.id, offset + 1);
  }
  const pageCommands: FakeSetup["pageCommands"] = [];
  const mainCalls: FakeSetup["mainCalls"] = [];
  const mainResult = { value: true as unknown };
  const sendToPage = vi.fn((tabId: number, command: PageCommand): Promise<PageReply> => {
    pageCommands.push({ tabId, command });
    return Promise.resolve(command.command === "popup" ? { ok: true, result: { popup_id: "p1" } } : { ok: true });
  });
  const platform: FakeSetup["platform"] = {
    lastFocusedNormalWindow: async () => ({ ...(await fakeBrowser.windows.get(0)), focused: true, state: "normal" }),
    queryTabs: async (query) => (await fakeBrowser.tabs.query(query)).map(plain),
    getTab: async (tabId) => plain(await fakeBrowser.tabs.get(tabId)),
    allTabs: async () => (await fakeBrowser.tabs.query({})).map(plain),
    allWindows: async () => fakeBrowser.windows.getAll(),
    createTab: async (props) => plain(await fakeBrowser.tabs.create(props)),
    createWindow: vi.fn(async () => Promise.resolve({ tabs: [{ id: 99, index: 0, active: true, pinned: false }] })),
    updateTab: vi.fn(async (tabId: number, props: { url?: string; active?: boolean; pinned?: boolean; muted?: boolean }) => {
      const { muted, ...rest } = props;
      if (muted !== undefined) mutes.set(tabId, muted);
      await fakeBrowser.tabs.update(tabId, rest);
    }),
    removeTabs: vi.fn(() => Promise.resolve()),
    reloadTab: vi.fn(() => Promise.resolve()),
    goBack: vi.fn(() => Promise.resolve()),
    goForward: vi.fn(() => Promise.resolve()),
    duplicateTab: vi.fn(() => Promise.resolve({ id: 42, index: 2, active: false, pinned: false })),
    setZoom: vi.fn(() => Promise.resolve()),
    updateWindow: vi.fn(() => Promise.resolve()),
    captureVisibleTab: vi.fn(() => Promise.resolve("data:image/png;base64,QUJD")),
    sendToPage,
    runMain: (tabId, func, args) => {
      mainCalls.push({ tabId, name: func.name, args: [...args] });
      return Promise.resolve(mainResult.value);
    },
    runUserScript: vi.fn(() => Promise.resolve("ok" as const)),
    notify: vi.fn(() => Promise.resolve()),
  };
  const context: FakeSetup["context"] = {
    current: testSettings(),
    visible: new Set([0, 1, 2]),
    settings() {
      return this.current;
    },
    pageVisible(tabId) {
      return this.visible.has(tabId);
    },
    screen: {
      screenOn: vi.fn(() => Promise.resolve()),
      screenOff: vi.fn(() => Promise.resolve()),
      configureScreensaver: vi.fn(() => Promise.resolve()),
    },
    webcam: {
      configure: vi.fn(() => Promise.resolve()),
      snapshot: vi.fn(() => Promise.resolve({ image: "SU1H", mime: "image/jpeg" })),
    },
  };
  return { platform, context, pageCommands, mainCalls, mainResult };
}

/** An in-memory `storage.local`; `data` holds what was stored. */
export function memoryArea(initial: Record<string, unknown> = {}): KeyValueArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = { ...initial };
  return {
    data,
    get: (key) => Promise.resolve(key in data ? { [key]: structuredClone(data[key]) } : {}),
    set: (items) => {
      Object.assign(data, structuredClone(items));
      return Promise.resolve();
    },
    remove: (key) => {
      Reflect.deleteProperty(data, key);
      return Promise.resolve();
    },
  };
}
