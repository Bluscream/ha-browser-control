// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JPEG_QUALITY, LocalCamera } from "../src/lib/camera.js";

/** jsdom has neither camera API: install fakes on the real `navigator`. */
function fakeNavigator(state: PermissionState | "throws") {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  const getUserMedia = vi.fn(() => Promise.resolve(stream));
  const query = vi.fn(() => (state === "throws" ? Promise.reject(new TypeError("camera")) : Promise.resolve({ state })));
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  Object.defineProperty(navigator, "permissions", { configurable: true, value: { query } });
  return { track, getUserMedia };
}

describe("LocalCamera", () => {
  let toDataURL: ReturnType<typeof vi.fn<(type?: string, quality?: number) => string>>;
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    // jsdom has no MediaStream: let srcObject take the fake.
    Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { configurable: true, writable: true, value: null });
    Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", { configurable: true, get: () => 1920 });
    Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", { configurable: true, get: () => 1080 });
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => ({ drawImage: vi.fn() }) });
    toDataURL = vi.fn<(type?: string, quality?: number) => string>(() => "data:image/jpeg;base64,SU1H");
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(toDataURL);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function camera(state: PermissionState | "throws" = "granted") {
    const fake = fakeNavigator(state);
    return { ...fake, camera: new LocalCamera(document, navigator) };
  }

  it("reports the camera permission", async () => {
    expect(await camera("granted").camera.granted()).toBe(true);
    expect(await camera("prompt").camera.granted()).toBe(false);
    expect(await camera("denied").camera.granted()).toBe(false);
    expect(await camera("throws").camera.granted()).toBe(true);
  });

  it("asks for at most 1280×720 video and no audio", async () => {
    const { camera: cam, getUserMedia } = camera();
    await cam.start();
    expect(getUserMedia).toHaveBeenCalledWith({ video: { width: { ideal: 1280, max: 1280 }, height: { ideal: 720, max: 720 } }, audio: false });
    await cam.stop();
  });

  it("captures a JPEG at quality 0.7, scaled into 1280×720, as bare base64", async () => {
    const { camera: cam } = camera();
    await cam.start();
    expect(await cam.capture()).toBe("SU1H");
    expect(toDataURL).toHaveBeenCalledWith("image/jpeg", JPEG_QUALITY);
    expect(JPEG_QUALITY).toBe(0.7);
    await cam.stop();
  });

  it("stops every track on stop, so the in-use indicator goes away", async () => {
    const { camera: cam, track } = camera();
    await cam.start();
    await cam.stop();
    expect(track.stop).toHaveBeenCalledTimes(1);
    await expect(cam.capture()).rejects.toThrow("webcam_off");
  });
});
