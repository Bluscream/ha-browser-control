import { describe, expect, it } from "vitest";
import { authorizeUrl, buildAuth, codeFromRedirect, exchangeCode, oauthClientId } from "../src/lib/auth.js";

const REDIRECT = "https://abcdefgh.chromiumapp.org/";

describe("OAuth", () => {
  it("uses the redirect URL origin as client_id", () => {
    expect(oauthClientId("https://abc.extensions.allizom.org/cb")).toBe("https://abc.extensions.allizom.org/");
    const url = new URL(authorizeUrl("https://ha.example", REDIRECT, "s1"));
    expect(url.pathname).toBe("/auth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({ response_type: "code", client_id: REDIRECT, redirect_uri: REDIRECT, state: "s1" });
  });

  it("checks state and reads the code", () => {
    expect(codeFromRedirect(`${REDIRECT}?code=abc&state=s1`, "s1")).toBe("abc");
    expect(() => codeFromRedirect(`${REDIRECT}?code=abc&state=evil`, "s1")).toThrow();
    expect(() => codeFromRedirect(`${REDIRECT}?state=s1&error=access_denied`, "s1")).toThrow("access_denied");
  });

  it("exchanges the code at /auth/token", async () => {
    const calls: { url: string; body: string }[] = [];
    const fetcher: typeof fetch = (input, init) => {
      const body = init?.body;
      calls.push({ url: input instanceof Request ? input.url : input.toString(), body: body instanceof URLSearchParams ? body.toString() : "" });
      return Promise.resolve(Response.json({ access_token: "at", refresh_token: "rt", expires_in: 1800, token_type: "Bearer" }));
    };
    const tokens = await exchangeCode("https://ha.example", REDIRECT, "abc", fetcher);
    expect(calls[0]?.url).toBe("https://ha.example/auth/token");
    expect(new URLSearchParams(calls[0]?.body).get("grant_type")).toBe("authorization_code");
    expect(tokens).toMatchObject({ hassUrl: "https://ha.example", clientId: REDIRECT, access_token: "at", refresh_token: "rt" });
  });

  it("prefers OAuth tokens for the same HA URL, else the long-lived token", () => {
    const oauth = { hassUrl: "https://ha.example", clientId: REDIRECT, access_token: "at", refresh_token: "rt", expires: Date.now() + 1e6, expires_in: 1800 };
    expect(buildAuth({ haUrl: "https://ha.example", token: "llat" }, oauth, () => undefined)?.accessToken).toBe("at");
    expect(buildAuth({ haUrl: "https://other.example", token: "llat" }, oauth, () => undefined)?.accessToken).toBe("llat");
    expect(buildAuth({ haUrl: "https://other.example", token: "" }, oauth, () => undefined)).toBeUndefined();
    expect(buildAuth({ haUrl: "", token: "llat" }, undefined, () => undefined)).toBeUndefined();
  });
});
