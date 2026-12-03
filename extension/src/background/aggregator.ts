/**
 * Builds the §5 state from the tabs/windows/idle APIs and the content scripts' page reports, and
 * hands it to the reporter. Every listener added in `start` is removed in `stop`.
 */
import { debounce } from "throttle-debounce";
import browser from "webextension-polyfill";
import { errorText, log } from "../lib/log.js";
import type { PageReport } from "../lib/messages.js";
import type { StateUpdate } from "../lib/protocol.js";
import { toTabInfo, type TabLike } from "../lib/tabs.js";
import type { BrowserPlatform } from "./browser-platform.js";

export const IDLE_SECONDS = 60;

interface Listenable {
  addListener(callback: () => void): void;
  removeListener(callback: () => void): void;
}

function pathOf(url: string | undefined): string {
  if (url === undefined) return "";
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

export class StateAggregator {
  private readonly pages = new Map<number, PageReport>();
  private readonly listening: Listenable[] = [];
  private activeTabId: number | undefined;
  private readonly refresh = debounce(100, () => {
    this.collect().catch((error: unknown) => {
      log.warn("collecting state failed", errorText(error));
    });
  });
  private readonly onIdle = (state: browser.Idle.IdleState): void => {
    this.report({ idle_state: state });
  };
  private readonly onTabRemoved = (tabId: number): void => {
    this.pages.delete(tabId);
    this.refresh();
  };
  private readonly schedule = (): void => {
    this.refresh();
  };

  constructor(
    private readonly platform: BrowserPlatform,
    private readonly report: (update: StateUpdate) => void,
    private readonly reportTabDetails: () => boolean,
  ) {}

  start(): void {
    const events: Listenable[] = [
      browser.tabs.onCreated,
      browser.tabs.onUpdated,
      browser.tabs.onActivated,
      browser.tabs.onMoved,
      browser.tabs.onAttached,
      browser.tabs.onDetached,
      browser.tabs.onZoomChange,
      browser.windows.onCreated,
      browser.windows.onRemoved,
      browser.windows.onFocusChanged,
    ];
    for (const event of events) {
      event.addListener(this.schedule);
      this.listening.push(event);
    }
    browser.tabs.onRemoved.addListener(this.onTabRemoved);
    browser.idle.setDetectionInterval(IDLE_SECONDS);
    browser.idle.onStateChanged.addListener(this.onIdle);
    this.report({ userAgent: navigator.userAgent, fullyKiosk: false });
    browser.idle
      .queryState(IDLE_SECONDS)
      .then(this.onIdle)
      .catch((error: unknown) => {
        log.debug("idle query failed", errorText(error));
      });
    this.refresh();
  }

  stop(): void {
    for (const event of this.listening.splice(0)) event.removeListener(this.schedule);
    browser.tabs.onRemoved.removeListener(this.onTabRemoved);
    browser.idle.onStateChanged.removeListener(this.onIdle);
    this.refresh.cancel();
  }

  /** A content script's report; only the active tab's feeds the page keys. */
  pageReport(tabId: number, report: PageReport): void {
    this.pages.set(tabId, report);
    if (tabId === this.activeTabId) this.report(this.pageKeys(report));
    this.refresh();
  }

  pageVisible(tabId: number): boolean {
    return this.pages.get(tabId)?.visibility === "visible";
  }

  /** Forces a fresh full collection (e.g. after the privacy switch changed). */
  recollect(): void {
    this.refresh();
  }

  private pageKeys(report: PageReport): StateUpdate {
    return { width: report.width, height: report.height, darkMode: report.darkMode, media: report.media };
  }

  private async collect(): Promise<void> {
    const [tabs, windows, focused] = await Promise.all([
      this.platform.allTabs(),
      this.platform.allWindows(),
      this.platform.lastFocusedNormalWindow(),
    ]);
    const details = this.reportTabDetails();
    const active: TabLike | undefined = tabs.find((tab) => tab.active && tab.windowId === focused?.id) ?? tabs.find((tab) => tab.active);
    this.activeTabId = active?.id;
    const update: StateUpdate = {
      tabs: tabs.map((tab) => toTabInfo(tab, details)).filter((tab) => tab !== undefined),
      windows: windows.length,
      window_state: focused?.state ?? "normal",
      path: pathOf(active?.url),
      url: active?.url ?? "",
      title: active?.title ?? "",
      audible: active?.audible ?? false,
      muted: active?.mutedInfo?.muted ?? false,
    };
    const page = active?.id === undefined ? undefined : this.pages.get(active.id);
    const windowShown = focused !== undefined && focused.focused && focused.state !== "minimized";
    update.visibility = windowShown && (page?.visibility ?? "visible") === "visible" ? "visible" : "hidden";
    if (page === undefined) {
      if (active?.width !== undefined) update.width = active.width;
      if (active?.height !== undefined) update.height = active.height;
    } else {
      Object.assign(update, this.pageKeys(page));
    }
    if (active?.id !== undefined) {
      try {
        update.zoom = Math.round((await browser.tabs.getZoom(active.id)) * 100) / 100;
      } catch (error) {
        log.debug("getZoom failed", errorText(error));
      }
    }
    this.report(update);
  }
}
