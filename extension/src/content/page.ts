/** Page-level commands the content script runs (§4) and the media state it reports (§5). */
import { log } from "../lib/log.js";
import type { PageCommand, PageReply } from "../lib/messages.js";
import { num, str, strList, type JsonObject, type MediaState } from "../lib/protocol.js";
import { isScreenView } from "../lib/screen.js";
import type { Overlay } from "./overlay.js";
import type { ScreenShade } from "./screen-shade.js";

function mediaElements(doc: Document): HTMLMediaElement[] {
  return [...doc.querySelectorAll<HTMLMediaElement>("video, audio")];
}

/** First playing media element, else the first one (§4 `media`). */
export function pickMedia(doc: Document): HTMLMediaElement | undefined {
  const all = mediaElements(doc);
  return all.find((element) => !element.paused && !element.ended) ?? all[0];
}

export function mediaState(doc: Document): MediaState {
  const element = pickMedia(doc);
  if (element === undefined) return { state: "idle" };
  const state: MediaState = {
    state: element.paused || element.ended ? "paused" : "playing",
    title: doc.title,
    volume: Math.round(element.volume * 100) / 100,
    muted: element.muted,
    position: Math.round(element.currentTime),
  };
  if (Number.isFinite(element.duration)) state.duration = Math.round(element.duration);
  return state;
}

async function runMedia(doc: Document, data: JsonObject): Promise<PageReply> {
  const element = pickMedia(doc);
  if (element === undefined) return { ok: false, error: "no_media" };
  const value = num(data, "value");
  switch (str(data, "action")) {
    case "play":
      await element.play();
      break;
    case "pause":
      element.pause();
      break;
    case "toggle":
      if (element.paused) await element.play();
      else element.pause();
      break;
    case "mute":
      element.muted = true;
      break;
    case "unmute":
      element.muted = false;
      break;
    case "volume":
      if (value === undefined) return { ok: false, error: "invalid_format" };
      element.volume = Math.min(1, Math.max(0, value > 1 ? value / 100 : value));
      break;
    case "seek":
      if (value === undefined) return { ok: false, error: "invalid_format" };
      element.currentTime = Math.max(0, value);
      break;
    default:
      return { ok: false, error: "invalid_format" };
  }
  return { ok: true, result: { ...mediaState(doc) } };
}

function runScroll(window: Window, data: JsonObject): PageReply {
  const to = str(data, "to");
  const by = num(data, "by");
  const height = window.document.documentElement.scrollHeight;
  if (to === "top") window.scrollTo({ top: 0, behavior: "smooth" });
  else if (to === "bottom") window.scrollTo({ top: height, behavior: "smooth" });
  else if (by !== undefined) window.scrollBy({ top: by, behavior: "smooth" });
  else return { ok: false, error: "invalid_format" };
  return { ok: true };
}

async function runFullscreen(doc: Document, data: JsonObject): Promise<PageReply> {
  const selector = str(data, "selector");
  const element = selector === undefined ? doc.documentElement : doc.querySelector(selector);
  if (element === null) return { ok: false, error: "not_found" };
  try {
    await element.requestFullscreen();
    return { ok: true };
  } catch (error) {
    // Usually "needs a user gesture"; reported back instead of hidden.
    log.debug("requestFullscreen refused", error);
    return { ok: false, error: "fullscreen_refused" };
  }
}

function runConsole(data: JsonObject): PageReply {
  const keys = Object.keys(data);
  // §4 `console`: the user asked for this output in the tab's console, so it bypasses the logger.
  // eslint-disable-next-line no-console -- the command's whole purpose is writing to the console
  if (keys.length > 1 || data.message === undefined) console.dir(data);
  // eslint-disable-next-line no-console -- see above
  else console.log(data.message);
  return { ok: true };
}

export async function runPageCommand(window: Window, overlay: Overlay, shade: ScreenShade, command: PageCommand): Promise<PageReply> {
  const doc = window.document;
  const { data } = command;
  switch (command.command) {
    case "popup":
      return { ok: true, result: { popup_id: overlay.showPopup(data).popup_id } };
    case "close_popup":
      return { ok: true, result: { closed: overlay.closePopups(data) } };
    case "set_popup_style":
      return { ok: true, result: { changed: overlay.setPopupStyle(data) } };
    case "notification":
      overlay.showToast(data);
      return { ok: true };
    case "console":
      return runConsole(data);
    case "scroll":
      return runScroll(window, data);
    case "media":
      return runMedia(doc, data);
    case "fullscreen_element":
      return runFullscreen(doc, data);
    case "clear_local_storage":
      for (const key of strList(data, "keys")) window.localStorage.removeItem(key);
      return { ok: true };
    case "screen":
      if (!isScreenView(data)) return { ok: false, error: "invalid_format" };
      shade.apply(data);
      return { ok: true };
  }
}
