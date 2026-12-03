/** Chrome offscreen document (reason BATTERY_STATUS): forwards battery level and charging state. */
import browser from "webextension-polyfill";
import { errorText, log } from "./lib/log.js";
import type { ToBackground } from "./lib/messages.js";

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

watchBattery().catch((error: unknown) => {
  log.warn("battery API unavailable", errorText(error));
});
