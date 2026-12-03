/** Runtime messages between the background, content scripts, offscreen document and pages. */
import type { JsonObject, MediaState } from "./protocol.js";

/** What the content script reports about its page. */
export interface PageReport {
  visibility: "visible" | "hidden";
  width: number;
  height: number;
  darkMode: boolean;
  media: MediaState;
}

/** content/offscreen/pages → background */
export type ToBackground =
  | { kind: "page-report"; report: PageReport }
  | { kind: "activity"; activityType: string }
  | { kind: "page-event"; event: string; data: JsonObject }
  | { kind: "battery"; level: number; charging: boolean }
  | { kind: "get-status" }
  | { kind: "reconnect" }
  | { kind: "change-browser-id"; browserId: string }
  /** A content script asking for the current §8.1 screen view (on load). */
  | { kind: "get-screen" }
  /** Pointer down / key press on the blackout. */
  | { kind: "screen-input" };

/** Commands the background runs inside a page through the content script. */
export type PageCommandName =
  | "popup"
  | "close_popup"
  | "set_popup_style"
  | "notification"
  | "console"
  | "scroll"
  | "media"
  | "fullscreen_element"
  | "clear_local_storage"
  /** `data` is a `ScreenView` (§8.1). */
  | "screen";

export interface PageCommand {
  kind: "page-command";
  command: PageCommandName;
  data: JsonObject;
}

export type PageReply = { ok: true; result?: JsonObject } | { ok: false; error: string };

export type ConnectionPhase = "unconfigured" | "connecting" | "connected" | "disconnected" | "auth_invalid" | "replaced" | "error";

export interface Status {
  phase: ConnectionPhase;
  detail: string;
  browserId: string;
  haUrl: string;
  haVersion: string;
  user: string | null;
  capabilities: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const BACKGROUND_KINDS = new Set([
  "page-report",
  "activity",
  "page-event",
  "battery",
  "get-status",
  "reconnect",
  "change-browser-id",
  "get-screen",
  "screen-input",
]);

/** Cheap shape check; each handler validates the fields it reads. */
export function isToBackground(value: unknown): value is ToBackground {
  return isRecord(value) && typeof value.kind === "string" && BACKGROUND_KINDS.has(value.kind);
}

export function isPageCommand(value: unknown): value is PageCommand {
  return isRecord(value) && value.kind === "page-command" && typeof value.command === "string" && isRecord(value.data);
}

export function isPageReply(value: unknown): value is PageReply {
  return isRecord(value) && typeof value.ok === "boolean";
}

/** background → the document that owns the camera (Chromium's offscreen document). */
export type CameraOp = "granted" | "start" | "capture" | "stop";

export interface CameraRequest {
  kind: "camera";
  op: CameraOp;
}

export type CameraReply = { ok: true; granted?: boolean; image?: string } | { ok: false; error: string };

export function isCameraRequest(value: unknown): value is CameraRequest {
  return isRecord(value) && value.kind === "camera" && typeof value.op === "string" && ["granted", "start", "capture", "stop"].includes(value.op);
}

export function isCameraReply(value: unknown): value is CameraReply {
  return isRecord(value) && typeof value.ok === "boolean";
}
