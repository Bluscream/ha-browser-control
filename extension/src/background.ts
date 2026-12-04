/**
 * Background (Chrome service worker / Firefox event page): owns the single HA connection, the
 * state aggregation and command dispatch. Listeners are registered synchronously at the top level
 * so a woken worker receives the event that woke it.
 */
import { createConnection, ERR_INVALID_AUTH, getUser, type Connection } from "home-assistant-js-websocket";
import { debounce } from "throttle-debounce";
import browser from "webextension-polyfill";
import { ActivityTracker } from "./lib/activity.js";
import { FRAME_MIME, LocalCamera } from "./lib/camera.js";
import { buildAuth } from "./lib/auth.js";
import { CommandDispatcher } from "./lib/commands.js";
import { HaClient, type HaConnection, type Identity } from "./lib/ha-client.js";
import { errorText, log } from "./lib/log.js";
import { isToBackground, type ConnectionPhase, type Status, type ToBackground } from "./lib/messages.js";
import { isValidBrowserId, type Capability, type JsonObject } from "./lib/protocol.js";
import { CommandRunner } from "./lib/runner.js";
import { broadcastScreen, ScreenController, screenViewForWindow } from "./lib/screen.js";
import { defaultDeviceName, SettingsStore, type Settings } from "./lib/settings.js";
import { StateReporter } from "./lib/state.js";
import { WebcamController, webcamAllowed } from "./lib/webcam.js";
import { StateAggregator } from "./background/aggregator.js";
import { BrowserPlatform, chromeApi, userScriptsAvailable } from "./background/browser-platform.js";
import { ensureOffscreen, OffscreenCamera } from "./background/offscreen-camera.js";

const WATCHDOG = "watchdog";
const SCREENSAVER_ALARM = "screensaver";
const PAGE_EVENTS = new Set(["popup_button", "popup_dismissed", "popup_timeout", "notification_action"]);
const NOTIFICATION_PREFIX = "bc_";

const store = new SettingsStore(browser.storage.local, () => defaultDeviceName(navigator.userAgent));
const platform = new BrowserPlatform();
let settings: Settings | undefined;
let client: HaClient | undefined;
let capabilities: Capability[] = [];
let status: Status = { phase: "unconfigured", detail: "", browserId: "", haUrl: "", haVersion: "", user: null, capabilities: [] };

const reporter = new StateReporter(
  async (data) => {
    if (client === undefined) throw new Error("not connected");
    await client.sendUpdate(data);
  },
  (error) => {
    log.warn("state update failed", errorText(error));
  },
);
const aggregator = new StateAggregator(platform, (update) => { reporter.set(update); }, () => settings?.reportTabDetails ?? true);
const activity = new ActivityTracker(
  (update) => {
    reporter.set(update);
  },
  (activityType) => {
    sendEvent("activity", { activityType });
  },
);
const screen = new ScreenController(browser.storage.local, {
  apply: (view) => {
    broadcastScreen(platform, view).catch((error: unknown) => {
      log.warn("could not update the screen in the tabs", errorText(error));
    });
  },
  report: (update) => {
    reporter.set(update);
  },
  event: (event, data) => {
    sendEvent(event, data);
  },
  // One alarm backs the one in-memory timer, so a stopped worker still starts the screensaver.
  deadline: (at) => {
    // Promise.resolve: Firefox before 140 returns undefined from alarms.create instead of a promise.
    const done = at === undefined ? browser.alarms.clear(SCREENSAVER_ALARM) : Promise.resolve(browser.alarms.create(SCREENSAVER_ALARM, { when: at }));
    done.catch((error: unknown) => {
      log.debug("screensaver alarm not updated", errorText(error));
    });
  },
  onError: (error) => {
    log.warn("could not store the screen state", errorText(error));
  },
});
// Chromium's worker has no getUserMedia: the camera lives in the offscreen document there.
const webcam = new WebcamController(
  browser.storage.local,
  chromeApi("offscreen") === undefined ? new LocalCamera(document, navigator) : new OffscreenCamera(),
  {
    sendFrame: async (image) => {
      if (client === undefined) throw new Error("not connected");
      await client.sendFrame("webcam", FRAME_MIME, image);
    },
    report: (update) => {
      reporter.set(update);
    },
  },
  log,
);
const dispatcher = new CommandDispatcher(platform, {
  settings: () => {
    if (settings === undefined) throw new Error("settings not loaded");
    return settings;
  },
  pageVisible: (tabId) => aggregator.pageVisible(tabId),
  screen,
  webcam,
});
const runner = new CommandRunner(
  dispatcher,
  async (commandId, outcome) => {
    if (client === undefined) throw new Error("not connected");
    await client.sendResult(commandId, outcome);
  },
  log,
);

