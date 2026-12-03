/** The browser operations the command dispatcher needs; the background adapts the real APIs. */
import type { PageCommand, PageReply } from "./messages.js";
import type { JsonValue } from "./protocol.js";
import type { ScreenController } from "./screen.js";
import type { Settings } from "./settings.js";
import type { TabLike, TabQueries, WindowLike } from "./tabs.js";
import type { WebcamController } from "./webcam.js";

export interface CreateTabProps {
  url?: string;
  active: boolean;
  windowId?: number;
  pinned?: boolean;
}

export interface CreateWindowProps {
  url?: string;
  incognito?: boolean;
  focused: boolean;
}

export interface UpdateTabProps {
  url?: string;
  active?: boolean;
  pinned?: boolean;
  muted?: boolean;
}

export interface NotificationRequest {
  id: string;
  title: string;
  message: string;
  actionText?: string;
}

export type UserScriptOutcome = "ok" | "csp_blocked";

export interface Platform extends TabQueries {
  allTabs: () => Promise<TabLike[]>;
  allWindows: () => Promise<WindowLike[]>;
  createTab: (props: CreateTabProps) => Promise<TabLike>;
  createWindow: (props: CreateWindowProps) => Promise<{ tabs?: TabLike[] | undefined }>;
  updateTab: (tabId: number, props: UpdateTabProps) => Promise<void>;
  removeTabs: (tabIds: number[]) => Promise<void>;
  reloadTab: (tabId: number, bypassCache: boolean) => Promise<void>;
  goBack: (tabId: number) => Promise<void>;
  goForward: (tabId: number) => Promise<void>;
  duplicateTab: (tabId: number) => Promise<TabLike | undefined>;
  setZoom: (tabId: number, factor: number) => Promise<void>;
  updateWindow: (windowId: number, props: { state?: string; focused?: boolean }) => Promise<void>;
  /** A `data:` URL of the window's visible tab. */
  captureVisibleTab: (windowId: number, format: "png" | "jpeg", quality: number | undefined) => Promise<string>;
  /** Sends a command to the tab's content script; rejects when there is none. */
  sendToPage: (tabId: number, command: PageCommand) => Promise<PageReply>;
  /** Runs a self-contained function in the tab's MAIN world. */
  runMain: <const A extends JsonValue[]>(tabId: number, func: (...args: A) => unknown, args: A) => Promise<unknown>;
  /** Runs user code in the MAIN world (userScripts, else a `<script>` element). */
  runUserScript: (tabId: number, code: string) => Promise<UserScriptOutcome>;
  notify: (request: NotificationRequest) => Promise<void>;
}

/** Live context the dispatcher reads per command. */
export interface DispatchContext {
  settings(): Settings;
  /** Whether the content script last reported the tab's document as visible. */
  pageVisible(tabId: number): boolean;
  /** §8.1/§8.2 screen light and screensaver. */
  screen: Pick<ScreenController, "screenOn" | "screenOff" | "configureScreensaver">;
  /** §8.3 webcam. */
  webcam: Pick<WebcamController, "configure" | "snapshot">;
}
