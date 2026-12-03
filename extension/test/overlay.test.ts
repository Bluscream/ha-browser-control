// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEEDS_HA_TEXT, Overlay } from "../src/content/overlay.js";
import type { JsonObject } from "../src/lib/protocol.js";

let events: { event: string; data: JsonObject }[];
let overlay: Overlay;

beforeEach(() => {
  vi.useFakeTimers();
  events = [];
  overlay = new Overlay(document, (event, data) => events.push({ event, data }));
});
afterEach(() => {
  overlay.dispose();
  vi.useRealTimers();
});

const key = (k: string, shiftKey = false) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true }));

describe("popup", () => {
  it("renders in a closed shadow root with sanitised Markdown", () => {
    const { handle } = overlay.showPopup({ title: "Hello", content: "**bold** <img src=x onerror=alert(1)><script>alert(2)</script>" });
    expect(handle.host.shadowRoot).toBeNull();
    const root = handle.root;
    expect(root.querySelector("h2")?.textContent).toBe("Hello");
    expect(root.querySelector("strong")?.textContent).toBe("bold");
    expect(root.querySelector("script")).toBeNull();
    expect(root.querySelector("img")?.getAttribute("onerror")).toBeNull();
    const dialog = root.querySelector("[role=dialog]");
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
  });

  it("buttons report popup_button with the tag and close", () => {
    const { handle } = overlay.showPopup({ title: "t", content: "c", tag: "door", left_button: "No", right_button: "Yes" });
    handle.root.querySelector<HTMLButtonElement>("button.right")?.click();
    expect(events).toEqual([{ event: "popup_button", data: { tag: "door", button: "right" } }]);
    expect(overlay.openCount()).toBe(0);
    expect(handle.host.isConnected).toBe(false);
  });

  it("Esc dismisses when dismissable, not otherwise", () => {
    overlay.showPopup({ content: "x", tag: "a" });
    key("Escape");
    expect(events).toEqual([{ event: "popup_dismissed", data: { tag: "a" } }]);
    overlay.showPopup({ content: "x", tag: "b", dismissable: false });
    key("Escape");
    expect(overlay.openCount()).toBe(1);
  });

  it("times out with popup_timeout", () => {
    overlay.showPopup({ content: "x", tag: "t", timeout: 3000 });
    vi.advanceTimersByTime(3000);
    expect(events).toEqual([{ event: "popup_timeout", data: { tag: "t" } }]);
    expect(overlay.openCount()).toBe(0);
  });

  it("autoclose closes on the next user input", () => {
    overlay.showPopup({ content: "x", autoclose: true });
    vi.advanceTimersByTime(1);
    document.dispatchEvent(new Event("pointerdown"));
    expect(overlay.openCount()).toBe(0);
  });

  it("a popup with the same tag replaces the open one; close_popup selects by tag or all", () => {
    overlay.showPopup({ content: "1", tag: "a" });
    overlay.showPopup({ content: "2", tag: "a" });
    overlay.showPopup({ content: "3", tag: "b" });
    expect(overlay.openCount()).toBe(2);
    expect(overlay.closePopups({ tag: "a" })).toBe(1);
    overlay.showPopup({ content: "4", tag: "c" });
    expect(overlay.closePopups({ all: true })).toBe(2);
    expect(events).toEqual([]);
  });

  it("set_popup_style changes the size class", () => {
    const { handle } = overlay.showPopup({ content: "x", size: "wide" });
    const dialog = handle.root.querySelector(".dialog");
    expect(dialog?.classList.contains("wide")).toBe(true);
    overlay.setPopupStyle({ style: "fullscreen" });
    expect(dialog?.classList.contains("fullscreen")).toBe(true);
    overlay.setPopupStyle({ direction: "forward" });
    expect(dialog?.classList.contains("normal")).toBe(true);
  });

  it("shows the needs-HA note and a card slot", () => {
    const note = overlay.showPopup({ title: "Card", needs_ha: true, tag: "n" });
    expect(note.handle.root.textContent).toContain(NEEDS_HA_TEXT);
    const card = overlay.showPopup({ title: "Card", card: true, tag: "c" });
    expect(card.handle.root.querySelector("slot[name=card]")).not.toBeNull();
    expect(card.handle.host.getAttribute("data-bc-popup")).toBe(card.popup_id);
  });

  it("traps focus inside the dialog", () => {
    const { handle } = overlay.showPopup({ content: "x", left_button: "L", right_button: "R" });
    const buttons = [...handle.root.querySelectorAll("button")];
    expect(handle.root.activeElement).toBe(buttons[0]);
    buttons.at(-1)?.focus();
    key("Tab");
    expect(handle.root.activeElement).toBe(buttons[0]);
    key("Tab", true);
    expect(handle.root.activeElement).toBe(buttons.at(-1));
  });

  it("restores focus to the page on close", () => {
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    overlay.showPopup({ content: "x" });
    overlay.closePopups({});
    expect(document.activeElement).toBe(input);
    input.remove();
  });
});

describe("toast", () => {
  it("shows the message as text, reports the action and disappears", () => {
    const handle = overlay.showToast({ message: "<b>hi</b>", action_text: "Undo", duration: 2000, command_id: "01J" });
    const box = handle.root.querySelector("[role=status]");
    expect(box?.textContent).toContain("<b>hi</b>");
    handle.root.querySelector("button")?.click();
    expect(events).toEqual([{ event: "notification_action", data: { command_id: "01J" } }]);
    expect(handle.host.isConnected).toBe(false);
  });

  it("expires after its duration", () => {
    const handle = overlay.showToast({ message: "x", duration: 2000 });
    vi.advanceTimersByTime(1999);
    expect(handle.host.isConnected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(handle.host.isConnected).toBe(false);
  });
});
