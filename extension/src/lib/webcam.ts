/**
 * §8.3 webcam: capturing only while the user allowed it (options toggle + granted permission) and
 * HA's switch is on; frames every `interval` seconds; the camera is released whenever either
 * condition goes away. HA's switch and interval persist in `storage.local`; frames never do.
 */
import { FRAME_MIME, type CameraBackend } from "./camera.js";
import { errorText, type Logger } from "./log.js";
import { CommandError, type StateUpdate } from "./protocol.js";
import type { KeyValueArea } from "./settings.js";

export const WEBCAM_KEY = "webcam";
export const DEFAULT_INTERVAL_S = 5;
export const MIN_INTERVAL_S = 1;
export const MAX_INTERVAL_S = 60;

export interface WebcamHooks {
  sendFrame: (image: string) => Promise<void>;
  report: (update: StateUpdate) => void;
}

/** §8.3 capability gate: enabled in the options **and** the camera permission granted. */
export async function webcamAllowed(enabledInOptions: boolean, camera: Pick<CameraBackend, "granted">): Promise<boolean> {
  if (!enabledInOptions) return false;
  return camera.granted().catch(() => false);
}

export class WebcamController {
  private allowed = false;
  private enabled = false;
  private interval = DEFAULT_INTERVAL_S;
  private running = false;
  private runningInterval = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly area: KeyValueArea,
    private readonly camera: CameraBackend,
    private readonly hooks: WebcamHooks,
    private readonly log: Logger,
  ) {}

  /** Loads HA's last switch and interval; capturing still waits for `setAllowed(true)`. */
  async restore(): Promise<void> {
    const stored = (await this.area.get(WEBCAM_KEY))[WEBCAM_KEY];
    if (typeof stored === "object" && stored !== null) {
      const raw: Record<string, unknown> = { ...stored };
      if (typeof raw.enabled === "boolean") this.enabled = raw.enabled;
      if (typeof raw.interval === "number" && raw.interval >= MIN_INTERVAL_S && raw.interval <= MAX_INTERVAL_S) this.interval = raw.interval;
    }
    this.hooks.report({ webcam_on: false });
  }

  /** Whether the camera may be used at all: the capability check (§7). */
  granted(): Promise<boolean> {
    return this.camera.granted();
  }

  isRunning(): boolean {
    return this.running;
  }

  setAllowed(allowed: boolean): Promise<void> {
    this.allowed = allowed;
    return this.reconcile();
  }

  async configure(interval: number | undefined, enabled: boolean | undefined): Promise<void> {
    if (interval !== undefined) this.interval = interval;
    if (enabled !== undefined) this.enabled = enabled;
    await this.area.set({ [WEBCAM_KEY]: { enabled: this.enabled, interval: this.interval } });
    await this.reconcile();
  }

  /** `webcam_snapshot`: a frame from the running camera; never turns it on by itself. */
  async snapshot(): Promise<{ image: string; mime: string }> {
    await this.chain;
    if (!this.allowed) throw new CommandError("webcam_disabled", "the webcam is off in the extension options");
    if (!this.running) throw new CommandError("webcam_off", "the webcam switch is off");
    return { image: await this.camera.capture(), mime: FRAME_MIME };
  }

  /** Releases the camera and the timer for good (worker suspending). */
  dispose(): Promise<void> {
    this.allowed = false;
    return this.reconcile();
  }

  /** Serialised: start/stop never interleave. */
  private reconcile(): Promise<void> {
    this.chain = this.chain.then(() => this.apply()).catch((error: unknown) => {
      this.log.warn("webcam update failed", errorText(error));
    });
    return this.chain;
  }

  private async apply(): Promise<void> {
    const want = this.allowed && this.enabled;
    if (!want) {
      if (this.running) await this.halt();
      return;
    }
    if (!this.running) {
      try {
        await this.camera.start();
      } catch (error) {
        this.hooks.report({ webcam_on: false });
        throw error;
      }
      this.running = true;
      this.hooks.report({ webcam_on: true });
      this.tick();
    }
    if (this.runningInterval !== this.interval) {
      if (this.timer !== undefined) clearInterval(this.timer);
      this.runningInterval = this.interval;
      this.timer = setInterval(() => {
        this.tick();
      }, this.interval * 1000);
    }
  }

  private async halt(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.runningInterval = 0;
    this.running = false;
    this.hooks.report({ webcam_on: false });
    await this.camera.stop();
  }

  private tick(): void {
    if (this.busy || !this.running) return;
    this.busy = true;
    this.camera
      .capture()
      .then((image) => this.hooks.sendFrame(image))
      .catch((error: unknown) => {
        this.log.debug("webcam frame not sent", errorText(error));
      })
      .finally(() => {
        this.busy = false;
      });
  }
}
