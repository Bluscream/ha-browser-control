import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fitFrame, type CameraBackend } from "../src/lib/camera.js";
import { CommandError, type StateUpdate } from "../src/lib/protocol.js";
import { DEFAULT_SETTINGS } from "../src/lib/settings.js";
import { DEFAULT_INTERVAL_S, WEBCAM_KEY, WebcamController, webcamAllowed } from "../src/lib/webcam.js";
import { memoryArea, silentLog } from "./fakes.js";

function fakeCamera(granted = true) {
  let frame = 0;
  return {
    granted: vi.fn(() => Promise.resolve(granted)),
    start: vi.fn(() => Promise.resolve()),
    capture: vi.fn(() => {
      frame += 1;
      return Promise.resolve(`frame${String(frame)}`);
    }),
    stop: vi.fn(() => Promise.resolve()),
  } satisfies CameraBackend;
}

describe("webcam gating (§8.3)", () => {
  it("is off by default in the options", () => {
    expect(DEFAULT_SETTINGS.webcam).toBe(false);
  });

  it("advertises the capability only when enabled and granted", async () => {
    expect(await webcamAllowed(false, fakeCamera(true))).toBe(false);
    expect(await webcamAllowed(true, fakeCamera(false))).toBe(false);
    expect(await webcamAllowed(true, fakeCamera(true))).toBe(true);
    const broken = fakeCamera(true);
    broken.granted.mockRejectedValueOnce(new Error("no offscreen"));
    expect(await webcamAllowed(true, broken)).toBe(false);
  });

  it("does not ask for the permission when disabled", async () => {
    const camera = fakeCamera();
    await webcamAllowed(false, camera);
    expect(camera.granted).not.toHaveBeenCalled();
  });

  it("fits frames into 1280×720 without upscaling", () => {
    expect(fitFrame(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(fitFrame(640, 480)).toEqual({ width: 640, height: 480 });
    expect(fitFrame(1440, 1080)).toEqual({ width: 960, height: 720 });
  });
});

describe("WebcamController", () => {
  let camera: ReturnType<typeof fakeCamera>;
  let frames: string[];
  let reports: StateUpdate[];
  let area: ReturnType<typeof memoryArea>;
  let webcam: WebcamController;

  beforeEach(async () => {
    vi.useFakeTimers();
    camera = fakeCamera();
    frames = [];
    reports = [];
    area = memoryArea();
    webcam = new WebcamController(area, camera, {
      sendFrame: (image) => {
        frames.push(image);
        return Promise.resolve();
      },
      report: (update) => reports.push(update),
    }, silentLog);
    await webcam.restore();
  });
  afterEach(async () => {
    await webcam.dispose();
    vi.useRealTimers();
  });

  it("never opens the camera until both the user and HA turned it on", async () => {
    await webcam.configure(2, true);
    expect(camera.start).not.toHaveBeenCalled();
    await webcam.configure(undefined, false);
    await webcam.setAllowed(true);
    expect(camera.start).not.toHaveBeenCalled();
    expect(reports).toEqual([{ webcam_on: false }]);
  });

  it("sends a frame right away and then every interval", async () => {
    await webcam.setAllowed(true);
    await webcam.configure(2, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(frames).toEqual(["frame1"]);
    expect(reports.at(-1)).toEqual({ webcam_on: true });
    await vi.advanceTimersByTimeAsync(1999);
    expect(frames).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(frames).toEqual(["frame1", "frame2"]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(frames).toHaveLength(4);
  });

  it("uses the default interval and applies a new one", async () => {
    await webcam.setAllowed(true);
    await webcam.configure(undefined, true);
    await vi.advanceTimersByTimeAsync(DEFAULT_INTERVAL_S * 1000);
    expect(frames).toHaveLength(2);
    await webcam.configure(1, undefined);
    await vi.advanceTimersByTimeAsync(3000);
    expect(frames).toHaveLength(5);
    expect(camera.start).toHaveBeenCalledTimes(1);
  });

  it("releases the camera when HA turns it off or the user disallows it", async () => {
    await webcam.setAllowed(true);
    await webcam.configure(1, true);
    await webcam.configure(undefined, false);
    expect(camera.stop).toHaveBeenCalledTimes(1);
    expect(reports.at(-1)).toEqual({ webcam_on: false });
    const sent = frames.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(frames).toHaveLength(sent);

    await webcam.configure(undefined, true);
    await webcam.setAllowed(false);
    expect(camera.stop).toHaveBeenCalledTimes(2);
    expect(webcam.isRunning()).toBe(false);
  });

  it("answers webcam_snapshot with {image, mime} only while capturing", async () => {
    await expect(webcam.snapshot()).rejects.toEqual(new CommandError("webcam_disabled", "the webcam is off in the extension options"));
    await webcam.setAllowed(true);
    await expect(webcam.snapshot()).rejects.toBeInstanceOf(CommandError);
    expect(camera.start).not.toHaveBeenCalled();
    await webcam.configure(5, true);
    const shot = await webcam.snapshot();
    expect(shot).toEqual({ image: expect.stringMatching(/^frame\d+$/) as unknown, mime: "image/jpeg" });
  });

  it("persists HA's switch and interval and restores them", async () => {
    await webcam.configure(7, true);
    expect(area.data[WEBCAM_KEY]).toEqual({ enabled: true, interval: 7 });
    const again = new WebcamController(area, camera, { sendFrame: () => Promise.resolve(), report: () => undefined }, silentLog);
    await again.restore();
    await again.setAllowed(true);
    expect(again.isRunning()).toBe(true);
    await again.dispose();
    expect(again.isRunning()).toBe(false);
  });

  it("reports off when the camera cannot start", async () => {
    camera.start.mockRejectedValueOnce(new Error("NotAllowedError"));
    await webcam.setAllowed(true);
    await webcam.configure(5, true);
    expect(webcam.isRunning()).toBe(false);
    expect(reports.at(-1)).toEqual({ webcam_on: false });
  });
});
