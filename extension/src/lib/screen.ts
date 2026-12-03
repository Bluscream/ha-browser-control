/**
 * §8.1 screen light and §8.2 screensaver: one controller in the background owns the screen state,
 * the single screensaver timer and persistence; every tab only renders the `ScreenView` it is sent.
 */
import type { PageCommand } from "./messages.js";
import type { Platform } from "./platform.js";
import type { JsonObject, StateUpdate } from "./protocol.js";
import type { KeyValueArea } from "./settings.js";

export const SCREEN_KEY = "screen";
export const MAX_DIM_OPACITY = 0.95;
export const SCREENSAVER_MIN_S = 10;
export const SCREENSAVER_MAX_S = 86_400;

/** What each tab's shade shows: `off` = blackout that swallows input; else a dimming layer. */
export interface ScreenView {
  off: boolean;
  opacity: number;
}

export function isScreenView(value: unknown): value is ScreenView {
  return typeof value === "object" && value !== null && "off" in value && "opacity" in value
    && typeof value.off === "boolean" && typeof value.opacity === "number";
}

/** §8.1: `(255 - brightness) / 255 * 0.95`, never fully black while on. */
export function dimOpacity(brightness: number): number {
  return ((255 - brightness) / 255) * MAX_DIM_OPACITY;
}

export function clampBrightness(value: number): number {
  return Math.min(255, Math.max(1, Math.round(value)));
}

/** 0 disables; otherwise 10–86400 s (§8.2). */
export function validScreensaverTimeout(value: number): boolean {
  return value === 0 || (Number.isInteger(value) && value >= SCREENSAVER_MIN_S && value <= SCREENSAVER_MAX_S);
}

interface Persisted {
  on: boolean;
  brightness: number;
  timeout: number;
  wakeOnInput: boolean;
  saverActive: boolean;
}

const DEFAULTS: Persisted = { on: true, brightness: 255, timeout: 0, wakeOnInput: true, saverActive: false };

function parse(stored: unknown): Persisted {
  if (typeof stored !== "object" || stored === null) return { ...DEFAULTS };
  const raw: Record<string, unknown> = { ...stored };
  const flag = (key: keyof Persisted, fallback: boolean): boolean => (typeof raw[key] === "boolean" ? raw[key] : fallback);
  const brightness = typeof raw.brightness === "number" && Number.isFinite(raw.brightness) ? clampBrightness(raw.brightness) : DEFAULTS.brightness;
  const timeout = typeof raw.timeout === "number" && validScreensaverTimeout(raw.timeout) ? raw.timeout : DEFAULTS.timeout;
  return {
    on: flag("on", DEFAULTS.on),
    brightness,
    timeout,
    wakeOnInput: flag("wakeOnInput", DEFAULTS.wakeOnInput),
    saverActive: flag("saverActive", DEFAULTS.saverActive),
  };
}

export interface ScreenHooks {
  /** Push the view to every tab. */
  apply: (view: ScreenView) => void;
  report: (update: StateUpdate) => void;
  event: (event: "screen_wake_request", data: JsonObject) => void;
  /**
   * The screensaver deadline (epoch ms) or `undefined` when none is pending. The background backs
   * it with an alarm so a stopped worker is woken; the in-memory timer here does the precise work.
   */
  deadline: (at: number | undefined) => void;
  onError: (error: unknown) => void;
}

export class ScreenController {
  private state: Persisted = { ...DEFAULTS };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private due: number | undefined;

  constructor(
    private readonly area: KeyValueArea,
    private readonly hooks: ScreenHooks,
    private readonly now: () => number = Date.now,
  ) {}

  /** Startup: reload the persisted state, re-apply it and resume the timer (at `deadline` if an alarm survived). */
  async restore(deadline?: number): Promise<void> {
    this.state = parse((await this.area.get(SCREEN_KEY))[SCREEN_KEY]);
    this.publish();
    this.arm(deadline);
  }

  view(): ScreenView {
    if (this.blackedOut()) return { off: true, opacity: 1 };
    return { off: false, opacity: dimOpacity(this.state.brightness) };
  }

  /** §5 keys; `screen_on` is false while the screensaver blacks out (§8.2). */
  report(): StateUpdate {
    return { screen_on: !this.blackedOut(), screen_brightness: this.state.brightness, screensaver_active: this.state.saverActive };
  }

