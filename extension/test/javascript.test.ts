import { beforeEach, describe, expect, it } from "vitest";
import { CommandDispatcher } from "../src/lib/commands.js";
import { checkJavascriptAllowed, javascriptPermissionOrigins, normaliseOrigin } from "../src/lib/javascript.js";
import { CommandError } from "../src/lib/protocol.js";
import { DEFAULT_SETTINGS } from "../src/lib/settings.js";
import { setup, type FakeSetup } from "./fakes.js";

function code(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof CommandError) return error.code;
    throw error;
  }
  return undefined;
}

describe("javascript gating", () => {
  it("is off by default", () => {
    expect(DEFAULT_SETTINGS.allowJavascript).toBe(false);
    expect(code(() => { checkJavascriptAllowed(DEFAULT_SETTINGS, "https://a.example/"); })).toBe("javascript_disabled");
  });

  it("an empty allowlist allows every page once enabled", () => {
    expect(code(() => { checkJavascriptAllowed({ allowJavascript: true, javascriptOrigins: [] }, "https://a.example/x"); })).toBeUndefined();
  });

  it("the allowlist compares origins", () => {
    const settings = { allowJavascript: true, javascriptOrigins: ["https://a.example/some/path", "http://b.example:8080"] };
    expect(code(() => { checkJavascriptAllowed(settings, "https://a.example/other"); })).toBeUndefined();
    expect(code(() => { checkJavascriptAllowed(settings, "http://b.example:8080/"); })).toBeUndefined();
    expect(code(() => { checkJavascriptAllowed(settings, "http://a.example/"); })).toBe("origin_not_allowed");
    expect(code(() => { checkJavascriptAllowed(settings, undefined); })).toBe("origin_not_allowed");
  });

  it("asks for the allowlist's hosts only, else all URLs", () => {
    expect(javascriptPermissionOrigins(["https://a.example/x"])).toEqual(["https://a.example/*"]);
    expect(javascriptPermissionOrigins([])).toEqual(["<all_urls>"]);
    expect(normaliseOrigin("javascript:alert(1)")).toBeUndefined();
  });
});

describe("javascript command", () => {
  let env: FakeSetup;
  let dispatcher: CommandDispatcher;

  beforeEach(async () => {
    env = await setup(["https://a.example/", "https://b.example/"]);
    dispatcher = new CommandDispatcher(env.platform, env.context);
  });

  const failure = async (data: Record<string, string>) => dispatcher.run("javascript", data, "c").then(() => "ok", (error: unknown) => (error instanceof CommandError ? error.code : String(error)));

  it("refuses while disabled and never runs the code", async () => {
    expect(await failure({ code: "1" })).toBe("javascript_disabled");
    expect(env.platform.runUserScript).not.toHaveBeenCalled();
  });

  it("runs when enabled and the origin is allowed", async () => {
    env.context.current = { ...env.context.current, allowJavascript: true, javascriptOrigins: ["https://a.example"] };
    expect(await failure({ code: "document.title = 'x'" })).toBe("ok");
    expect(env.platform.runUserScript).toHaveBeenCalledWith(0, "document.title = 'x'");
    expect(await failure({ code: "1", tab_id: "1" })).toBe("origin_not_allowed");
  });

  it("reports csp_blocked from the fallback injection", async () => {
    env.context.current = { ...env.context.current, allowJavascript: true };
    env.platform.runUserScript = () => Promise.resolve("csp_blocked");
    expect(await failure({ code: "1" })).toBe("csp_blocked");
  });
});
