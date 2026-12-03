/**
 * Functions injected into a page's MAIN world with `scripting.executeScript({ world: "MAIN" })`.
 * Each is serialised on its own: no imports, no outer variables, arguments must be JSON.
 * They drive the HA frontend exactly like Browser Mod does (§4).
 */

/** HA in-app navigation: pushState + `location-changed`. */
export function haNavigate(path: string): void {
  history.pushState(null, "", path);
  window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
}

/** Opens HA's more-info dialog. */
export function haMoreInfo(entityId: string, view: string | null, large: boolean): void {
  const base = document.querySelector("home-assistant") ?? window;
  const detail: Record<string, unknown> = { entityId };
  if (view !== null) detail.view = view;
  if (large) detail.large = true;
  base.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail }));
}

/** Browser Mod's `set_theme` transform, then `settheme` on `<home-assistant>`. */
export function haSetTheme(data: Record<string, unknown>): boolean {
  const toHex = (value: unknown): unknown => {
    if (!Array.isArray(value) || value.length < 3) return value;
    const [r, g, b] = value.map((part) => Number(part));
    return `#${((1 << 24) + ((r ?? 0) << 16) + ((g ?? 0) << 8) + (b ?? 0)).toString(16).slice(1)}`;
  };
  const detail: Record<string, unknown> = { ...data };
  if (detail.theme === "auto") detail.theme = undefined;
  if (detail.dark === "auto") detail.dark = undefined;
  if (detail.dark === "light") detail.dark = false;
  if (detail.dark === "dark") detail.dark = true;
  detail.primaryColor = toHex(detail.primaryColor);
  detail.accentColor = toHex(detail.accentColor);
  const base = document.querySelector("home-assistant");
  if (base === null) return false;
  base.dispatchEvent(new CustomEvent("settheme", { detail }));
  return true;
}

/**
 * Renders a Lovelace card config into our popup's light-DOM slot (the overlay host is found by
 * its `data-bc-popup` attribute; its closed shadow root projects the card through a `<slot>`).
 */
export async function haRenderCard(popupId: string, config: Record<string, unknown>): Promise<boolean> {
  interface CardElement extends HTMLElement {
    hass?: unknown;
  }
  interface Helpers {
    createCardElement(config: Record<string, unknown>): CardElement;
  }
  interface HaWindow {
    loadCardHelpers?: () => Promise<Helpers>;
  }
  const host = document.querySelector(`[data-bc-popup="${CSS.escape(popupId)}"]`);
  const loader = (window as HaWindow).loadCardHelpers;
  if (host === null || loader === undefined) return false;
  const helpers = await loader();
  const card = helpers.createCardElement(config);
  const root: (Element & { hass?: unknown }) | null = document.querySelector("home-assistant");
  card.hass = root?.hass;
  card.setAttribute("slot", "card");
  host.replaceChildren(card);
  return true;
}

/**
 * Runs user code by inserting a `<script>` element. A page CSP that forbids inline scripts stops
 * it before the marker is set, which the caller reports as `csp_blocked`.
 */
export function injectScriptElement(code: string, marker: string): "ok" | "csp_blocked" {
  const script = document.createElement("script");
  script.textContent = `document.documentElement.removeAttribute(${JSON.stringify(marker)});\n${code}`;
  document.documentElement.setAttribute(marker, "");
  document.documentElement.append(script);
  script.remove();
  const blocked = document.documentElement.hasAttribute(marker);
  document.documentElement.removeAttribute(marker);
  return blocked ? "csp_blocked" : "ok";
}
