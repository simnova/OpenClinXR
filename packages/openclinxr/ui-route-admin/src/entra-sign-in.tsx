import { useEffect, useState } from "react";
import type { ReactElement } from "react";

/**
 * Microsoft Entra sign-in for the admin app (SIGN4): the authorization code
 * flow with PKCE, in the browser, with no client secret and no extra
 * dependency. The access token and the display name live in memory and in
 * sessionStorage only. The display name comes from the ID token and is
 * shown for the person; it is never used as a role — the API decides roles
 * from the access token's app roles. Errors are one plain code and never
 * carry a token, a code or a secret.
 */

const PENDING_KEY = "openclinxr.entra.pending";
const SESSION_KEY = "openclinxr.entra.session";
const DEFAULT_AUTHORITY_BASE_URL = "https://login.microsoftonline.com";

export type EntraSignInConfig = {
  tenantId: string;
  /** Client id of the browser (SPA) app registration. */
  spaClientId: string;
  /** Client id of the API app registration; the scope is `api://{id}/access`. */
  apiClientId: string;
  authorityBaseUrl?: string;
  redirectUri?: string;
};

type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

type EntraSignInDeps = {
  storage?: StorageLike;
  fetchFn?: typeof fetch;
  navigate?: (url: string) => void;
  replaceUrl?: ((url: string) => void) | undefined;
  randomBytes?: (length: number) => Uint8Array;
  digestSha256Base64Url?: (text: string) => Promise<string>;
  now?: () => number;
  href?: string;
  origin?: string;
};

type EntraSession = {
  accessToken: string;
  displayName: string;
  expiresAt: number;
};

