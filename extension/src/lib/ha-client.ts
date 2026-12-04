/**
 * The single HA connection (§1, §3): subscribes `browser_control/connect`, sends the full state on
 * every (re)connect, then partial updates, results and events. Keepalive ping every 20 s.
 */
import type { ConnectionPhase } from "./messages.js";
import { errorText, type Logger } from "./log.js";
import { parseSubscriptionEvent, type CommandEvent, type JsonObject, type StateUpdate } from "./protocol.js";
import type { StateReporter } from "./state.js";

export const PING_INTERVAL_MS = 20_000;
/** Retry delay for a failed `connect` (e.g. HA still starting: `unknown_command` / `not_found`). */
export const RESUBSCRIBE_DELAY_MS = 10_000;

/** A WebSocket command; `id` is added by the library. */
export interface HaMessage {
  type: string;
  [key: string]: unknown;
}

type ConnectionEvent = "ready" | "disconnected" | "reconnect-error";

/** The parts of home-assistant-js-websocket's `Connection` used here. */
export interface HaConnection {
  readonly haVersion: string;
  subscribeMessage(callback: (event: unknown) => void, message: HaMessage, options: { resubscribe: boolean }): Promise<() => Promise<void>>;
  sendMessagePromise(message: HaMessage): Promise<unknown>;
  addEventListener(event: ConnectionEvent, listener: () => void): void;
  removeEventListener(event: ConnectionEvent, listener: () => void): void;
  ping(): Promise<unknown>;
  close(): void;
  currentUser(): Promise<string | null>;
}

export interface Identity {
  browser_id: string;
  name: string;
  version: string;
  capabilities: string[];
}

export interface HaClientOptions {
  open: () => Promise<HaConnection>;
  identity: () => Identity;
  onCommand: (command: CommandEvent) => void;
  onStatus: (phase: ConnectionPhase, detail: string) => void;
  onUser: (user: string | null) => void;
  /** Long-lived across reconnects and client restarts; its sender must call `sendUpdate`. */
  reporter: StateReporter;
  log: Logger;
}

export class HaClient {
  readonly reporter: StateReporter;
  private connection: HaConnection | undefined;
  private unsubscribe: (() => Promise<void>) | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private readonly onReady = (): void => {
    void this.subscribeOrRetry();
  };
  private readonly onDisconnected = (): void => {
    this.clearRetry();
    this.reporter.disconnected();
    this.unsubscribe = undefined;
    this.options.onStatus("disconnected", "connection lost, reconnecting");
  };

  constructor(private readonly options: HaClientOptions) {
    this.reporter = options.reporter;
  }

  /** Re-read after an await: `stop()` may have run meanwhile. */
  private isStopped(): boolean {
    return this.stopped;
  }

  get haVersion(): string {
    return this.connection?.haVersion ?? "";
  }

  get active(): boolean {
    return this.connection !== undefined && !this.stopped;
  }

  /** Opens the connection and subscribes. Resolves once subscribed (or rejects). */
  async start(): Promise<void> {
    this.stopped = false;
    this.options.onStatus("connecting", "");
    const connection = await this.options.open();
    if (this.isStopped()) {
      connection.close();
      return;
    }
    this.connection = connection;
    connection.addEventListener("ready", this.onReady);
    connection.addEventListener("disconnected", this.onDisconnected);
    this.pingTimer = setInterval(() => {
      connection.ping().catch((error: unknown) => {
        this.options.log.debug("ping failed", errorText(error));
      });
    }, PING_INTERVAL_MS);
    await this.subscribeOrRetry();
  }

  /** Tears down everything `start` set up. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.clearRetry();
    if (this.pingTimer !== undefined) clearInterval(this.pingTimer);
    this.pingTimer = undefined;
    this.reporter.disconnected();
    const connection = this.connection;
    this.connection = undefined;
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = undefined;
    if (connection === undefined) return;
    connection.removeEventListener("ready", this.onReady);
    connection.removeEventListener("disconnected", this.onDisconnected);
    if (unsubscribe !== undefined) {
      await unsubscribe().catch((error: unknown) => {
        this.options.log.debug("unsubscribe failed", errorText(error));
      });
    }
    connection.close();
  }

  async sendUpdate(data: StateUpdate): Promise<void> {
    await this.send({ type: "browser_control/update", browser_id: this.options.identity().browser_id, data: { ...data } });
  }

  async send(message: HaMessage): Promise<unknown> {
    if (this.connection === undefined) throw new Error("not connected");
    return this.connection.sendMessagePromise(message);
  }

  async sendResult(commandId: string, outcome: { success: true; result?: JsonObject } | { success: false; error: string }): Promise<void> {
    await this.send({ type: "browser_control/result", browser_id: this.options.identity().browser_id, command_id: commandId, ...outcome });
  }

  async sendEvent(event: string, data: JsonObject): Promise<void> {
    await this.send({ type: "browser_control/event", browser_id: this.options.identity().browser_id, event, data });
  }

  /** §8.3 `browser_control/frame`. */
  async sendFrame(kind: "webcam", mime: string, image: string): Promise<void> {
    await this.send({ type: "browser_control/frame", browser_id: this.options.identity().browser_id, kind, mime, image });
  }

  async changeBrowserId(current: string, next: string): Promise<void> {
    await this.send({ type: "browser_control/change_browser_id", current_browser_id: current, new_browser_id: next });
  }

  private clearRetry(): void {
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  /**
   * The socket can be up while the integration is not (HA still starting, entry reloading): the
   * library only fires "ready" again after a socket loss, so a failed `connect` is retried here.
   */
  private async subscribeOrRetry(): Promise<void> {
    this.clearRetry();
    try {
      await this.subscribe();
    } catch (error) {
      this.options.onStatus("error", errorText(error));
      const connection = this.connection;
      if (this.stopped || connection === undefined) return;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        if (this.connection === connection && !this.stopped) void this.subscribeOrRetry();
      }, RESUBSCRIBE_DELAY_MS);
    }
  }

  /** `browser_control/connect` + full state; runs on start and on every library "ready". */
  private async subscribe(): Promise<void> {
    const connection = this.connection;
    if (connection === undefined || this.stopped) return;
    const identity = this.options.identity();
    this.unsubscribe = await connection.subscribeMessage(
      (raw) => {
        this.handleEvent(raw);
      },
      { type: "browser_control/connect", ...identity },
      { resubscribe: false },
    );
    this.options.onStatus("connected", "");
    const user = await connection.currentUser().catch(() => null);
    this.options.onUser(user);
    this.reporter.set({ currentUser: user });
    await this.reporter.connected();
  }

  private handleEvent(raw: unknown): void {
    const event = parseSubscriptionEvent(raw);
    if (event === undefined) {
      this.options.log.warn("ignoring malformed subscription event");
      return;
    }
    if (event.type === "replaced") {
      this.unsubscribe = undefined;
      this.reporter.disconnected();
      this.options.onStatus("replaced", "another connection with this browser_id took over");
      return;
    }
    this.options.onCommand(event);
  }
}
