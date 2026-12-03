/**
 * The §8.1 screen layer in one tab: a closed-shadow host at the highest z-index, kept as the last
 * child of `<html>` so it also covers our own popups and toasts. Dimmed: click-through. Off: an
 * opaque blackout that swallows pointer and key input and reports it as a wake request.
 */
import type { ScreenView } from "../lib/screen.js";
import type { OverlayHandle } from "./overlay.js";

export const SCREEN_CSS = `
:host { all: initial; position: fixed; inset: 0; z-index: 2147483647; display: block;
  background: #000; pointer-events: none; }
:host([data-off]) { pointer-events: auto; cursor: none; }
`;

const POINTER_EVENTS = ["pointerdown", "pointerup", "click", "dblclick", "auxclick", "contextmenu", "mousedown", "mouseup", "wheel", "touchstart", "touchend"];
const KEY_EVENTS = ["keydown", "keyup", "keypress"];
const WAKE_EVENTS = new Set(["pointerdown", "keydown", "touchstart"]);

export class ScreenShade {
  readonly handle: OverlayHandle;
  private view: ScreenView = { off: false, opacity: 0 };
  private observer: MutationObserver | undefined;
  private readonly swallow = (event: Event): void => {
    if (!this.view.off) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (WAKE_EVENTS.has(event.type)) this.onWake();
  };

  constructor(private readonly doc: Document, private readonly onWake: () => void) {
    const host = doc.createElement("ha-browser-control-screen");
    const root = host.attachShadow({ mode: "closed" });
    const style = doc.createElement("style");
    style.textContent = SCREEN_CSS;
    root.append(style);
    this.handle = { host, root };
    for (const type of POINTER_EVENTS) host.addEventListener(type, this.swallow, { capture: true });
  }

  current(): ScreenView {
    return { ...this.view };
  }

  apply(view: ScreenView): void {
    this.view = { ...view };
    const { host } = this.handle;
    const visible = view.off || view.opacity > 0;
    host.style.setProperty("opacity", String(view.off ? 1 : view.opacity));
    host.toggleAttribute("data-off", view.off);
    if (view.off) {
      // Keys go to the focused page element, not to us: catch them before the page does.
      for (const type of KEY_EVENTS) this.window()?.addEventListener(type, this.swallow, { capture: true });
      const active = this.doc.activeElement;
      if (active instanceof HTMLElement) active.blur();
    } else {
      this.removeKeyListeners();
    }
    if (visible) this.attach();
    else this.detach();
  }

  dispose(): void {
    for (const type of POINTER_EVENTS) this.handle.host.removeEventListener(type, this.swallow, { capture: true });
    this.removeKeyListeners();
    this.detach();
  }

  private window(): Window | null {
    return this.doc.defaultView;
  }

  private removeKeyListeners(): void {
    for (const type of KEY_EVENTS) this.window()?.removeEventListener(type, this.swallow, { capture: true });
  }

  private attach(): void {
    this.keepLast();
    if (this.observer !== undefined) return;
    const observer = new MutationObserver(() => {
      this.keepLast();
    });
    observer.observe(this.doc.documentElement, { childList: true });
    this.observer = observer;
  }

  private detach(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.handle.host.remove();
  }

  /** Equal z-index: the later sibling paints on top, so stay after any popup or toast added later. */
  private keepLast(): void {
    const parent = this.doc.documentElement;
    if (parent.lastElementChild !== this.handle.host) parent.append(this.handle.host);
  }
}
