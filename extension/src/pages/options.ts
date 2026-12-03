import browser from "webextension-polyfill";
import { authorizeUrl, codeFromRedirect, exchangeCode, oauthClientId } from "../lib/auth.js";
import { javascriptPermissionOrigins, normaliseOrigin } from "../lib/javascript.js";
import type { ToBackground } from "../lib/messages.js";
import { isValidBrowserId } from "../lib/protocol.js";
import { defaultDeviceName, normaliseHaUrl, SettingsStore } from "../lib/settings.js";
import { byId, inputById, isStatus, renderStatus, showError, textAreaById } from "./dom.js";

const store = new SettingsStore(browser.storage.local, () => defaultDeviceName(navigator.userAgent));
const statusEl = byId("status");
const haUrl = inputById("ha-url");
const token = inputById("token");
const browserId = inputById("browser-id");
const name = inputById("name");
const reportTabs = inputById("report-tabs");
const systemNotifications = inputById("system-notifications");
const allowJs = inputById("allow-js");
const jsOrigins = textAreaById("js-origins");
const webcam = inputById("webcam");

function done(target: HTMLElement, text: string): void {
  target.textContent = text;
  target.className = "ok";
}

async function load(): Promise<void> {
  const settings = await store.load();
  haUrl.value = settings.haUrl;
  token.value = settings.token;
  browserId.value = settings.browserId;
  name.value = settings.name;
  reportTabs.checked = settings.reportTabDetails;
  systemNotifications.checked = settings.systemNotifications;
  allowJs.checked = settings.allowJavascript;
  jsOrigins.value = settings.javascriptOrigins.join("\n");
  webcam.checked = settings.webcam;
}

async function refreshStatus(): Promise<void> {
  const message: ToBackground = { kind: "get-status" };
  const status: unknown = await browser.runtime.sendMessage(message);
  if (isStatus(status)) renderStatus(statusEl, status);
}

/** Validates the URL and asks for its host permission. Must run first in a click handler. */
function requestHaAccess(): { url: string; granted: Promise<boolean> } {
  const url = normaliseHaUrl(haUrl.value);
  if (url === "") throw new Error("Enter the Home Assistant URL first");
  return { url, granted: browser.permissions.request({ origins: [`${new URL(url).origin}/*`] }) };
}

const connectionResult = byId("connection-result");
byId("save-connection").addEventListener("click", () => {
  const onError = showError(connectionResult, "Not saved");
  try {
    const { url, granted } = requestHaAccess();
    granted
      .then(async (ok) => {
        if (!ok) throw new Error("access to the Home Assistant address was refused");
        await store.update({ haUrl: url, token: token.value.trim() });
        done(connectionResult, "Saved; connecting…");
      })
      .catch(onError);
  } catch (error) {
    onError(error);
  }
});

byId("sign-in").addEventListener("click", () => {
  const onError = showError(connectionResult, "Sign-in failed");
  try {
    const { url, granted } = requestHaAccess();
    const redirect = browser.identity.getRedirectURL();
    const state = crypto.randomUUID();
    granted
      .then(async (ok) => {
        if (!ok) throw new Error("access to the Home Assistant address was refused");
        const response = await browser.identity.launchWebAuthFlow({ url: authorizeUrl(url, redirect, state), interactive: true });
        const tokens = await exchangeCode(url, oauthClientId(redirect), codeFromRedirect(response, state));
        await store.saveOAuth(tokens);
        await store.update({ haUrl: url });
        done(connectionResult, "Signed in; connecting…");
      })
      .catch(onError);
  } catch (error) {
    onError(error);
  }
});

byId("sign-out").addEventListener("click", () => {
  store
    .saveOAuth(undefined)
    .then(() => {
      done(connectionResult, "Sign-in forgotten.");
    })
    .catch(showError(connectionResult, "Could not forget the sign-in"));
});

const identityResult = byId("identity-result");
byId("save-identity").addEventListener("click", () => {
  const onError = showError(identityResult, "Not saved");
  const nextId = browserId.value.trim();
  if (!isValidBrowserId(nextId)) {
    onError(new Error("use 1–64 lowercase letters, digits or _"));
    return;
  }
  const message: ToBackground = { kind: "change-browser-id", browserId: nextId };
  // The id moves first (HA moves the device while still connected), then the name is stored.
  browser.runtime
    .sendMessage(message)
    .then(async (reply: unknown) => {
      if (typeof reply === "object" && reply !== null && "error" in reply && typeof reply.error === "string") throw new Error(reply.error);
      await store.update({ name: name.value.trim() });
      done(identityResult, "Saved.");
    })
    .catch(onError);
});

const featuresResult = byId("features-result");
byId("save-features").addEventListener("click", () => {
  const onError = showError(featuresResult, "Not saved");
  const lines = jsOrigins.value.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const bad = lines.find((line) => normaliseOrigin(line) === undefined);
  if (bad !== undefined) {
    onError(new Error(`not an http(s) origin: ${bad}`));
    return;
  }
  // Ask before any await so the browser still sees the click.
  const granted = allowJs.checked ? browser.permissions.request({ origins: javascriptPermissionOrigins(lines) }) : Promise.resolve(true);
  granted
    .then(async (ok) => {
      await store.update({
        reportTabDetails: reportTabs.checked,
        systemNotifications: systemNotifications.checked,
        allowJavascript: allowJs.checked,
        javascriptOrigins: lines,
      });
      done(featuresResult, ok ? "Saved." : "Saved, but site access was refused: JavaScript only works through user scripts.");
    })
    .catch(onError);
});

byId("grant-all").addEventListener("click", () => {
  browser.permissions
    .request({ origins: ["<all_urls>"] })
    .then((ok) => {
      done(featuresResult, ok ? "Access to all sites granted." : "Access refused.");
    })
    .catch(showError(featuresResult, "Request failed"));
});

/**
 * §8.3: the prompt has to come from a visible extension page; once granted for the extension's
 * origin, the offscreen document (Chromium) or background page (Firefox) can open the camera.
 * The stream here is only the permission probe and is released right away.
 */
async function grantCamera(): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  for (const track of stream.getTracks()) track.stop();
}

const webcamResult = byId("webcam-result");
webcam.addEventListener("change", () => {
  const onError = (error: unknown): void => {
    webcam.checked = false;
    store
      .update({ webcam: false })
      .catch(showError(webcamResult, "Could not store the setting"))
      .finally(() => {
        showError(webcamResult, "Camera not enabled")(error);
      });
  };
  if (!webcam.checked) {
    store
      .update({ webcam: false })
      .then(() => {
        done(webcamResult, "Webcam off; the camera is released.");
      })
      .catch(onError);
    return;
  }
  grantCamera()
    .then(async () => {
      await store.update({ webcam: true });
      done(webcamResult, "Camera access granted. Home Assistant's Webcam switch now controls it.");
    })
    .catch(onError);
});

const onStatusError = showError(statusEl, "Background unreachable");
const poll = setInterval(() => {
  refreshStatus().catch(onStatusError);
}, 2000);
window.addEventListener("pagehide", () => {
  clearInterval(poll);
}, { once: true });
load().catch(showError(connectionResult, "Could not load the settings"));
refreshStatus().catch(onStatusError);
