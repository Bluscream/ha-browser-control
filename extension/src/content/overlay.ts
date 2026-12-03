/**
 * In-page UI for `popup` and `notification` (§4): each overlay lives in a closed Shadow DOM, so the
 * page can neither style nor script it. Popups are modal dialogs with a focus trap; Esc, the close
 * button and the backdrop dismiss them when `dismissable`.
 */
import { bool, num, str, type JsonObject } from "../lib/protocol.js";
import { renderMarkdown } from "./markdown.js";
import { POPUP_CSS, TOAST_CSS } from "./overlay-style.js";

export type EmitEvent = (event: string, data: JsonObject) => void;

const SIZES = ["normal", "wide", "fullscreen"] as const;
type Size = (typeof SIZES)[number];
const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";
export const NEEDS_HA_TEXT = "This popup needs a Home Assistant tab";

function asSize(value: string | undefined): Size | undefined {
  return SIZES.find((size) => size === value);
}

/** Exposed for tests: the overlay's closed shadow root is otherwise unreachable. */
export interface OverlayHandle {
  host: HTMLElement;
  root: ShadowRoot;
}

class Popup {
  readonly handle: OverlayHandle;
  private readonly dialog: HTMLElement;
  private readonly cleanups: (() => void)[] = [];
  private size: Size;
  private closed = false;

  constructor(
    private readonly doc: Document,
    readonly id: string,
    readonly tag: string,
    private readonly data: JsonObject,
    private readonly emit: EmitEvent,
    private readonly onClosed: (popup: Popup) => void,
    private readonly isTop: (popup: Popup) => boolean,
  ) {
    const host = doc.createElement("ha-browser-control-popup");
    host.setAttribute("data-bc-popup", id);
    const root = host.attachShadow({ mode: "closed" });
    this.handle = { host, root };
    this.size = asSize(str(data, "size")) ?? asSize(str(data, "initial_style")) ?? "normal";
    this.dialog = this.build();
    doc.documentElement.append(host);
    this.wire();
    this.focusFirst();
  }

  private get dismissable(): boolean {
    return bool(this.data, "dismissable") ?? true;
  }

  private build(): HTMLElement {
    const { doc, data } = this;
    const { root } = this.handle;
    const style = doc.createElement("style");
    style.textContent = POPUP_CSS + (str(data, "style") ?? "");
    const backdrop = doc.createElement("div");
    backdrop.className = "backdrop";
    const dialog = doc.createElement("div");
    dialog.className = `dialog ${this.size}`;
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const header = doc.createElement("header");
    const title = doc.createElement("h2");
    title.id = "title";
    title.textContent = str(data, "title") ?? "";
    dialog.setAttribute("aria-labelledby", "title");
    header.append(title);
    if (this.dismissable) {
      const close = this.button("×", "close", () => {
        this.dismiss();
      });
      close.setAttribute("aria-label", "Close");
      header.append(close);
    }
    const content = doc.createElement("div");
    content.className = "content";
    content.append(...this.content());
    const footer = doc.createElement("footer");
    const left = str(data, "left_button");
    const right = str(data, "right_button");
    if (left !== undefined && left !== "") footer.append(this.button(left, "left", () => { this.pressed("left"); }));
    if (right !== undefined && right !== "") footer.append(this.button(right, "right", () => { this.pressed("right"); }));
    dialog.append(header, content, footer);
    backdrop.append(dialog);
    root.append(style, backdrop);
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop && this.dismissable) this.dismiss();
    });
    return dialog;
  }

  private content(): Node[] {
    const { doc, data } = this;
    if (data.card === true) {
      const slot = doc.createElement("slot");
      slot.name = "card";
      return [slot];
    }
    if (data.needs_ha === true) {
      const note = doc.createElement("p");
      note.className = "note";
      note.textContent = NEEDS_HA_TEXT;
      return [note];
    }
    const view = doc.defaultView;
    const text = str(data, "content") ?? "";
    if (view === null) return [doc.createTextNode(text)];
    return [renderMarkdown(text, view)];
  }

  private button(label: string, className: string, onClick: () => void): HTMLButtonElement {
    const button = this.doc.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  }

  private wire(): void {
    const onKey = (event: KeyboardEvent): void => {
      if (!this.isTop(this)) return;
      if (event.key === "Escape" && this.dismissable) {
        event.stopPropagation();
        this.dismiss();
      } else if (event.key === "Tab") {
        this.trapFocus(event);
      }
    };
    this.doc.addEventListener("keydown", onKey, true);
    this.cleanups.push(() => {
      this.doc.removeEventListener("keydown", onKey, true);
    });
    const timeout = num(this.data, "timeout");
    if (timeout !== undefined && timeout > 0) {
      const timer = setTimeout(() => {
        this.emit("popup_timeout", { tag: this.tag });
        this.close();
      }, timeout);
      this.cleanups.push(() => {
        clearTimeout(timer);
      });
    }
    if (bool(this.data, "autoclose") === true) {
      // Browser Mod's autoclose: the popup goes away on the next user activity.
      const onActivity = (): void => {
        this.close();
      };
      const arm = setTimeout(() => {
        for (const type of ["pointerdown", "keydown"]) this.doc.addEventListener(type, onActivity, true);
      }, 0);
      this.cleanups.push(() => {
        clearTimeout(arm);
        for (const type of ["pointerdown", "keydown"]) this.doc.removeEventListener(type, onActivity, true);
      });
    }
    const previous = this.doc.activeElement;
    this.cleanups.push(() => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    });
  }

  private focusables(): HTMLElement[] {
    return [...this.handle.root.querySelectorAll<HTMLElement>(FOCUSABLE)];
  }

  private focusFirst(): void {
    const first = this.focusables()[0];
    if (first === undefined) {
      this.dialog.tabIndex = -1;
      this.dialog.focus();
    } else {
      first.focus();
    }
  }

  private trapFocus(event: KeyboardEvent): void {
    const items = this.focusables();
    const first = items[0];
    const last = items.at(-1);
    if (first === undefined || last === undefined) {
      event.preventDefault();
      return;
    }
    const current = this.handle.root.activeElement;
    const outside = current === null || !items.some((item) => item === current);
    if (event.shiftKey && (current === first || outside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (current === last || outside)) {
      event.preventDefault();
      first.focus();
    }
  }

  setSize(style: string | undefined, direction: string | undefined): void {
    let next = asSize(style);
    if (next === undefined && (direction === "forward" || direction === "back")) {
      const at = SIZES.indexOf(this.size);
      next = SIZES[(at + (direction === "forward" ? 1 : SIZES.length - 1)) % SIZES.length];
    }
    if (next === undefined) return;
    this.dialog.classList.remove(this.size);
    this.size = next;
    this.dialog.classList.add(next);
  }

  private pressed(button: "left" | "right"): void {
    this.emit("popup_button", { tag: this.tag, button });
    this.close();
  }

  dismiss(): void {
    this.emit("popup_dismissed", { tag: this.tag });
    this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
    this.handle.host.remove();
    this.onClosed(this);
  }
}

