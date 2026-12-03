/** Tab model helpers: target-tab resolution (§4), `match` globs, TabInfo (§5). */
import { isMatch } from "matcher";
import type { TabInfo } from "./protocol.js";

/** The subset of `tabs.Tab` used here; matches both the polyfill's and Chrome's typings. */
export interface TabLike {
  id?: number | undefined;
  windowId?: number | undefined;
  index: number;
  url?: string | undefined;
  title?: string | undefined;
  active: boolean;
  pinned: boolean;
  audible?: boolean | undefined;
  mutedInfo?: { muted: boolean } | undefined;
  discarded?: boolean | undefined;
  width?: number | undefined;
  height?: number | undefined;
}

export interface WindowLike {
  id?: number | undefined;
  focused: boolean;
  state?: string | undefined;
  type?: string | undefined;
}

/** Glob over a whole URL: `*` matches any run of characters, including `/`. Case-insensitive. */
export function urlMatches(url: string, pattern: string): boolean {
  return isMatch(url, pattern);
}

/** `switch_tab`'s `match`: URL glob, or else a case-insensitive title substring. */
export function tabMatches(tab: TabLike, pattern: string): boolean {
  if (tab.url !== undefined && urlMatches(tab.url, pattern)) return true;
  return tab.title?.toLowerCase().includes(pattern.toLowerCase()) === true;
}

export function toTabInfo(tab: TabLike, withDetails: boolean): TabInfo | undefined {
  if (tab.id === undefined || tab.windowId === undefined) return undefined;
  const info: TabInfo = {
    id: tab.id,
    window_id: tab.windowId,
    index: tab.index,
    active: tab.active,
    pinned: tab.pinned,
    audible: tab.audible ?? false,
    muted: tab.mutedInfo?.muted ?? false,
    discarded: tab.discarded ?? false,
  };
  if (withDetails) {
    info.url = tab.url ?? "";
    info.title = tab.title ?? "";
  }
  return info;
}

export interface TabQueries {
  lastFocusedNormalWindow: () => Promise<WindowLike | undefined>;
  queryTabs: (query: { windowId?: number; active?: boolean }) => Promise<TabLike[]>;
  getTab: (tabId: number) => Promise<TabLike>;
}

/** §4 target tab: `tab_id` if given, else the active tab of the last focused normal window. */
export async function resolveTargetTab(api: TabQueries, tabId: number | undefined): Promise<TabLike | undefined> {
  if (tabId !== undefined) return api.getTab(tabId);
  const window = await api.lastFocusedNormalWindow();
  if (window?.id === undefined) return (await api.queryTabs({ active: true }))[0];
  return (await api.queryTabs({ windowId: window.id, active: true }))[0];
}

/** The tab `direction` steps away from the active one in the same window, wrapping around. */
export function neighbourTab(tabs: readonly TabLike[], direction: "next" | "previous"): TabLike | undefined {
  const sorted = [...tabs].sort((a, b) => a.index - b.index);
  const at = sorted.findIndex((tab) => tab.active);
  if (at < 0 || sorted.length === 0) return sorted[0];
  const step = direction === "next" ? 1 : -1;
  return sorted[(at + step + sorted.length) % sorted.length];
}

export function isHaTab(tab: TabLike, haOrigin: string | undefined): boolean {
  if (haOrigin === undefined || tab.url === undefined) return false;
  try {
    return new URL(tab.url).origin === haOrigin;
  } catch {
    return false;
  }
}
