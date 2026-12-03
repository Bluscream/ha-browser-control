/** Extension settings and credentials, all in `storage.local` (never in pages or content scripts). */
import { generateBrowserId, isValidBrowserId } from "./protocol.js";

export interface KeyValueArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface OAuthTokens {
  hassUrl: string;
  clientId: string;
  access_token: string;
  refresh_token: string;
  expires: number;
  expires_in: number;
}

export interface Settings {
  haUrl: string;
  /** Long-lived access token; used when no OAuth tokens are stored. */
  token: string;
  browserId: string;
  name: string;
  allowJavascript: boolean;
  /** Origins JavaScript may run on; empty = any origin. */
  javascriptOrigins: string[];
  systemNotifications: boolean;
  reportTabDetails: boolean;
  /** §8.3: set only by the options page after the camera permission was granted. */
  webcam: boolean;
}

export const SETTINGS_KEY = "settings";
export const OAUTH_KEY = "oauth";

export const DEFAULT_SETTINGS: Omit<Settings, "browserId" | "name"> = {
  haUrl: "",
  token: "",
  allowJavascript: false,
  javascriptOrigins: [],
  systemNotifications: true,
  reportTabDetails: true,
  webcam: false,
};

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function pick<T>(raw: Record<string, unknown>, key: string, fallback: T, check: (value: unknown) => value is T): T {
  const value = raw[key];
  return check(value) ? value : fallback;
}

const isString = (value: unknown): value is string => typeof value === "string";
const isBool = (value: unknown): value is boolean => typeof value === "boolean";

/** Normalises a user-entered HA URL to `scheme://host[:port]` + path without trailing slash. */
export function normaliseHaUrl(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "") return "";
  const url = new URL(trimmed);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("The address must start with http:// or https://");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function haOrigin(haUrl: string): string | undefined {
  if (haUrl === "") return undefined;
  try {
    return new URL(haUrl).origin;
  } catch {
    return undefined;
  }
}

export class SettingsStore {
  constructor(
    private readonly area: KeyValueArea,
    private readonly defaultName: () => string,
  ) {}

  /** Current settings; generates and stores the browser_id on first use (§2). */
  async load(): Promise<Settings> {
    const stored = (await this.area.get(SETTINGS_KEY))[SETTINGS_KEY];
    const raw: Record<string, unknown> = typeof stored === "object" && stored !== null ? { ...stored } : {};
    const browserId = pick(raw, "browserId", "", isString);
    const settings: Settings = {
      haUrl: pick(raw, "haUrl", DEFAULT_SETTINGS.haUrl, isString),
      token: pick(raw, "token", DEFAULT_SETTINGS.token, isString),
      browserId: isValidBrowserId(browserId) ? browserId : generateBrowserId(),
      name: pick(raw, "name", "", isString) || this.defaultName(),
      allowJavascript: pick(raw, "allowJavascript", DEFAULT_SETTINGS.allowJavascript, isBool),
      javascriptOrigins: stringList(raw.javascriptOrigins),
      systemNotifications: pick(raw, "systemNotifications", DEFAULT_SETTINGS.systemNotifications, isBool),
      reportTabDetails: pick(raw, "reportTabDetails", DEFAULT_SETTINGS.reportTabDetails, isBool),
      webcam: pick(raw, "webcam", DEFAULT_SETTINGS.webcam, isBool),
    };
    if (settings.browserId !== browserId) await this.area.set({ [SETTINGS_KEY]: settings });
    return settings;
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    if (patch.browserId !== undefined && !isValidBrowserId(patch.browserId)) {
      throw new Error("browser_id must match ^[a-z0-9_]{1,64}$");
    }
    const next = { ...(await this.load()), ...patch };
    await this.area.set({ [SETTINGS_KEY]: next });
    return next;
  }

  async oauth(): Promise<OAuthTokens | undefined> {
    const stored = (await this.area.get(OAUTH_KEY))[OAUTH_KEY];
    if (typeof stored !== "object" || stored === null) return undefined;
    const raw: Record<string, unknown> = { ...stored };
    const { hassUrl, clientId, access_token: access, refresh_token: refresh, expires, expires_in: expiresIn } = raw;
    if (!isString(hassUrl) || !isString(clientId) || !isString(access) || !isString(refresh)) return undefined;
    if (typeof expires !== "number" || typeof expiresIn !== "number") return undefined;
    return { hassUrl, clientId, access_token: access, refresh_token: refresh, expires, expires_in: expiresIn };
  }

  async saveOAuth(tokens: OAuthTokens | undefined): Promise<void> {
    if (tokens === undefined) await this.area.remove(OAUTH_KEY);
    else await this.area.set({ [OAUTH_KEY]: tokens });
  }
}

/** `"<Browser> on <OS>"` from the user agent (§2 default name). */
export function defaultDeviceName(userAgent: string): string {
  const browsers: [RegExp, string][] = [
    [/Edg\//, "Edge"],
    [/OPR\//, "Opera"],
    [/LibreWolf/, "LibreWolf"],
    [/Firefox\//, "Firefox"],
    [/Chrome\//, "Chrome"],
    [/Safari\//, "Safari"],
  ];
  const systems: [RegExp, string][] = [
    [/Android/, "Android"],
    [/CrOS/, "ChromeOS"],
    [/Windows/, "Windows"],
    [/Mac OS X|Macintosh/, "macOS"],
    [/Linux/, "Linux"],
  ];
  const browser = browsers.find(([pattern]) => pattern.test(userAgent))?.[1] ?? "Browser";
  const os = systems.find(([pattern]) => pattern.test(userAgent))?.[1] ?? "unknown OS";
  return `${browser} on ${os}`;
}
