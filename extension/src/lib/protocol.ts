/** Wire types of docs/PROTOCOL.md (v1). All payload keys are snake_case except Browser Mod's own. */

export const PROTOCOL_VERSION = 1;

export const BROWSER_ID_PATTERN = /^[a-z0-9_]{1,64}$/;

export function isValidBrowserId(value: string): boolean {
  return BROWSER_ID_PATTERN.test(value);
}

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** `browser_<8 random [a-z0-9]>` (§2), from a CSPRNG. */
export function generateBrowserId(random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const bytes = random(new Uint8Array(8));
  let suffix = "";
  for (const byte of bytes) suffix += ID_ALPHABET[byte % ID_ALPHABET.length] ?? "0";
  return `browser_${suffix}`;
}

/** §7 capability names. */
export type Capability =
  | "tabs"
  | "windows"
  | "screenshot"
  | "notifications"
  | "battery"
  | "userscripts"
  | "idle"
  | "media"
  | "screen"
  | "webcam";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = Record<string, JsonValue>;

/** A §4 command event pushed on the `connect` subscription. */
export interface CommandEvent {
  type: "command";
  command_id: string;
  command: string;
  data: JsonObject;
  want_result: boolean;
}

export type SubscriptionEvent = CommandEvent | { type: "replaced" };

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates an incoming subscription event; anything malformed is `undefined`. */
export function parseSubscriptionEvent(value: unknown): SubscriptionEvent | undefined {
  if (!isJsonObject(value)) return undefined;
  if (value.type === "replaced") return { type: "replaced" };
  if (value.type !== "command") return undefined;
  const { command_id: commandId, command, data, want_result: wantResult } = value;
  if (typeof commandId !== "string" || typeof command !== "string") return undefined;
  return {
    type: "command",
    command_id: commandId,
    command,
    data: isJsonObject(data) ? data : {},
    want_result: wantResult === true,
  };
}

/** §5 TabInfo. `url`/`title` are left out when the privacy switch is off. */
export interface TabInfo {
  id: number;
  window_id: number;
  index: number;
  url?: string;
  title?: string;
  active: boolean;
  pinned: boolean;
  audible: boolean;
  muted: boolean;
  discarded: boolean;
}

export interface MediaState {
  state: "playing" | "paused" | "idle";
  title?: string;
  duration?: number;
  position?: number;
  volume?: number;
  muted?: boolean;
}

/** §5 state keys the extension reports (`browserID` is filled by HA). */
export interface BrowserState {
  path: string;
  visibility: "visible" | "hidden";
  userAgent: string;
  currentUser: string | null;
  fullyKiosk: false;
  width: number;
  height: number;
  battery_level: number;
  charging: boolean;
  darkMode: boolean;
  activity: boolean;
  activityType: string;
  url: string;
  title: string;
  tabs: TabInfo[];
  windows: number;
  idle_state: "active" | "idle" | "locked";
  audible: boolean;
  muted: boolean;
  zoom: number;
  window_state: string;
  media: MediaState;
  screen_on: boolean;
  screen_brightness: number;
  screensaver_active: boolean;
  webcam_on: boolean;
}

export type StateUpdate = Partial<BrowserState>;

/** Typed readers for command `data` fields. */
export function str(data: JsonObject, key: string): string | undefined {
  const value = data[key];
  return typeof value === "string" ? value : undefined;
}

export function num(data: JsonObject, key: string): number | undefined {
  const value = data[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

export function bool(data: JsonObject, key: string): boolean | undefined {
  const value = data[key];
  return typeof value === "boolean" ? value : undefined;
}

export function strList(data: JsonObject, key: string): string[] {
  const value = data[key];
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

/** A command failure carrying a protocol error code (sent as `error`). */
export class CommandError extends Error {
  constructor(readonly code: string, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "CommandError";
  }
}
