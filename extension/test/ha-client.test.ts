import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HaClient, PING_INTERVAL_MS, RESUBSCRIBE_DELAY_MS, type HaConnection, type HaMessage } from "../src/lib/ha-client.js";
import type { ConnectionPhase } from "../src/lib/messages.js";
import type { CommandEvent } from "../src/lib/protocol.js";
import { StateReporter } from "../src/lib/state.js";
import { silentLog } from "./fakes.js";

type Listener = () => void;

/** A stand-in for home-assistant-js-websocket's Connection. */
class FakeConnection implements HaConnection {
  haVersion = "2026.12.0";
  sent: HaMessage[] = [];
  subscriptions: { message: HaMessage; callback: (event: unknown) => void; closed: boolean }[] = [];
  listeners = new Map<string, Set<Listener>>();
  pings = 0;
  closed = false;

  subscribeMessage(callback: (event: unknown) => void, message: HaMessage): Promise<() => Promise<void>> {
    const entry = { message, callback, closed: false };
    this.subscriptions.push(entry);
    return Promise.resolve(() => {
      entry.closed = true;
      return Promise.resolve();
    });
  }
  sendMessagePromise(message: HaMessage): Promise<unknown> {
    this.sent.push(message);
    return Promise.resolve(null);
  }
  addEventListener(event: string, listener: Listener): void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
  }
  removeEventListener(event: string, listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }
  fire(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) listener();
  }
  ping(): Promise<unknown> {
    this.pings += 1;
    return Promise.resolve();
  }
  close(): void {
    this.closed = true;
  }
  currentUser(): Promise<string | null> {
    return Promise.resolve("Ada");
  }
}

describe("HaClient", () => {
  let connection: FakeConnection;
  let reporter: StateReporter;
  let client: HaClient;
  let commands: CommandEvent[];
  let phases: ConnectionPhase[];

  beforeEach(() => {
    vi.useFakeTimers();
    connection = new FakeConnection();
    commands = [];
    phases = [];
    reporter = new StateReporter((data) => client.sendUpdate(data), () => undefined);
    reporter.set({ path: "/lovelace", width: 800 });
    client = new HaClient({
      open: () => Promise.resolve(connection),
      identity: () => ({ browser_id: "browser_x", name: "Test", version: "0.1.0", capabilities: ["tabs"] }),
      onCommand: (command) => commands.push(command),
      onStatus: (phase) => phases.push(phase),
      onUser: () => undefined,
      reporter,
      log: silentLog,
    });
  });
  afterEach(async () => {
    await client.stop();
    reporter.dispose();
    vi.useRealTimers();
  });

  it("subscribes with connect and sends the full state", async () => {
    await client.start();
    expect(connection.subscriptions[0]?.message).toEqual({
      type: "browser_control/connect", browser_id: "browser_x", name: "Test", version: "0.1.0", capabilities: ["tabs"],
    });
    expect(connection.sent).toEqual([
      { type: "browser_control/update", browser_id: "browser_x", data: { path: "/lovelace", width: 800, currentUser: "Ada" } },
    ]);
    expect(phases).toEqual(["connecting", "connected"]);
  });

  it("retries connect while the integration is not loaded yet", async () => {
    let failures = 2;
    const original = connection.subscribeMessage.bind(connection);
    connection.subscribeMessage = (callback, message) => {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error("unknown_command"));
      }
      return original(callback, message);
    };
    await client.start();
    expect(phases).toContain("error");
    expect(connection.subscriptions).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_DELAY_MS);
    expect(connection.subscriptions).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_DELAY_MS);
    expect(connection.subscriptions).toHaveLength(1);
    expect(phases.at(-1)).toBe("connected");
  });

  it("re-sends connect and the full state after a reconnect", async () => {
    await client.start();
    connection.fire("disconnected");
    reporter.set({ width: 900 });
    connection.fire("ready");
    await vi.waitFor(() => { expect(connection.subscriptions).toHaveLength(2); });
    await vi.waitFor(() => { expect(connection.sent).toHaveLength(2); });
    expect(connection.subscriptions[1]?.message.type).toBe("browser_control/connect");
    expect(connection.sent[1]).toEqual({
      type: "browser_control/update", browser_id: "browser_x", data: { path: "/lovelace", width: 900, currentUser: "Ada" },
    });
  });

  it("hands commands to the runner and handles replaced", async () => {
    await client.start();
    const subscription = connection.subscriptions[0];
    subscription?.callback({ type: "command", command_id: "01J", command: "refresh", data: {}, want_result: false });
    expect(commands.map((c) => c.command)).toEqual(["refresh"]);
    subscription?.callback({ type: "replaced" });
    expect(phases.at(-1)).toBe("replaced");
  });

  it("pings every 20 s and tears everything down on stop", async () => {
    await client.start();
    vi.advanceTimersByTime(PING_INTERVAL_MS * 3);
    expect(connection.pings).toBe(3);
    await client.stop();
    vi.advanceTimersByTime(PING_INTERVAL_MS * 3);
    expect(connection.pings).toBe(3);
    expect(connection.closed).toBe(true);
    expect(connection.subscriptions[0]?.closed).toBe(true);
    expect([...connection.listeners.values()].every((set) => set.size === 0)).toBe(true);
  });

  it("sends results, events and browser_id changes", async () => {
    await client.start();
    await client.sendResult("01J", { success: false, error: "unsupported_command" });
    await client.sendEvent("popup_button", { tag: "t", button: "right" });
    await client.changeBrowserId("browser_x", "kitchen");
    expect(connection.sent.slice(1)).toEqual([
      { type: "browser_control/result", browser_id: "browser_x", command_id: "01J", success: false, error: "unsupported_command" },
      { type: "browser_control/event", browser_id: "browser_x", event: "popup_button", data: { tag: "t", button: "right" } },
      { type: "browser_control/change_browser_id", current_browser_id: "browser_x", new_browser_id: "kitchen" },
    ]);
  });
});
