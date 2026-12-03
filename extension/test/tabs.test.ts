import { describe, expect, it } from "vitest";
import { isHaTab, neighbourTab, resolveTargetTab, tabMatches, toTabInfo, urlMatches, type TabLike, type TabQueries } from "../src/lib/tabs.js";

const tab = (id: number, index: number, active: boolean, url = `https://site${String(id)}.example/`, windowId = 1): TabLike => ({
  id, index, active, url, windowId, pinned: false, title: `Title ${String(id)}`,
});

function queries(tabs: TabLike[], focusedWindow: number | undefined): TabQueries {
  return {
    lastFocusedNormalWindow: () => Promise.resolve(focusedWindow === undefined ? undefined : { id: focusedWindow, focused: true }),
    queryTabs: (query) =>
      Promise.resolve(tabs.filter((t) => (query.windowId === undefined || t.windowId === query.windowId) && (query.active === undefined || t.active === query.active))),
    getTab: (id) => {
      const found = tabs.find((t) => t.id === id);
      return found === undefined ? Promise.reject(new Error("no tab")) : Promise.resolve(found);
    },
  };
}

describe("target tab resolution", () => {
  const tabs = [tab(1, 0, true, undefined, 1), tab(2, 1, false, undefined, 1), tab(3, 0, true, undefined, 2)];

  it("uses tab_id when given", async () => {
    expect((await resolveTargetTab(queries(tabs, 1), 2))?.id).toBe(2);
  });

  it("else the active tab of the last focused normal window", async () => {
    expect((await resolveTargetTab(queries(tabs, 2), undefined))?.id).toBe(3);
    expect((await resolveTargetTab(queries(tabs, 1), undefined))?.id).toBe(1);
  });

  it("falls back to any active tab without a focused window", async () => {
    expect((await resolveTargetTab(queries(tabs, undefined), undefined))?.id).toBe(1);
  });
});

describe("match globs", () => {
  it("* spans path separators and is case-insensitive", () => {
    expect(urlMatches("https://www.YouTube.com/watch?v=1", "*youtube.com/*")).toBe(true);
    expect(urlMatches("https://example.com/a/b/c", "https://example.com/*")).toBe(true);
    expect(urlMatches("https://example.org/", "https://example.com/*")).toBe(false);
  });

  it("negation and exact patterns", () => {
    expect(urlMatches("https://a.example/", "!*b.example*")).toBe(true);
    expect(urlMatches("https://a.example/", "https://a.example/")).toBe(true);
  });

  it("switch_tab also matches title substrings", () => {
    expect(tabMatches(tab(5, 0, false), "title 5")).toBe(true);
    expect(tabMatches(tab(5, 0, false), "title 6")).toBe(false);
  });
});

describe("tab helpers", () => {
  it("neighbourTab wraps around", () => {
    const tabs = [tab(1, 0, false), tab(2, 1, false), tab(3, 2, true)];
    expect(neighbourTab(tabs, "next")?.id).toBe(1);
    expect(neighbourTab(tabs, "previous")?.id).toBe(2);
  });

  it("toTabInfo omits url/title when the privacy switch is off", () => {
    const withDetails = toTabInfo({ ...tab(1, 0, true), mutedInfo: { muted: true } }, true);
    expect(withDetails).toEqual({
      id: 1, window_id: 1, index: 0, url: "https://site1.example/", title: "Title 1",
      active: true, pinned: false, audible: false, muted: true, discarded: false,
    });
    const bare = toTabInfo(tab(1, 0, true), false);
    expect(bare).not.toHaveProperty("url");
    expect(bare).not.toHaveProperty("title");
    expect(toTabInfo({ index: 0, active: false, pinned: false }, true)).toBeUndefined();
  });

  it("isHaTab compares origins exactly", () => {
    expect(isHaTab(tab(1, 0, true, "https://ha.example:8123/lovelace"), "https://ha.example:8123")).toBe(true);
    expect(isHaTab(tab(1, 0, true, "https://ha.example/lovelace"), "https://ha.example:8123")).toBe(false);
    expect(isHaTab(tab(1, 0, true, "chrome://newtab"), undefined)).toBe(false);
  });
});
