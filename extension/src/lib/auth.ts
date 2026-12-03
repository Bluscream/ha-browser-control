/**
 * HA authentication (§1): long-lived token, or OAuth via `/auth/authorize` with
 * `identity.launchWebAuthFlow`. client_id is the extension's redirect URL origin, so HA accepts the
 * redirect_uri on the same host without fetching anything.
 */
import { Auth, createLongLivedTokenAuth, genExpires } from "home-assistant-js-websocket";
import type { OAuthTokens, Settings } from "./settings.js";

/** `https://<id>.chromiumapp.org/` (Chrome) or `https://<hash>.extensions.allizom.org/` (Firefox). */
export function oauthClientId(redirectUrl: string): string {
  return `${new URL(redirectUrl).origin}/`;
}

export function authorizeUrl(haUrl: string, redirectUrl: string, state: string): string {
  const url = new URL(`${haUrl}/auth/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", oauthClientId(redirectUrl));
  url.searchParams.set("redirect_uri", redirectUrl);
  url.searchParams.set("state", state);
  return url.toString();
}

/** Reads `code` from the final redirect, checking `state`. */
export function codeFromRedirect(responseUrl: string, state: string): string {
  const params = new URL(responseUrl).searchParams;
  if (params.get("state") !== state) throw new Error("Sign-in answered with a different state; try again.");
  const code = params.get("code");
  if (code === null || code === "") throw new Error(params.get("error") ?? "Sign-in returned no code.");
  return code;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

function isTokenResponse(value: unknown): value is TokenResponse {
  if (typeof value !== "object" || value === null) return false;
  const raw: Record<string, unknown> = { ...value };
  return typeof raw.access_token === "string" && typeof raw.refresh_token === "string" && typeof raw.expires_in === "number";
}

/** Exchanges the authorization code at `/auth/token`. */
export async function exchangeCode(
  haUrl: string,
  clientId: string,
  code: string,
  fetcher: typeof fetch = fetch,
): Promise<OAuthTokens> {
  const response = await fetcher(`${haUrl}/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: clientId }),
  });
  if (!response.ok) throw new Error(`Home Assistant refused the sign-in (HTTP ${String(response.status)}).`);
  const body: unknown = await response.json();
  if (!isTokenResponse(body)) throw new Error("Unexpected token response from Home Assistant.");
  return {
    hassUrl: haUrl,
    clientId,
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    expires_in: body.expires_in,
    expires: genExpires(body.expires_in),
  };
}

/** The library `Auth` for the stored credentials: OAuth tokens for this HA URL win over the LLAT. */
export function buildAuth(
  settings: Pick<Settings, "haUrl" | "token">,
  oauth: OAuthTokens | undefined,
  saveTokens: (tokens: OAuthTokens) => void,
): Auth | undefined {
  if (settings.haUrl === "") return undefined;
  if (oauth?.hassUrl === settings.haUrl) {
    return new Auth({ ...oauth }, (data) => {
      if (data?.clientId != null) saveTokens({ ...data, clientId: data.clientId });
    });
  }
  if (settings.token === "") return undefined;
  return createLongLivedTokenAuth(settings.haUrl, settings.token);
}