function setStatus(phase: ConnectionPhase, detail: string): void {
  status = { ...status, phase, detail, haVersion: client?.haVersion ?? "", capabilities: [...capabilities] };
  log.info(`connection: ${phase}${detail === "" ? "" : ` (${detail})`}`);
}

function sendEvent(event: string, data: JsonObject): void {
  if (client === undefined) return;
  client.sendEvent(event, data).catch((error: unknown) => {
    log.warn(`could not send event ${event}`, errorText(error));
  });
}

function wrap(connection: Connection): HaConnection {
  return {
    get haVersion() {
      return connection.haVersion;
    },
    subscribeMessage: (callback, message, options) => connection.subscribeMessage(callback, message, options),
    sendMessagePromise: (message) => connection.sendMessagePromise(message),
    addEventListener: (event, listener) => {
      connection.addEventListener(event, listener);
    },
    removeEventListener: (event, listener) => {
      connection.removeEventListener(event, listener);
    },
    ping: () => connection.ping(),
    close: () => {
      connection.close();
    },
    currentUser: async () => (await getUser(connection)).name,
  };
}

async function detectCapabilities(current: Settings): Promise<Capability[]> {
  const found: Capability[] = ["tabs", "windows", "idle", "media", "screen"];
  if (current.systemNotifications) found.push("notifications");
  if (await browser.permissions.contains({ origins: ["<all_urls>"] })) found.push("screenshot");
  if (chromeApi("offscreen") !== undefined) found.push("battery");
  if (await userScriptsAvailable()) found.push("userscripts");
  if (await webcamAllowed(current.webcam, webcam)) found.push("webcam");
  return found;
}

async function connect(): Promise<void> {
  const previous = client;
  client = undefined;
  if (previous !== undefined) await previous.stop();
  settings = await store.load();
  const current = settings;
  status = { ...status, browserId: current.browserId, haUrl: current.haUrl, user: null };
  aggregator.recollect();
  const auth = buildAuth(current, await store.oauth(), (tokens) => {
    store.saveOAuth(tokens).catch((error: unknown) => {
      log.error("could not store refreshed tokens", errorText(error));
    });
  });
  if (auth === undefined) {
    setStatus("unconfigured", "set the Home Assistant URL and a token, or sign in");
    return;
  }
  capabilities = await detectCapabilities(current);
  await webcam.setAllowed(capabilities.includes("webcam"));
  const identity: Identity = { browser_id: current.browserId, name: current.name, version: browser.runtime.getManifest().version, capabilities };
  const next = new HaClient({
    open: async () => wrap(await createConnection({ auth, setupRetry: -1 })),
    identity: () => identity,
    onCommand: (command) => {
      if (command.command === "change_browser_id") {
        adoptBrowserId(command.data.browser_id);
        return;
      }
      runner.enqueue(command).catch((error: unknown) => {
        log.error("command queue failed", errorText(error));
      });
    },
    onStatus: setStatus,
    onUser: (user) => {
      status = { ...status, user };
    },
    reporter,
    log,
  });
  client = next;
  try {
    await next.start();
  } catch (error) {
    if (client !== next) return;
    client = undefined;
    if (error === ERR_INVALID_AUTH) setStatus("auth_invalid", "Home Assistant rejected the token; sign in again");
    else setStatus("error", errorText(error));
  }
}

/** HA already moved device and entities to `next` (its change_browser_id service); store it and reconnect. */
function adoptBrowserId(next: unknown): void {
  if (typeof next !== "string" || !isValidBrowserId(next)) {
    log.warn("ignoring change_browser_id with an invalid id");
    return;
  }
  store
    .update({ browserId: next })
    .then(() => {
      reconnectSoon();
    })
    .catch((error: unknown) => {
      log.error("could not store the new browser_id", errorText(error));
    });
}

const reconnectSoon = debounce(500, () => {
  connect().catch((error: unknown) => {
    setStatus("error", errorText(error));
  });
});

