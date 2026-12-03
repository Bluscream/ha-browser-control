/**
 * Chromium: the service worker has no `getUserMedia`, so the camera lives in the (single) offscreen
 * document, which also reads the Battery API. This adapter forwards `CameraBackend` calls to it.
 */
import browser from "webextension-polyfill";
import type { CameraBackend } from "../lib/camera.js";
import { isCameraReply, type CameraOp, type CameraRequest } from "../lib/messages.js";
import { chromeApi } from "./browser-platform.js";

const OFFSCREEN_URL = "offscreen.html";

/** Creates the offscreen document unless it already exists (only one is allowed per extension). */
export async function ensureOffscreen(): Promise<boolean> {
  const offscreen = chromeApi("offscreen");
  if (offscreen === undefined) return false;
  const existing = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });
  if (existing.length > 0) return true;
  await offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: [offscreen.Reason.BATTERY_STATUS, offscreen.Reason.USER_MEDIA],
    justification: "Report battery level to Home Assistant, and send webcam frames when the user turned the webcam on",
  });
  return true;
}

export class OffscreenCamera implements CameraBackend {
  async granted(): Promise<boolean> {
    const reply = await this.call("granted");
    return reply.granted === true;
  }

  async start(): Promise<void> {
    await this.call("start");
  }

  async capture(): Promise<string> {
    const reply = await this.call("capture");
    if (reply.image === undefined) throw new Error("no frame");
    return reply.image;
  }

  async stop(): Promise<void> {
    // Nothing to release if the document is gone; don't create one just to stop.
    const existing = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });
    if (existing.length === 0) return;
    await this.call("stop");
  }

  private async call(op: CameraOp): Promise<{ granted?: boolean; image?: string }> {
    await ensureOffscreen();
    const request: CameraRequest = { kind: "camera", op };
    const reply: unknown = await browser.runtime.sendMessage(request);
    if (!isCameraReply(reply)) throw new Error("no answer from the offscreen document");
    if (!reply.ok) throw new Error(reply.error);
    return reply;
  }
}
