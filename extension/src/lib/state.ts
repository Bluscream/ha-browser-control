/**
 * State aggregation for `browser_control/update` (§3, §5): keeps the desired state, sends the full
 * state after each connect and afterwards only the keys whose value changed, coalesced to at most
 * one message per 250 ms (≤ 4/s).
 */
import { throttle } from "throttle-debounce";
import type { StateUpdate } from "./protocol.js";

export const UPDATE_INTERVAL_MS = 250;

export type SendUpdate = (data: StateUpdate) => Promise<void>;

/** Structural equality for JSON-like values. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left: Record<string, unknown> = { ...a };
  const right: Record<string, unknown> = { ...b };
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => key in right && sameValue(left[key], right[key]));
}

/** The keys of `next` whose value differs from `sent`. */
export function diffState(sent: StateUpdate, next: StateUpdate): StateUpdate {
  const changed: Record<string, unknown> = {};
  const before: Record<string, unknown> = { ...sent };
  for (const [key, value] of Object.entries(next)) {
    if (!(key in before) || !sameValue(before[key], value)) changed[key] = value;
  }
  return changed;
}

export class StateReporter {
  private desired: StateUpdate = {};
  private sent: StateUpdate = {};
  private online = false;
  private readonly scheduleFlush: throttle<() => void>;

  constructor(private readonly send: SendUpdate, onError: (error: unknown) => void) {
    this.scheduleFlush = throttle(UPDATE_INTERVAL_MS, () => {
      this.flush().catch(onError);
    });
  }

  /** Merge a partial state; changed keys go out on the next tick of the throttle. */
  set(patch: StateUpdate): void {
    this.desired = { ...this.desired, ...patch };
    if (this.online) this.scheduleFlush();
  }

  current(): StateUpdate {
    return this.desired;
  }

  /** After (re)connect: forget what HA had and send everything now. */
  async connected(): Promise<void> {
    this.online = true;
    this.sent = {};
    await this.flush();
  }

  disconnected(): void {
    this.online = false;
    this.scheduleFlush.cancel({ upcomingOnly: true });
  }

  /** Stops the throttle timer for good. */
  dispose(): void {
    this.online = false;
    this.scheduleFlush.cancel();
  }

  private async flush(): Promise<void> {
    if (!this.online) return;
    const changed = diffState(this.sent, this.desired);
    if (Object.keys(changed).length === 0) return;
    this.sent = { ...this.sent, ...changed };
    try {
      await this.send(changed);
    } catch (error) {
      // Unknown whether HA got it: drop these keys from `sent` so they go out again.
      const sent: Record<string, unknown> = { ...this.sent };
      for (const key of Object.keys(changed)) Reflect.deleteProperty(sent, key);
      this.sent = sent;
      throw error;
    }
  }
}
