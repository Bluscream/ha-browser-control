/**
 * §8.3 camera access inside a document (Chromium's offscreen document, Firefox's background page):
 * `getUserMedia` into a detached `<video>`, JPEG frames from a canvas, and a full release on stop
 * so the browser's camera-in-use indicator goes away.
 */
export const MAX_WIDTH = 1280;
export const MAX_HEIGHT = 720;
export const JPEG_QUALITY = 0.7;
export const FRAME_MIME = "image/jpeg";

/** What the webcam controller needs from wherever the camera lives. */
export interface CameraBackend {
  /**
   * Camera permission of the extension's origin. Where the browser can't be asked, true: the
   * options page only enables the webcam after a successful `getUserMedia`.
   */
  granted(): Promise<boolean>;
  start(): Promise<void>;
  /** One JPEG frame, base64 without the `data:` prefix. */
  capture(): Promise<string>;
  stop(): Promise<void>;
}

/** Fit `width`×`height` into 1280×720 without upscaling. */
export function fitFrame(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export class LocalCamera implements CameraBackend {
  private stream: MediaStream | undefined;
  private video: HTMLVideoElement | undefined;

  constructor(private readonly doc: Document, private readonly nav: Navigator) {}

  async granted(): Promise<boolean> {
    try {
      return (await this.nav.permissions.query({ name: "camera" })).state === "granted";
    } catch {
      // "camera" not queryable here; a revoked permission still shows on start (NotAllowedError).
      return true;
    }
  }

  async start(): Promise<void> {
    if (this.stream !== undefined) return;
    const devices = this.nav.mediaDevices as MediaDevices | undefined;
    if (devices === undefined) throw new Error("camera API unavailable");
    const stream = await devices.getUserMedia({
      video: { width: { ideal: MAX_WIDTH, max: MAX_WIDTH }, height: { ideal: MAX_HEIGHT, max: MAX_HEIGHT } },
      audio: false,
    });
    const video = this.doc.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    this.stream = stream;
    this.video = video;
    try {
      await video.play();
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  capture(): Promise<string> {
    const video = this.video;
    if (video === undefined) return Promise.reject(new Error("webcam_off"));
    if (video.videoWidth === 0 || video.videoHeight === 0) return Promise.reject(new Error("webcam_not_ready"));
    const size = fitFrame(video.videoWidth, video.videoHeight);
    const canvas = this.doc.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (context === null) return Promise.reject(new Error("no 2d canvas"));
    context.drawImage(video, 0, 0, size.width, size.height);
    const url = canvas.toDataURL(FRAME_MIME, JPEG_QUALITY);
    const comma = url.indexOf(",");
    return Promise.resolve(comma < 0 ? url : url.slice(comma + 1));
  }

  stop(): Promise<void> {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    if (this.video !== undefined) {
      this.video.pause();
      this.video.srcObject = null;
    }
    this.stream = undefined;
    this.video = undefined;
    return Promise.resolve();
  }
}
