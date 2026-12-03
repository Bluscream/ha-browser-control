import browser from "webextension-polyfill";
import type { Status, ToBackground } from "../lib/messages.js";
import { byId, isStatus, renderStatus, showError } from "./dom.js";

const onError = showError(byId("error"), "Failed");

function show(status: Status): void {
  renderStatus(byId("status"), status);
  byId("browser-id").textContent = status.browserId;
  byId("ha-url").textContent = status.haUrl === "" ? "not set" : status.haUrl;
}

async function ask(message: ToBackground): Promise<void> {
  const reply: unknown = await browser.runtime.sendMessage(message);
  if (isStatus(reply)) show(reply);
}

byId("reconnect").addEventListener("click", () => {
  ask({ kind: "reconnect" }).catch(onError);
});
byId("options").addEventListener("click", () => {
  browser.runtime
    .openOptionsPage()
    .then(() => {
      window.close();
    })
    .catch(onError);
});

const poll = setInterval(() => {
  ask({ kind: "get-status" }).catch(onError);
}, 1000);
window.addEventListener("pagehide", () => {
  clearInterval(poll);
}, { once: true });
ask({ kind: "get-status" }).catch(onError);
