// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Overlay } from "../src/content/overlay.js";
import { runPageCommand } from "../src/content/page.js";
import { ScreenShade } from "../src/content/screen-shade.js";
import { dimOpacity } from "../src/lib/screen.js";

let shade: ScreenShade;
let overlay: Overlay;
let wakes: number;

beforeEach(() => {
  wakes = 0;
  shade = new ScreenShade(document, () => {
    wakes += 1;
  });
  overlay = new Overlay(document, () => undefined);
});
afterEach(() => {
  overlay.dispose();
  shade.dispose();
  document.body.replaceChildren();
});

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("ScreenShade", () => {
  it("is absent at full brightness and a click-through dimmer when dimmed", () => {
    shade.apply({ off: false, opacity: 0 });
    expect(shade.handle.host.isConnected).toBe(false);
    shade.apply({ off: false, opacity: dimOpacity(51) });
    expect(shade.handle.host.isConnected).toBe(true);
    expect(shade.handle.host.style.opacity).toBe(String(dimOpacity(51)));
    expect(shade.handle.host.hasAttribute("data-off")).toBe(false);
    expect(shade.handle.root.querySelector("style")?.textContent).toContain("pointer-events: none");
  });

  it("blacks out, swallows pointer input before the page and asks to wake", () => {
    const pageClicks = vi.fn();
    document.addEventListener("pointerdown", pageClicks);
    document.addEventListener("click", pageClicks);
    shade.apply({ off: true, opacity: 1 });
    expect(shade.handle.host.style.opacity).toBe("1");
    expect(shade.handle.host.hasAttribute("data-off")).toBe(true);
    expect(shade.handle.root.querySelector("style")?.textContent).toContain(":host([data-off]) { pointer-events: auto;");
    const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    shade.handle.host.dispatchEvent(down);
    shade.handle.host.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(down.defaultPrevented).toBe(true);
    expect(pageClicks).not.toHaveBeenCalled();
    expect(wakes).toBe(1);
    document.removeEventListener("pointerdown", pageClicks);
    document.removeEventListener("click", pageClicks);
  });

  it("keeps keys from the page while off, and lets them through again when on", () => {
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const pageKeys = vi.fn();
    input.addEventListener("keydown", pageKeys);
    shade.apply({ off: true, opacity: 1 });
    expect(document.activeElement).not.toBe(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
    expect(pageKeys).not.toHaveBeenCalled();
    expect(wakes).toBe(1);
    shade.apply({ off: false, opacity: 0 });
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
    expect(pageKeys).toHaveBeenCalledTimes(1);
    expect(wakes).toBe(1);
  });

  it("stays above popups and toasts opened later", async () => {
    shade.apply({ off: true, opacity: 1 });
    const { handle } = overlay.showPopup({ title: "later" });
    overlay.showToast({ message: "toast" });
    await tick();
    expect(document.documentElement.lastElementChild).toBe(shade.handle.host);
    expect(handle.host.compareDocumentPosition(shade.handle.host) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("is driven by the `screen` page command", async () => {
    const reply = await runPageCommand(window, overlay, shade, { kind: "page-command", command: "screen", data: { off: true, opacity: 1 } });
    expect(reply).toEqual({ ok: true });
    expect(shade.current()).toEqual({ off: true, opacity: 1 });
    expect(await runPageCommand(window, overlay, shade, { kind: "page-command", command: "screen", data: { off: "x" } })).toEqual({ ok: false, error: "invalid_format" });
  });

  it("removes itself and its listeners on dispose", () => {
    shade.apply({ off: true, opacity: 1 });
    shade.dispose();
    expect(shade.handle.host.isConnected).toBe(false);
    const pageKeys = vi.fn();
    document.addEventListener("keydown", pageKeys);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(pageKeys).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", pageKeys);
  });
});
