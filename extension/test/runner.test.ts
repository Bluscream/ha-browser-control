import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommandDispatcher } from "../src/lib/commands.js";
import type { CommandEvent } from "../src/lib/protocol.js";
import { CommandRunner, type ResultSender } from "../src/lib/runner.js";
import { setup, silentLog, type FakeSetup } from "./fakes.js";

const command = (name: string, data: CommandEvent["data"], wantResult: boolean, id = name): CommandEvent => ({
  type: "command", command_id: id, command: name, data, want_result: wantResult,
});

describe("CommandRunner", () => {
  let env: FakeSetup;
  let results: Parameters<ResultSender>[];
  let runner: CommandRunner;

  beforeEach(async () => {
    env = await setup();
    results = [];
    runner = new CommandRunner(new CommandDispatcher(env.platform, env.context), (id, outcome) => {
      results.push([id, outcome]);
      return Promise.resolve();
    }, silentLog);
  });

  it("answers want_result with the result", async () => {
    await runner.enqueue(command("duplicate_tab", {}, true));
    expect(results).toEqual([["duplicate_tab", { success: true, result: { tab_id: 42 } }]]);
  });

  it("stays silent without want_result", async () => {
    await runner.enqueue(command("reload_tab", {}, false));
    expect(results).toEqual([]);
  });

  it("answers unknown commands with unsupported_command", async () => {
    await runner.enqueue(command("teleport", {}, true));
    expect(results).toEqual([["teleport", { success: false, error: "unsupported_command" }]]);
  });

  it("always answers screenshot (it feeds the camera entity)", async () => {
    await runner.enqueue(command("screenshot", {}, false));
    expect(results[0]?.[1]).toEqual({ success: true, result: { image: "QUJD", mime: "image/png" } });
  });

  it("always answers webcam_snapshot (it feeds the webcam camera)", async () => {
    await runner.enqueue(command("webcam_snapshot", {}, false));
    expect(results[0]?.[1]).toEqual({ success: true, result: { image: "SU1H", mime: "image/jpeg" } });
  });

  it("runs commands in arrival order", async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    env.platform.reloadTab = vi.fn(() => new Promise<void>((resolve) => {
      order.push("reload-start");
      release = () => {
        order.push("reload-end");
        resolve();
      };
    }));
    env.platform.goBack = vi.fn(() => {
      order.push("back");
      return Promise.resolve();
    });
    runner = new CommandRunner(new CommandDispatcher(env.platform, env.context), () => Promise.resolve(), silentLog);
    const first = runner.enqueue(command("reload_tab", {}, false));
    const second = runner.enqueue(command("go_back", {}, false));
    await vi.waitFor(() => { expect(order).toEqual(["reload-start"]); });
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["reload-start", "reload-end", "back"]);
  });
});
