import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageCommand } from "../src/lib/messages.js";
import type { JsonObject, StateUpdate } from "../src/lib/protocol.js";
import {
  broadcastScreen,
  dimOpacity,
  NO_SCREEN,
  SCREEN_KEY,
  ScreenController,
  screenViewForWindow,
  validScreensaverTimeout,
  type ScreenView,
} from "../src/lib/screen.js";
import { memoryArea, setup } from "./fakes.js";

interface Harness {
  area: ReturnType<typeof memoryArea>;
  screen: ScreenController;
  views: ScreenView[];
  reports: StateUpdate[];
  events: { event: string; data: JsonObject }[];
  deadlines: (number | undefined)[];
}

function harness(initial: Record<string, unknown> = {}): Harness {
  const area = memoryArea(initial);
  const views: ScreenView[] = [];
  const reports: StateUpdate[] = [];
  const events: Harness["events"] = [];
  const deadlines: (number | undefined)[] = [];
  const screen = new ScreenController(area, {
    apply: (view) => views.push(view),
    report: (update) => reports.push(update),
    event: (event, data) => events.push({ event, data }),
    deadline: (at) => deadlines.push(at),
    onError: (error) => {
      throw error;
    },
  });
  return { area, screen, views, reports, events, deadlines };
}

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

describe("screen light (§8.1)", () => {
  let h: Harness;
  beforeEach(async () => {
    vi.useFakeTimers();
    h = harness();
    await h.screen.restore();
  });
  afterEach(() => {
    h.screen.dispose();
    vi.useRealTimers();
  });

  it("maps brightness to the dimming opacity, never black while on", () => {
    expect(dimOpacity(255)).toBe(0);
    expect(dimOpacity(1)).toBeCloseTo((254 / 255) * 0.95);
    expect(dimOpacity(128)).toBeCloseTo((127 / 255) * 0.95);
    expect(dimOpacity(1)).toBeLessThan(1);
  });

  it("starts on at full brightness and reports both keys", () => {
    expect(h.views.at(-1)).toEqual({ off: false, opacity: 0 });
    expect(h.reports.at(-1)).toEqual({ screen_on: true, screen_brightness: 255, screensaver_active: false });
  });

  it("screen_on with brightness dims; screen_off blacks out and keeps the brightness", async () => {
    await h.screen.screenOn(51);
    expect(h.views.at(-1)).toEqual({ off: false, opacity: dimOpacity(51) });
    expect(h.reports.at(-1)).toEqual({ screen_on: true, screen_brightness: 51, screensaver_active: false });
    await h.screen.screenOff();
    expect(h.views.at(-1)).toEqual({ off: true, opacity: 1 });
    expect(h.reports.at(-1)).toEqual({ screen_on: false, screen_brightness: 51, screensaver_active: false });
    await h.screen.screenOn(undefined);
    expect(h.views.at(-1)).toEqual({ off: false, opacity: dimOpacity(51) });
  });

  it("input on the blackout asks HA instead of waking", async () => {
    await h.screen.screenOff();
    h.screen.wakeInput();
    expect(h.events).toEqual([{ event: "screen_wake_request", data: { screensaver: false } }]);
    expect(h.views.at(-1)).toEqual({ off: true, opacity: 1 });
  });

  it("input while on fires nothing", () => {
    h.screen.wakeInput();
    expect(h.events).toEqual([]);
  });

  it("persists to storage.local and restores on startup", async () => {
    await h.screen.screenOn(100);
    await h.screen.screenOff();
    expect(h.area.data[SCREEN_KEY]).toMatchObject({ on: false, brightness: 100 });
    const next = harness(h.area.data);
    await next.screen.restore();
    expect(next.views).toEqual([{ off: true, opacity: 1 }]);
    expect(next.reports).toEqual([{ screen_on: false, screen_brightness: 100, screensaver_active: false }]);
    next.screen.dispose();
  });

  it("ignores garbage in storage", async () => {
    const next = harness({ [SCREEN_KEY]: { on: "yes", brightness: 9999, timeout: 3 } });
    await next.screen.restore();
    expect(next.reports).toEqual([{ screen_on: true, screen_brightness: 255, screensaver_active: false }]);
  });
});

