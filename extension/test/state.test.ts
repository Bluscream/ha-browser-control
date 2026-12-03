import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StateUpdate } from "../src/lib/protocol.js";
import { diffState, sameValue, StateReporter, UPDATE_INTERVAL_MS } from "../src/lib/state.js";

describe("diffState", () => {
  it("keeps only changed keys, comparing structurally", () => {
    const sent: StateUpdate = { path: "/a", width: 100, media: { state: "idle" }, tabs: [] };
    const next: StateUpdate = { path: "/a", width: 120, media: { state: "idle" }, tabs: [], darkMode: true };
    expect(diffState(sent, next)).toEqual({ width: 120, darkMode: true });
  });

  it("sameValue compares nested objects and arrays", () => {
    expect(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(sameValue({ a: [1] }, { a: [1, 2] })).toBe(false);
    expect(sameValue([], {})).toBe(false);
    expect(sameValue(null, {})).toBe(false);
  });
});

describe("StateReporter coalescing", () => {
  let sent: StateUpdate[];
  let reporter: StateReporter;

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    reporter = new StateReporter((data) => {
      sent.push(data);
      return Promise.resolve();
    }, () => undefined);
  });
  afterEach(() => {
    reporter.dispose();
    vi.useRealTimers();
  });

  it("sends nothing before connect, then the full state", async () => {
    reporter.set({ path: "/a" });
    reporter.set({ width: 10 });
    expect(sent).toEqual([]);
    await reporter.connected();
    expect(sent).toEqual([{ path: "/a", width: 10 }]);
  });

  it("coalesces bursts to at most 4 messages per second with only changed keys", async () => {
    await reporter.connected();
    for (let i = 0; i < 100; i++) {
      reporter.set({ width: i, path: "/same" });
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(UPDATE_INTERVAL_MS);
    // 1 s of updates → ≤ 4 per second (+ the trailing one)
    expect(sent.length).toBeLessThanOrEqual(6);
    expect(sent.at(-1)).toEqual({ width: 99 });
    expect(sent.slice(1).every((update) => !("path" in update) || update.path === "/same")).toBe(true);
  });

  it("does not resend unchanged values", async () => {
    reporter.set({ path: "/a" });
    await reporter.connected();
    reporter.set({ path: "/a" });
    await vi.advanceTimersByTimeAsync(UPDATE_INTERVAL_MS * 2);
    expect(sent).toEqual([{ path: "/a" }]);
  });

  it("re-sends the full state after a reconnect", async () => {
    reporter.set({ path: "/a", width: 1 });
    await reporter.connected();
    reporter.disconnected();
    reporter.set({ width: 2 });
    await vi.advanceTimersByTimeAsync(UPDATE_INTERVAL_MS * 2);
    expect(sent).toHaveLength(1);
    await reporter.connected();
    expect(sent[1]).toEqual({ path: "/a", width: 2 });
  });

  it("retries keys whose send failed", async () => {
    let fail = true;
    const attempts: StateUpdate[] = [];
    const flaky = new StateReporter((data) => {
      attempts.push(data);
      return fail ? Promise.reject(new Error("down")) : Promise.resolve();
    }, () => undefined);
    flaky.set({ path: "/x" });
    await expect(flaky.connected()).rejects.toThrow("down");
    fail = false;
    flaky.set({ width: 3 });
    await vi.advanceTimersByTimeAsync(UPDATE_INTERVAL_MS * 2);
    expect(attempts.at(-1)).toEqual({ path: "/x", width: 3 });
    flaky.dispose();
  });
});
