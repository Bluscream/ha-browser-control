import { describe, expect, it } from "vitest";
import { generateBrowserId, isValidBrowserId, num, parseSubscriptionEvent, strList } from "../src/lib/protocol.js";
import { defaultDeviceName, normaliseHaUrl, SettingsStore, SETTINGS_KEY } from "../src/lib/settings.js";
import type { KeyValueArea } from "../src/lib/settings.js";

function memoryArea(initial: Record<string, unknown> = {}): KeyValueArea & { data: Record<string, unknown> } {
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

describe("browser_id", () => {
  it("validates ^[a-z0-9_]{1,64}$", () => {
    expect(isValidBrowserId("browser_ab12cd34")).toBe(true);
    expect(isValidBrowserId("a".repeat(64))).toBe(true);
    expect(isValidBrowserId("a".repeat(65))).toBe(false);
    expect(isValidBrowserId("")).toBe(false);
    expect(isValidBrowserId("Browser")).toBe(false);
    expect(isValidBrowserId("my-browser")).toBe(false);
    expect(isValidBrowserId("x y")).toBe(false);
  });

  it("generates browser_<8 [a-z0-9]>", () => {
    for (let i = 0; i < 50; i++) expect(generateBrowserId()).toMatch(/^browser_[a-z0-9]{8}$/);
  });

  it("is generated once and kept", async () => {
    const area = memoryArea();
    const store = new SettingsStore(area, () => "Firefox on Linux");
    const first = await store.load();
    expect(isValidBrowserId(first.browserId)).toBe(true);
    expect((await store.load()).browserId).toBe(first.browserId);
    expect(first.name).toBe("Firefox on Linux");
  });

  it("rejects an invalid id on update", async () => {
    const store = new SettingsStore(memoryArea(), () => "x");
    await expect(store.update({ browserId: "Bad-Id" })).rejects.toThrow();
  });

  it("replaces a corrupt stored id", async () => {
    const area = memoryArea({ [SETTINGS_KEY]: { browserId: "NOT OK" } });
    expect(isValidBrowserId((await new SettingsStore(area, () => "x").load()).browserId)).toBe(true);
  });
});

describe("settings defaults", () => {
  it("javascript is off by default, tab details and system notifications on", async () => {
    const settings = await new SettingsStore(memoryArea(), () => "x").load();
    expect(settings.allowJavascript).toBe(false);
    expect(settings.javascriptOrigins).toEqual([]);
    expect(settings.reportTabDetails).toBe(true);
    expect(settings.systemNotifications).toBe(true);
  });

  it("normalises the HA URL", () => {
    expect(normaliseHaUrl(" https://ha.example:8123/ ")).toBe("https://ha.example:8123");
    expect(normaliseHaUrl("http://ha.local/sub/")).toBe("http://ha.local/sub");
    expect(() => normaliseHaUrl("ftp://x")).toThrow();
  });

  it("derives the default device name", () => {
    expect(defaultDeviceName("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0")).toBe("Firefox on Linux");
    expect(defaultDeviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36")).toBe("Chrome on Windows");
  });
});

describe("subscription events", () => {
  it("parses commands and replaced", () => {
    expect(parseSubscriptionEvent({ type: "command", command_id: "01J", command: "navigate", data: { path: "/" }, want_result: true }))
      .toEqual({ type: "command", command_id: "01J", command: "navigate", data: { path: "/" }, want_result: true });
    expect(parseSubscriptionEvent({ type: "command", command_id: "01J", command: "x" }))
      .toEqual({ type: "command", command_id: "01J", command: "x", data: {}, want_result: false });
    expect(parseSubscriptionEvent({ type: "replaced" })).toEqual({ type: "replaced" });
    expect(parseSubscriptionEvent({ type: "command" })).toBeUndefined();
    expect(parseSubscriptionEvent("nope")).toBeUndefined();
  });

  it("reads typed fields leniently", () => {
    expect(num({ a: "1.5" }, "a")).toBe(1.5);
    expect(num({ a: "x" }, "a")).toBeUndefined();
    expect(strList({ a: "k" }, "a")).toEqual(["k"]);
    expect(strList({ a: ["k", 1] }, "a")).toEqual(["k"]);
  });
});