describe("screensaver (§8.2)", () => {
  let h: Harness;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    h = harness();
    await h.screen.restore();
  });
  afterEach(() => {
    h.screen.dispose();
    vi.useRealTimers();
  });

  it("validates the timeout range", () => {
    expect([0, 10, 86_400].every(validScreensaverTimeout)).toBe(true);
    expect([5, 9, 86_401, -1, 10.5].some(validScreensaverTimeout)).toBe(false);
  });

  it("blacks out after the timeout without activity; activity restarts the countdown", async () => {
    await h.screen.configureScreensaver(30, true);
    vi.advanceTimersByTime(20_000);
    h.screen.activity();
    vi.advanceTimersByTime(29_999);
    expect(h.screen.report().screensaver_active).toBe(false);
    vi.advanceTimersByTime(1);
    await flush();
    expect(h.views.at(-1)).toEqual({ off: true, opacity: 1 });
    expect(h.reports.at(-1)).toEqual({ screen_on: false, screen_brightness: 255, screensaver_active: true });
    expect(h.area.data[SCREEN_KEY]).toMatchObject({ saverActive: true, on: true });
  });

  it("hands its deadline to the alarm backup and clears it when it fires", async () => {
    await h.screen.configureScreensaver(10, true);
    expect(h.deadlines.at(-1)).toBe(1_000_000 + 10_000);
    vi.advanceTimersByTime(10_000);
    expect(h.deadlines.at(-1)).toBeUndefined();
  });

  it("wakes locally with wake_on_input and restores the previous brightness", async () => {
    await h.screen.screenOn(200);
    await h.screen.configureScreensaver(10, true);
    vi.advanceTimersByTime(10_000);
    h.screen.wakeInput();
    await flush();
    expect(h.events).toEqual([]);
    expect(h.views.at(-1)).toEqual({ off: false, opacity: dimOpacity(200) });
    expect(h.reports.at(-1)).toEqual({ screen_on: true, screen_brightness: 200, screensaver_active: false });
    // and counts down again
    vi.advanceTimersByTime(10_000);
    expect(h.screen.report().screensaver_active).toBe(true);
  });

  it("asks HA without wake_on_input", async () => {
    await h.screen.configureScreensaver(10, false);
    vi.advanceTimersByTime(10_000);
    h.screen.wakeInput();
    expect(h.events).toEqual([{ event: "screen_wake_request", data: { screensaver: true } }]);
    expect(h.screen.report().screensaver_active).toBe(true);
  });

  it("plain activity (pointer move) never wakes it", async () => {
    await h.screen.configureScreensaver(10, true);
    vi.advanceTimersByTime(10_000);
    h.screen.activity();
    expect(h.screen.report().screensaver_active).toBe(true);
  });

  it("HA screen_on always clears it", async () => {
    await h.screen.configureScreensaver(10, false);
    vi.advanceTimersByTime(10_000);
    await h.screen.screenOn(undefined);
    expect(h.reports.at(-1)).toEqual({ screen_on: true, screen_brightness: 255, screensaver_active: false });
  });

  it("does not start while HA has the screen off, and timeout 0 disables", async () => {
    await h.screen.configureScreensaver(10, true);
    await h.screen.screenOff();
    vi.advanceTimersByTime(10_000);
    expect(h.screen.report().screensaver_active).toBe(false);
    await h.screen.screenOn(undefined);
    await h.screen.configureScreensaver(0, true);
    vi.advanceTimersByTime(100_000);
    expect(h.screen.report().screensaver_active).toBe(false);
    expect(h.deadlines.at(-1)).toBeUndefined();
  });

  it("resumes at a surviving alarm deadline after a restart, and check() fires a missed one", async () => {
    await h.screen.configureScreensaver(60, true);
    h.screen.dispose();
    const next = harness(h.area.data);
    await next.screen.restore(1_000_000 + 5_000);
    vi.advanceTimersByTime(5_000);
    expect(next.screen.report().screensaver_active).toBe(true);
    next.screen.dispose();

    const late = harness(h.area.data);
    await late.screen.restore(1_000_000 + 60_000);
    late.screen.dispose(); // in-memory timer lost, as when the worker was stopped
    vi.setSystemTime(1_000_000 + 61_000);
    late.screen.check();
    expect(late.screen.report().screensaver_active).toBe(true);
  });
});

describe("screen in every tab", () => {
  it("broadcasts the view to every tab of every normal window", async () => {
    const { platform, pageCommands } = await setup(["https://a.example/", "https://b.example/", "https://c.example/"]);
    const view: ScreenView = { off: true, opacity: 1 };
    expect(await broadcastScreen(platform, view)).toBe(3);
    const expected: PageCommand = { kind: "page-command", command: "screen", data: { off: true, opacity: 1 } };
    expect(pageCommands.map((entry) => entry.tabId).sort()).toEqual([0, 1, 2]);
    expect(pageCommands.every((entry) => JSON.stringify(entry.command) === JSON.stringify(expected))).toBe(true);
  });

  it("skips tabs without a content script", async () => {
    const { platform } = await setup(["https://a.example/", "https://b.example/"]);
    platform.sendToPage.mockImplementationOnce(() => Promise.reject(new Error("no receiver")));
    expect(await broadcastScreen(platform, { off: false, opacity: 0.5 })).toBe(1);
  });

  it("gives a newly loaded tab in a normal window the current view, others none", async () => {
    const { platform } = await setup();
    const view: ScreenView = { off: false, opacity: 0.4 };
    expect(await screenViewForWindow(platform, 0, view)).toEqual(view);
    expect(await screenViewForWindow(platform, 77, view)).toEqual(NO_SCREEN);
    expect(await screenViewForWindow(platform, undefined, view)).toEqual(NO_SCREEN);
  });
});