async function changeBrowserId(next: string): Promise<{ ok: boolean; error?: string }> {
  if (!isValidBrowserId(next)) return { ok: false, error: "browser_id must match ^[a-z0-9_]{1,64}$" };
  const current = (await store.load()).browserId;
  if (current === next) return { ok: true };
  if (client?.active === true) await client.changeBrowserId(current, next);
  await store.update({ browserId: next });
  return { ok: true };
}

async function handleMessage(message: ToBackground, sender: browser.Runtime.MessageSender): Promise<unknown> {
  const tabId = sender.tab?.id;
  switch (message.kind) {
    case "page-report":
      if (tabId !== undefined) aggregator.pageReport(tabId, message.report);
      return undefined;
    case "activity":
      activity.trigger(typeof message.activityType === "string" ? message.activityType : "userInteraction");
      screen.activity();
      return undefined;
    case "get-screen":
      return screenViewForWindow(platform, sender.tab?.windowId, screen.view());
    case "screen-input":
      screen.wakeInput();
      return undefined;
    case "page-event":
      if (PAGE_EVENTS.has(message.event)) sendEvent(message.event, { ...message.data, ...(tabId === undefined ? {} : { tab_id: tabId }) });
      return undefined;
    case "battery":
      reporter.set({ battery_level: Math.round(message.level * 100), charging: message.charging });
      return undefined;
    case "get-status":
      return status;
    case "reconnect":
      await connect();
      return status;
    case "change-browser-id":
      return changeBrowserId(message.browserId).catch((error: unknown) => ({ ok: false, error: errorText(error) }));
  }
}

browser.runtime.onMessage.addListener((message: unknown, sender: browser.Runtime.MessageSender) => {
  if (!isToBackground(message)) return undefined;
  return handleMessage(message, sender);
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ("settings" in changes || "oauth" in changes)) reconnectSoon();
});
browser.permissions.onAdded.addListener(() => {
  reconnectSoon();
});
browser.permissions.onRemoved.addListener(() => {
  reconnectSoon();
});

browser.notifications.onClicked.addListener((id) => {
  if (!id.startsWith(NOTIFICATION_PREFIX)) return;
  sendEvent("notification_action", { command_id: id.slice(NOTIFICATION_PREFIX.length), source: "system" });
  browser.notifications.clear(id).catch((error: unknown) => {
    log.debug("clear notification failed", errorText(error));
  });
});
chromeApi("notifications")?.onButtonClicked.addListener((id) => {
  if (!id.startsWith(NOTIFICATION_PREFIX)) return;
  sendEvent("notification_action", { command_id: id.slice(NOTIFICATION_PREFIX.length), source: "system" });
});

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SCREENSAVER_ALARM) screen.check();
  if (alarm.name === WATCHDOG && client === undefined && status.phase !== "unconfigured" && status.phase !== "auth_invalid") reconnectSoon();
});

/** Persisted screen state and HA's webcam switch come back first; an alarm that survived keeps the deadline. */
async function restoreDevices(): Promise<void> {
  const alarm = await browser.alarms.get(SCREENSAVER_ALARM);
  await screen.restore(alarm?.scheduledTime);
  await webcam.restore();
}

// Event page / worker shutting down: close the socket cleanly and stop every timer.
browser.runtime.onSuspend.addListener(() => {
  aggregator.stop();
  activity.dispose();
  screen.dispose();
  webcam.dispose().catch((error: unknown) => {
    log.debug("webcam release on suspend failed", errorText(error));
  });
  reporter.dispose();
  reconnectSoon.cancel();
  client?.stop().catch((error: unknown) => {
    log.debug("stop on suspend failed", errorText(error));
  });
});

reporter.set(activity.initial());
aggregator.start();
// Promise.resolve: Firefox before 140 returns undefined from alarms.create instead of a promise.
Promise.resolve(browser.alarms.create(WATCHDOG, { periodInMinutes: 1 })).catch((error: unknown) => {
  log.warn("could not create the watchdog alarm", errorText(error));
});
// Chrome: the Battery API is only reachable from a document, so the offscreen one reports it.
ensureOffscreen().catch((error: unknown) => {
  log.warn("battery reporting unavailable", errorText(error));
});
restoreDevices()
  .catch((error: unknown) => {
    log.warn("could not restore the screen and webcam state", errorText(error));
  })
  .then(connect)
  .catch((error: unknown) => {
    setStatus("error", errorText(error));
  });
