import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIVITY_COOLDOWN_MS, ActivityTracker } from "../src/lib/activity.js";
import type { StateUpdate } from "../src/lib/protocol.js";

describe("ActivityTracker", () => {
  let updates: StateUpdate[];
  let events: string[];
  let tracker: ActivityTracker;
  beforeEach(() => {
    vi.useFakeTimers();
    updates = [];
    events = [];
    tracker = new ActivityTracker((u) => updates.push(u), (t) => events.push(t));
  });
  afterEach(() => {
    tracker.dispose();
    vi.useRealTimers();
  });

  it("goes true on input and false 15 s after the last input", () => {
    tracker.trigger("userInteraction");
    vi.advanceTimersByTime(ACTIVITY_COOLDOWN_MS - 1000);
    tracker.trigger("userInteraction");
    vi.advanceTimersByTime(ACTIVITY_COOLDOWN_MS - 1);
    expect(updates).toEqual([{ activity: true, activityType: "userInteraction" }]);
    vi.advanceTimersByTime(1);
    expect(updates).toEqual([{ activity: true, activityType: "userInteraction" }, { activity: false, activityType: "none" }]);
    expect(events).toEqual(["userInteraction"]);
    expect(ACTIVITY_COOLDOWN_MS).toBe(15_000);
  });
});