class Toast {
  readonly handle: OverlayHandle;
  private readonly timer: ReturnType<typeof setTimeout>;

  constructor(doc: Document, data: JsonObject, emit: EmitEvent, private readonly onClosed: (toast: Toast) => void) {
    const host = doc.createElement("ha-browser-control-toast");
    const root = host.attachShadow({ mode: "closed" });
    this.handle = { host, root };
    const style = doc.createElement("style");
    style.textContent = TOAST_CSS;
    const box = doc.createElement("div");
    box.className = "toast";
    box.setAttribute("role", "status");
    box.setAttribute("aria-live", "polite");
    const text = doc.createElement("span");
    text.textContent = str(data, "message") ?? "";
    box.append(text);
    const actionText = str(data, "action_text");
    if (actionText !== undefined && actionText !== "") {
      const action = doc.createElement("button");
      action.type = "button";
      action.textContent = actionText;
      action.addEventListener("click", () => {
        emit("notification_action", { command_id: str(data, "command_id") ?? "" });
        this.close();
      });
      box.append(action);
    }
    root.append(style, box);
    doc.documentElement.append(host);
    const duration = num(data, "duration") ?? 5000;
    this.timer = setTimeout(() => {
      this.close();
    }, duration > 0 ? duration : 5000);
  }

  close(): void {
    clearTimeout(this.timer);
    this.handle.host.remove();
    this.onClosed(this);
  }
}

export class Overlay {
  private readonly popups: Popup[] = [];
  private toast: Toast | undefined;
  private counter = 0;

  constructor(private readonly doc: Document, private readonly emit: EmitEvent) {}

  /** Opens a popup; one with the same `tag` (or the untagged one) is replaced. */
  showPopup(data: JsonObject): { popup_id: string; handle: OverlayHandle } {
    const tag = str(data, "tag") ?? "";
    for (const popup of this.popups.filter((open) => open.tag === tag)) popup.close();
    this.counter += 1;
    const id = `bc${String(Date.now())}_${String(this.counter)}`;
    const popup = new Popup(this.doc, id, tag, data, this.emit, (closed) => {
      const at = this.popups.indexOf(closed);
      if (at >= 0) this.popups.splice(at, 1);
    }, (candidate) => this.popups.at(-1) === candidate);
    this.popups.push(popup);
    return { popup_id: id, handle: popup.handle };
  }

  /** `close_popup`: all, the one with `tag`, or the newest. Returns how many closed. */
  closePopups(data: JsonObject): number {
    const chosen = this.select(data);
    for (const popup of chosen) popup.close();
    return chosen.length;
  }

  setPopupStyle(data: JsonObject): number {
    const chosen = this.select(data);
    for (const popup of chosen) popup.setSize(str(data, "style"), str(data, "direction"));
    return chosen.length;
  }

  showToast(data: JsonObject): OverlayHandle {
    this.toast?.close();
    const toast = new Toast(this.doc, data, this.emit, (closed) => {
      if (this.toast === closed) this.toast = undefined;
    });
    this.toast = toast;
    return toast.handle;
  }

  openCount(): number {
    return this.popups.length;
  }

  dispose(): void {
    for (const popup of [...this.popups]) popup.close();
    this.toast?.close();
  }

  private select(data: JsonObject): Popup[] {
    if (bool(data, "all") === true) return [...this.popups];
    const tag = str(data, "tag");
    if (tag !== undefined) return this.popups.filter((popup) => popup.tag === tag);
    const newest = this.popups.at(-1);
    return newest === undefined ? [] : [newest];
  }
}
