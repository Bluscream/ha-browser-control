/** Browser Mod's activity sensor (§5): true on input in any tab, false after 15 s without input. */
import type { StateUpdate } from "./protocol.js";

export const ACTIVITY_COOLDOWN_MS = 15_000;

export class ActivityTracker {
  private active = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly report: (update: StateUpdate) => void, private readonly onActivity: (activityType: string) => void) {}

  initial(): StateUpdate {
    return { activity: false, activityType: "none" };
  }

  trigger(activityType: string): void {
    if (!this.active) {
      this.report({ activity: true, activityType });
      this.onActivity(activityType);
    }
    this.active = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.reset();
    }, ACTIVITY_COOLDOWN_MS);
  }

  reset(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.active) this.report({ activity: false, activityType: "none" });
    this.active = false;
  }

  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
