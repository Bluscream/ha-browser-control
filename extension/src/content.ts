/**
 * Content script (all URLs, top frame only): reports visibility, viewport, dark mode, activity and
 * media state of its page, and runs page-level commands including the overlays.
 */
import { debounce, throttle } from "throttle-debounce";
import browser from "webextension-polyfill";
import { errorText, log } from "./lib/log.js";
import { isPageCommand, type PageReport, type PageReply, type ToBackground } from "./lib/messages.js";
import { sameValue } from "./lib/state.js";
import { isScreenView } from "./lib/screen.js";
import { Overlay } from "./content/overlay.js";
import { ScreenShade } from "./content/screen-shade.js";
import { mediaState, runPageCommand } from "./content/page.js";

function send(message: ToBackground): void {
  browser.runtime.sendMessage(message).catch((error: unknown) => {
    // The background may be restarting; the next report repeats the state anyway.
    log.debug("message to background failed", errorText(error));
  });
}

const dark = window.matchMedia("(prefers-color-scheme: dark)");
const overlay = new Overlay(document, (event, data) => {
  send({ kind: "page-event", event, data });
});
// Wake requests are cheap but a held key repeats: one per half second is enough.
const wake = throttle(500, () => {
  send({ kind: "screen-input" });
}, { noTrailing: true });
const shade = new ScreenShade(document, () => {
  wake();
});
let lastReport: PageReport | undefined;

function report(force = false): void {
  const next: PageReport = {
    visibility: document.visibilityState === "visible" ? "visible" : "hidden",
    width: window.innerWidth,
    height: window.innerHeight,
    darkMode: dark.matches,
    media: mediaState(document),
  };
  if (!force && lastReport !== undefined && sameValue(lastReport, next)) return;
  lastReport = next;
  send({ kind: "page-report", report: next });
}

const reportSoon = debounce(300, () => {
  report();
});
const mediaTick = throttle(1000, () => {
  report();
});
// One activity message per second is plenty: the background keeps the 15 s cooldown.
const activity = throttle(1000, (type: string) => {
  send({ kind: "activity", activityType: type });
}, { noTrailing: true });

const onVisibility = (): void => {
  report(document.visibilityState === "visible");
};
const onResize = (): void => {
  reportSoon();
};
const onDark = (): void => {
  report();
};
const onMedia = (): void => {
  mediaTick();
};
const onInput = (): void => {
  activity("userInteraction");
};
const onMessage = (message: unknown): Promise<PageReply> | undefined => {
  if (!isPageCommand(message)) return undefined;
  return runPageCommand(window, overlay, shade, message).catch((error: unknown) => ({ ok: false, error: errorText(error) }));
};

const MEDIA_EVENTS = ["play", "pause", "ended", "volumechange", "seeked", "loadedmetadata"];
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown"];

document.addEventListener("visibilitychange", onVisibility);
window.addEventListener("resize", onResize);
dark.addEventListener("change", onDark);
for (const type of MEDIA_EVENTS) document.addEventListener(type, onMedia, true);
for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });
browser.runtime.onMessage.addListener(onMessage);

/** Removes every listener and overlay (on page hide for good, or when the extension goes away). */
function teardown(): void {
  document.removeEventListener("visibilitychange", onVisibility);
  window.removeEventListener("resize", onResize);
  dark.removeEventListener("change", onDark);
  for (const type of MEDIA_EVENTS) document.removeEventListener(type, onMedia, true);
  for (const type of INPUT_EVENTS) window.removeEventListener(type, onInput, true);
  browser.runtime.onMessage.removeListener(onMessage);
  reportSoon.cancel();
  mediaTick.cancel();
  activity.cancel();
  wake.cancel();
  overlay.dispose();
  shade.dispose();
  window.removeEventListener("pagehide", onPageHide);
}

function onPageHide(event: PageTransitionEvent): void {
  if (!event.persisted) teardown();
}
window.addEventListener("pagehide", onPageHide);

report(true);

/** Tabs that load while the screen is dimmed or off get the same layer (§8.1 scope). */
async function syncScreen(): Promise<void> {
  const message: ToBackground = { kind: "get-screen" };
  const view: unknown = await browser.runtime.sendMessage(message);
  if (isScreenView(view)) shade.apply(view);
}
syncScreen().catch((error: unknown) => {
  log.debug("screen state unavailable", errorText(error));
});