const SIGN_IN_FAILED = "entra_sign_in_failed";

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function decodeJwtPayload(token: string): Record<string, unknown> | undefined {
  const segment = token.split(".")[1];
  if (segment === undefined) {
    return undefined;
  }
  try {
    const padded = segment.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(segment.length / 4) * 4, "=");
    const parsed: unknown = JSON.parse(atob(padded));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

async function defaultDigestSha256Base64Url(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return base64UrlEncode(new Uint8Array(digest));
}

function defaultRandomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

function memoryStorage(): StorageLike {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function defaultStorage(): StorageLike {
  try {
    const storage = globalThis.sessionStorage;
    if (storage !== undefined) {
      return storage;
    }
  } catch {
    // Storage can throw when the page runs sandboxed; memory is the fallback.
  }
  return memoryStorage();
}

export function createEntraSignIn(config: EntraSignInConfig, deps: EntraSignInDeps = {}) {
  const tenantId = config.tenantId.trim();
  const spaClientId = config.spaClientId.trim();
  const apiClientId = config.apiClientId.trim();
  if (tenantId.length === 0) {
    throw new Error("entra_tenant_id_required");
  }
  if (spaClientId.length === 0) {
    throw new Error("entra_spa_client_id_required");
  }
  if (apiClientId.length === 0) {
    throw new Error("entra_api_client_id_required");
  }
  const authorityBaseUrl = (config.authorityBaseUrl ?? DEFAULT_AUTHORITY_BASE_URL).replace(/\/+$/, "");
  const origin = deps.origin ?? globalThis.location?.origin ?? "http://localhost:5173";
  const redirectUri = config.redirectUri ?? `${origin}/`;
  const scope = `openid profile api://${apiClientId}/access`;
  const storage = deps.storage ?? defaultStorage();
  const fetcher = deps.fetchFn ?? fetch;
  const navigate = deps.navigate ?? ((url: string) => {
    globalThis.location.href = url;
  });
  const randomBytes = deps.randomBytes ?? defaultRandomBytes;
  const digest = deps.digestSha256Base64Url ?? defaultDigestSha256Base64Url;
  const nowMs = deps.now ?? ((): number => Date.now());
  const listeners = new Set<() => void>();
  let memorySession: EntraSession | undefined;

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function readStoredSession(): EntraSession | undefined {
    let raw: string | null;
    try {
      raw = storage.getItem(SESSION_KEY);
    } catch {
      return undefined;
    }
    if (raw === null) {
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed !== "object" || parsed === null || Array.isArray(parsed)
        || typeof (parsed as EntraSession).accessToken !== "string"
        || typeof (parsed as EntraSession).displayName !== "string"
        || typeof (parsed as EntraSession).expiresAt !== "number"
      ) {
        return undefined;
      }
      const session = parsed as EntraSession;
      if (session.accessToken.trim().length === 0 || !Number.isFinite(session.expiresAt)) {
        return undefined;
      }
      return session;
    } catch {
      return undefined;
    }
  }

  function clearSession(): void {
    memorySession = undefined;
    try {
      storage.removeItem(SESSION_KEY);
    } catch {
      // Nothing to clear in a storage that refused the write.
    }
  }

  function getSession(): EntraSession | undefined {
    const session = memorySession ?? readStoredSession();
    if (session === undefined) {
      return undefined;
    }
    if (Math.floor(nowMs() / 1000) >= session.expiresAt) {
      clearSession();
      return undefined;
    }
    memorySession = session;
    return session;
  }

  async function signIn(): Promise<void> {
    const verifier = base64UrlEncode(randomBytes(32));
    const state = base64UrlEncode(randomBytes(16));
    const nonce = base64UrlEncode(randomBytes(16));
    const challenge = await digest(verifier);
    const pending = { verifier, state, nonce };
    try {
      storage.setItem(PENDING_KEY, JSON.stringify(pending));
    } catch {
      throw new Error(SIGN_IN_FAILED);
    }
    const url = new URL(`${authorityBaseUrl}/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize`);
    url.searchParams.set("client_id", spaClientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_mode", "query");
    url.searchParams.set("scope", scope);
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    navigate(url.toString());
  }

  async function completeCallbackIfPresent(): Promise<EntraSession | undefined> {
    const href = deps.href ?? globalThis.location?.href ?? "";
    let callback: URL;
    try {
      callback = new URL(href);
    } catch {
      return undefined;
    }
    const code = callback.searchParams.get("code");
    const state = callback.searchParams.get("state");
    const error = callback.searchParams.get("error");
    if (code === null && state === null && error === null) {
      return undefined;
    }
    let pending: { verifier: string; state: string; nonce: string } | undefined;
    try {
      const raw = storage.getItem(PENDING_KEY);
      storage.removeItem(PENDING_KEY);
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === "object" && parsed !== null) {
          pending = parsed as { verifier: string; state: string; nonce: string };
        }
      }
    } catch {
      pending = undefined;
    }
    if (error !== null || code === null || state === null || pending === undefined || state !== pending.state) {
      throw new Error(SIGN_IN_FAILED);
    }
    const body = new URLSearchParams({
      client_id: spaClientId,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: pending.verifier,
      scope,
    });
    let tokenResponse: { access_token?: unknown; id_token?: unknown; expires_in?: unknown };
    try {
      const response = await fetcher(`${authorityBaseUrl}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      if (!response.ok) {
        throw new Error(SIGN_IN_FAILED);
      }
      tokenResponse = (await response.json()) as typeof tokenResponse;
    } catch {
      throw new Error(SIGN_IN_FAILED);
    }
    const accessToken = typeof tokenResponse.access_token === "string" ? tokenResponse.access_token : "";
    if (accessToken.length === 0) {
      throw new Error(SIGN_IN_FAILED);
    }
    let displayName = "Signed in";
    if (typeof tokenResponse.id_token === "string") {
      const claims = decodeJwtPayload(tokenResponse.id_token);
      if (claims !== undefined) {
        if (claims["nonce"] !== undefined && claims["nonce"] !== pending.nonce) {
          throw new Error(SIGN_IN_FAILED);
        }
        const name = claims["name"];
        const preferred = claims["preferred_username"];
        if (typeof name === "string" && name.trim().length > 0) {
          displayName = name;
        } else if (typeof preferred === "string" && preferred.trim().length > 0) {
          displayName = preferred;
        }
      }
    }
    const accessExp = decodeJwtPayload(accessToken)?.["exp"];
    const expiresAt = typeof accessExp === "number" && Number.isFinite(accessExp)
      ? accessExp
      : Math.floor(nowMs() / 1000) + (typeof tokenResponse.expires_in === "number" && Number.isFinite(tokenResponse.expires_in) ? tokenResponse.expires_in : 3600);
    const session: EntraSession = { accessToken, displayName, expiresAt };
    memorySession = session;
    try {
      storage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch {
      // Memory still holds the session for this page.
    }
    callback.searchParams.delete("code");
    callback.searchParams.delete("state");
    callback.searchParams.delete("error");
    callback.searchParams.delete("error_description");
    const stripped = callback.toString();
    if (deps.replaceUrl !== undefined) {
      deps.replaceUrl(stripped);
    } else {
      try {
        globalThis.history?.replaceState(null, "", stripped);
      } catch {
        // The code has been exchanged; a failed URL tidy changes nothing.
      }
    }
    notify();
    return session;
  }

  function signOut(): void {
    clearSession();
    try {
      storage.removeItem(PENDING_KEY);
    } catch {
      // See clearSession.
    }
    notify();
  }

  return Object.freeze({
    signIn,
    completeCallbackIfPresent,
    getSession,
    getAccessToken: (): string | undefined => getSession()?.accessToken,
    signOut,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}

export function MicrosoftSignInControl({ signIn }: { signIn: ReturnType<typeof createEntraSignIn> }): ReactElement {
  const [session, setSession] = useState(() => signIn.getSession());
  const [failed, setFailed] = useState(false);

  useEffect(() => signIn.subscribe(() => {
    setSession(signIn.getSession());
  }), [signIn]);

  useEffect(() => {
    let cancelled = false;
    signIn.completeCallbackIfPresent()
      .then((completed) => {
        if (!cancelled && completed !== undefined) {
          setSession(completed);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [signIn]);

  if (session !== undefined) {
    return (
      <span>
        <span>{session.displayName}</span>{" "}
        <button
          type="button"
          onClick={() => {
            signIn.signOut();
            setSession(undefined);
          }}
        >
          Sign out
        </button>
      </span>
    );
  }
  return (
    <span>
      {failed ? <span role="alert">Sign-in did not finish. Try again.</span> : null}
      <button
        type="button"
        onClick={() => {
          setFailed(false);
          void signIn.signIn().catch(() => setFailed(true));
        }}
      >
        Sign in with Microsoft
      </button>
    </span>
  );
}
