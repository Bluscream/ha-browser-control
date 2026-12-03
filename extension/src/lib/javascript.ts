/** Gate for the `javascript` command (§4): off by default, optional origin allowlist. */
import { CommandError } from "./protocol.js";
import type { Settings } from "./settings.js";

/** Normalises an allowlist entry (`https://example.com/foo` → `https://example.com`). */
export function normaliseOrigin(entry: string): string | undefined {
  try {
    const url = new URL(entry.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** Throws `javascript_disabled` / `origin_not_allowed` unless the code may run on `pageUrl`. */
export function checkJavascriptAllowed(settings: Pick<Settings, "allowJavascript" | "javascriptOrigins">, pageUrl: string | undefined): void {
  if (!settings.allowJavascript) throw new CommandError("javascript_disabled", "enable it in the extension options");
  if (settings.javascriptOrigins.length === 0) return;
  const origin = pageUrl === undefined ? undefined : normaliseOrigin(pageUrl);
  const allowed = settings.javascriptOrigins.map(normaliseOrigin);
  if (origin === undefined || !allowed.includes(origin)) throw new CommandError("origin_not_allowed", origin ?? "unknown page");
}

/** The host permission patterns to request for the allowlist (`<all_urls>` when empty). */
export function javascriptPermissionOrigins(origins: readonly string[]): string[] {
  const patterns = origins.map(normaliseOrigin).filter((origin): origin is string => origin !== undefined).map((origin) => `${origin}/*`);
  return patterns.length === 0 ? ["<all_urls>"] : patterns;
}
