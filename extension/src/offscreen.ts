/**
 * Chrome offscreen document (reasons BATTERY_STATUS and USER_MEDIA): forwards battery level and
 * charging state, and owns the webcam for the background (§8.3) when the user enabled it.
 */
import browser from "webextension-polyfill";
import { LocalCamera } from "./lib/camera.js";
import { errorText, log } from "./lib/log.js";
import { isCameraRequest, type CameraReply, type CameraRequest, type ToBackground } from "./lib/messages.js";

async function watchBattery(): Promise<void> {
  const getBattery = navigator.getBattery?.bind(navigator);
  if (getBattery === undefined) return;
  const battery = await getBattery();
  const send = (): void => {
    const message: ToBackground = { kind: "battery", level: battery.level, charging: battery.charging };
    browser.runtime.sendMessage(message).catch((error: unknown) => {
      log.debug("battery report failed", errorText(error));
    });
  };
  battery.addEventListener("levelchange", send);
  battery.addEventListener("chargingchange", send);
  // The document lives as long as the extension; its listeners go with it.
  window.addEventListener("pagehide", () => {
    battery.removeEventListener("levelchange", send);
    battery.removeEventListener("chargingchange", send);
  }, { once: true });
  send();
}

const camera = new LocalCamera(document, navigator);

async function runCamera(request: CameraRequest): Promise<CameraReply> {
  switch (request.op) {
    case "granted":
      return { ok: true, granted: await camera.granted() };
    case "start":
      await camera.start();
      return { ok: true };
    case "capture":
      return { ok: true, image: await camera.capture() };
    case "stop":
      await camera.stop();
      return { ok: true };
  }
}

const onMessage = (message: unknown): Promise<CameraReply> | undefined => {
  if (!isCameraRequest(message)) return undefined;
  return runCamera(message).catch((error: unknown) => ({ ok: false, error: errorText(error) }));
};
browser.runtime.onMessage.addListener(onMessage);
window.addEventListener("pagehide", () => {
  browser.runtime.onMessage.removeListener(onMessage);
  camera.stop().catch((error: unknown) => {
    log.debug("camera release on close failed", errorText(error));
  });
}, { once: true });

watchBattery().catch((error: unknown) => {
  log.warn("battery API unavailable", errorText(error));
});