  /** HA `screen_on`: always clears the screensaver. */
  async screenOn(brightness: number | undefined): Promise<void> {
    this.state = { ...this.state, on: true, saverActive: false, ...(brightness === undefined ? {} : { brightness: clampBrightness(brightness) }) };
    await this.commit();
    this.arm();
  }

  async screenOff(): Promise<void> {
    this.state = { ...this.state, on: false };
    await this.commit();
  }

  async configureScreensaver(timeout: number, wakeOnInput: boolean): Promise<void> {
    const disabling = timeout === 0;
    this.state = { ...this.state, timeout, wakeOnInput, saverActive: disabling ? false : this.state.saverActive };
    await this.commit();
    this.arm();
  }

  /** Any input in any tab (the activity sensor's events): restarts the countdown, never wakes. */
  activity(): void {
    if (!this.state.saverActive) this.arm();
  }

  /** Pointer down / key press on the blackout (§8.1 waking). */
  wakeInput(): void {
    if (!this.blackedOut()) return;
    if (this.state.saverActive && this.state.wakeOnInput) {
      this.state = { ...this.state, saverActive: false };
      this.commit().catch(this.hooks.onError);
      this.arm();
      if (!this.blackedOut()) return;
    }
    this.hooks.event("screen_wake_request", { screensaver: this.state.saverActive });
  }

  /** Alarm backup: the worker may have slept through the in-memory timer. */
  check(): void {
    if (this.due !== undefined && this.now() >= this.due) this.fire();
  }

  dispose(): void {
    this.clearTimer();
  }

  private blackedOut(): boolean {
    return !this.state.on || this.state.saverActive;
  }

  private publish(): void {
    this.hooks.apply(this.view());
    this.hooks.report(this.report());
  }

  private async commit(): Promise<void> {
    this.publish();
    await this.area.set({ [SCREEN_KEY]: { ...this.state } });
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** (Re)starts the single countdown, or stops it when the screensaver is off or already active. */
  private arm(deadline?: number): void {
    this.clearTimer();
    if (this.state.timeout === 0 || this.state.saverActive) {
      this.due = undefined;
      this.hooks.deadline(undefined);
      return;
    }
    const at = deadline ?? this.now() + this.state.timeout * 1000;
    this.due = at;
    this.hooks.deadline(at);
    this.timer = setTimeout(() => {
      this.fire();
    }, Math.max(0, at - this.now()));
  }

  private fire(): void {
    this.clearTimer();
    this.due = undefined;
    this.hooks.deadline(undefined);
    // Already dark because HA turned the screen off: nothing to save; the next input re-arms.
    if (!this.state.on || this.state.saverActive || this.state.timeout === 0) return;
    this.state = { ...this.state, saverActive: true };
    this.commit().catch(this.hooks.onError);
  }
}

/** The layer a tab outside a normal window (popup, devtools, app window) gets: none. */
export const NO_SCREEN: ScreenView = { off: false, opacity: 0 };

type TabAccess = Pick<Platform, "allWindows" | "allTabs" | "sendToPage">;

async function normalWindowIds(platform: TabAccess): Promise<Set<number | undefined>> {
  return new Set((await platform.allWindows()).map((window) => window.id));
}

/** Sends the view to every tab of every normal window; returns how many tabs applied it. */
export async function broadcastScreen(platform: TabAccess, view: ScreenView): Promise<number> {
  const normal = await normalWindowIds(platform);
  const command: PageCommand = { kind: "page-command", command: "screen", data: { ...view } };
  const ids = (await platform.allTabs()).flatMap((tab) => (tab.id !== undefined && normal.has(tab.windowId) ? [tab.id] : []));
  // Tabs without a content script (browser pages, stores) can't be covered and are skipped.
  const results = await Promise.allSettled(ids.map((id) => platform.sendToPage(id, command)));
  return results.filter((result) => result.status === "fulfilled" && result.value.ok).length;
}

/** What a content script that just loaded in `windowId` should show. */
export async function screenViewForWindow(platform: TabAccess, windowId: number | undefined, view: ScreenView): Promise<ScreenView> {
  return (await normalWindowIds(platform)).has(windowId) ? view : NO_SCREEN;
}
