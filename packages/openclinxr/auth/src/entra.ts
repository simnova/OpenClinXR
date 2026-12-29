import { constants, createPublicKey, verify as verifySignature } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { verifyAuthToken } from "./jwt.js";
import type { AuthIdentity } from "./types.js";

const DEFAULT_AUTHORITY_BASE_URL = "https://login.microsoftonline.com";
const DEFAULT_CLOCK_TOLERANCE_SECONDS = 30;
const DEFAULT_CACHE_SECONDS = 600;
const DEFAULT_REFRESH_COOLDOWN_SECONDS = 60;
const DEFAULT_FETCH_TIMEOUT_MS = 5_000;
/** Known keys stay usable this long when Microsoft cannot be reached for a routine reload. */
const MAX_STALE_KEYS_MS = 24 * 60 * 60 * 1000;
const TENANT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Settings for accepting Microsoft Entra access tokens beside the API's own tokens. */
export type EntraVerifierSettings = {
  /** Directory (tenant) id; tokens whose `tid` differs are refused. */
  tenantId: string;
  /**
   * Client id of the API app registration. A token is for this API when its
   * audience is this id or `api://{id}` (the default Application ID URI form).
   */
  apiClientId: string;
  /** Authority base; sovereign clouds and test servers override it. */
  authorityBaseUrl?: string;
  /** Fetch used for discovery/JWKS documents (injectable for tests). */
  fetchFn?: typeof fetch;
  /** Clock skew tolerance in seconds for `exp`/`nbf`/`iat` (default 30). */
  clockToleranceSeconds?: number;
  /** How long discovery/JWKS may be reused before a routine reload (default 600 s). */
  cacheSeconds?: number;
  /** Minimum seconds between forced reloads for an unknown key id (default 60 s). */
  refreshCooldownSeconds?: number;
  /** Discovery/JWKS fetch timeout in milliseconds (default 5000). */
  fetchTimeoutMs?: number;
  /** Now override in unix seconds, for tests. */
  now?: () => number;
};

export type CreateBearerTokenVerifierInput = {
  /** HMAC secret for the API's own tokens (see `verifyAuthToken`). */
  secret: string;
  /** Entra settings; absent means RS256 tokens are refused and only own tokens work. */
  entra?: EntraVerifierSettings;
  /** Clock skew tolerance for own tokens when the Entra settings do not set one. */
  clockToleranceSeconds?: number;
};

export type BearerTokenVerification =
  | { ok: true; identity: AuthIdentity; expiresAt: number }
  | { ok: false; error: "invalid_token" | "token_expired" | "invalid_claims" | "entra_role_required" };

export type BearerTokenVerifier = {
  verify(token: string): Promise<BearerTokenVerification>;
};

type CachedKeys = {
  issuer: string;
  fetchedAtMs: number;
  keysById: ReadonlyMap<string, KeyObject>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeJsonSegment(segment: string): unknown {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as unknown;
}

/**
 * Create the one bearer-token verifier the API uses. The header `alg` only
 * chooses which verifier runs; each verifier then strictly checks its own
 * algorithm, so a token of one kind can never pass as the other kind: an
 * HS256 token signed with an Entra public key fails the HMAC check against
 * the API secret, and an RS256 token fails when Entra is not configured.
 * Error codes are fixed and never include the secret or the token.
 */
export function createBearerTokenVerifier(input: CreateBearerTokenVerifierInput): BearerTokenVerifier {
  if (typeof input.secret !== "string" || input.secret.trim().length === 0) {
    throw new Error("auth_secret_required");
  }
  const ownTolerance = input.clockToleranceSeconds;
  const entraVerifier = input.entra === undefined ? undefined : createEntraVerifier(input.entra);

  return {
    async verify(token: string): Promise<BearerTokenVerification> {
      if (typeof token !== "string" || token.length === 0) {
        return { ok: false, error: "invalid_token" };
      }
      const parts = token.split(".");
      if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
        return { ok: false, error: "invalid_token" };
      }
      let alg: unknown;
      try {
        const header = decodeJsonSegment(parts[0] as string);
        alg = isRecord(header) ? header["alg"] : undefined;
      } catch {
        return { ok: false, error: "invalid_token" };
      }
      if (alg === "HS256") {
        const verified = verifyAuthToken({
          token,
          secret: input.secret,
          ...(ownTolerance !== undefined ? { clockToleranceSeconds: ownTolerance } : {}),
        });
        return verified.ok
          ? { ok: true, identity: verified.identity, expiresAt: verified.expiresAt }
          : { ok: false, error: verified.error };
      }
      if (alg === "RS256") {
        if (entraVerifier === undefined) {
          return { ok: false, error: "invalid_token" };
        }
        return entraVerifier.verify(token);
      }
      return { ok: false, error: "invalid_token" };
    },
  };
}

function createEntraVerifier(settings: EntraVerifierSettings): BearerTokenVerifier {
  const tenantId = typeof settings.tenantId === "string" ? settings.tenantId.trim() : "";
  if (tenantId.length === 0) {
    throw new Error("entra_tenant_id_required");
  }
  if (!TENANT_ID_PATTERN.test(tenantId)) {
    throw new Error("entra_tenant_id_invalid");
  }
  const apiClientId = typeof settings.apiClientId === "string" ? settings.apiClientId.trim() : "";
  if (apiClientId.length === 0) {
    throw new Error("entra_api_client_id_required");
  }
  const authorityBaseUrl = (settings.authorityBaseUrl ?? DEFAULT_AUTHORITY_BASE_URL).replace(/\/+$/, "");
  let authorityOrigin: string;
  try {
    const authority = new URL(authorityBaseUrl);
    if (authority.protocol !== "https:" && authority.protocol !== "http:") {
      throw new Error("entra_authority_invalid");
    }
    authorityOrigin = authority.origin;
  } catch {
    throw new Error("entra_authority_invalid");
  }
  const issuer = `${authorityBaseUrl}/${encodeURIComponent(tenantId)}/v2.0`;
  const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
  const fetcher = settings.fetchFn ?? fetch;
  const tolerance = settings.clockToleranceSeconds ?? DEFAULT_CLOCK_TOLERANCE_SECONDS;
  const cacheMs = Math.max(0, settings.cacheSeconds ?? DEFAULT_CACHE_SECONDS) * 1000;
  const cooldownMs = Math.max(0, settings.refreshCooldownSeconds ?? DEFAULT_REFRESH_COOLDOWN_SECONDS) * 1000;
  const timeoutMs = settings.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const nowSeconds = settings.now ?? ((): number => Math.floor(Date.now() / 1000));

  let cached: CachedKeys | undefined;
  let lastForcedRefreshAtMs = 0;
  let inflight: Promise<CachedKeys> | undefined;

  async function fetchJson(url: string): Promise<unknown> {
    const response = await fetcher(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new Error("entra_discovery_unavailable");
    }
    return response.json() as Promise<unknown>;
  }

  async function loadKeys(force: boolean): Promise<CachedKeys> {
    const atMs = Date.now();
    if (cached !== undefined && !force && atMs - cached.fetchedAtMs < cacheMs) {
      return cached;
    }
    if (force && cached !== undefined && atMs - lastForcedRefreshAtMs < cooldownMs) {
      return cached;
    }
    if (inflight !== undefined) {
      return inflight;
    }
    if (force) {
      // Counted when it starts, so a failing key server is not asked again for every bad token.
      lastForcedRefreshAtMs = atMs;
    }
    inflight = (async (): Promise<CachedKeys> => {
      try {
        const discovery = await fetchJson(discoveryUrl);
        if (!isRecord(discovery) || discovery["issuer"] !== issuer || typeof discovery["jwks_uri"] !== "string") {
          throw new Error("entra_discovery_invalid");
        }
        const jwksUri = new URL(discovery["jwks_uri"]);
        if ((jwksUri.protocol !== "https:" && jwksUri.protocol !== "http:") || jwksUri.origin !== authorityOrigin) {
          throw new Error("entra_discovery_invalid");
        }
        const jwks = await fetchJson(jwksUri.toString());
        if (!isRecord(jwks) || !Array.isArray(jwks["keys"])) {
          throw new Error("entra_discovery_invalid");
        }
        const keysById = new Map<string, KeyObject>();
        for (const entry of jwks["keys"] as unknown[]) {
          if (!isRecord(entry) || entry["kty"] !== "RSA" || typeof entry["kid"] !== "string" || entry["kid"].length === 0) {
            continue;
          }
          if (entry["use"] !== undefined && entry["use"] !== "sig") {
            continue;
          }
          if (entry["alg"] !== undefined && entry["alg"] !== "RS256") {
            continue;
          }
          if (typeof entry["n"] !== "string" || entry["n"].length === 0 || typeof entry["e"] !== "string" || entry["e"].length === 0) {
            continue;
          }
          try {
            keysById.set(
              entry["kid"],
              createPublicKey({
                key: { kty: "RSA", n: entry["n"], e: entry["e"] },
                format: "jwk",
              }),
            );
          } catch {
            // A malformed published key is skipped; tokens naming it stay refused.
          }
        }
        const loaded: CachedKeys = { issuer, fetchedAtMs: Date.now(), keysById };
        cached = loaded;
        return loaded;
      } catch (error) {
        if (cached !== undefined && Date.now() - cached.fetchedAtMs < MAX_STALE_KEYS_MS) {
          return cached;
        }
        throw error;
      } finally {
        inflight = undefined;
      }
    })();
    return inflight;
  }

  async function keyFor(kid: string): Promise<KeyObject | undefined> {
    const first = await loadKeys(false);
    const known = first.keysById.get(kid);
    if (known !== undefined) {
      return known;
    }
    const refreshed = await loadKeys(true);
    return refreshed.keysById.get(kid);
  }

  return {
    async verify(token: string): Promise<BearerTokenVerification> {
      const parts = token.split(".");
      if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
        return { ok: false, error: "invalid_token" };
      }
      const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
      let header: unknown;
      let payload: unknown;
      try {
        header = decodeJsonSegment(encodedHeader);
        payload = decodeJsonSegment(encodedPayload);
      } catch {
        return { ok: false, error: "invalid_token" };
      }
      if (!isRecord(header) || header["alg"] !== "RS256" || typeof header["kid"] !== "string" || header["kid"].length === 0) {
        return { ok: false, error: "invalid_token" };
      }
      if (header["typ"] !== undefined && header["typ"] !== "JWT") {
        return { ok: false, error: "invalid_token" };
      }
      if (!isRecord(payload)) {
        return { ok: false, error: "invalid_claims" };
      }

      let key: KeyObject | undefined;
      try {
        key = await keyFor(header["kid"]);
      } catch {
        return { ok: false, error: "invalid_token" };
      }
      if (key === undefined) {
        return { ok: false, error: "invalid_token" };
      }
      let signatureOk = false;
      try {
        signatureOk = verifySignature(
          "RSA-SHA256",
          Buffer.from(`${encodedHeader}.${encodedPayload}`, "utf8"),
          { key, padding: constants.RSA_PKCS1_PADDING },
          Buffer.from(encodedSignature, "base64url"),
        );
      } catch {
        signatureOk = false;
      }
      if (!signatureOk) {
        return { ok: false, error: "invalid_token" };
      }

      if (payload["iss"] !== issuer || payload["tid"] !== tenantId) {
        return { ok: false, error: "invalid_claims" };
      }
      const audience = payload["aud"];
      const audiences = typeof audience === "string" ? [audience] : Array.isArray(audience) ? audience : [];
      if (!audiences.some((value) => value === apiClientId || value === `api://${apiClientId}`)) {
        return { ok: false, error: "invalid_claims" };
      }
      const exp = payload["exp"];
      if (typeof exp !== "number" || !Number.isFinite(exp)) {
        return { ok: false, error: "invalid_claims" };
      }
      const now = nowSeconds();
      if (!Number.isFinite(now)) {
        return { ok: false, error: "invalid_claims" };
      }
      if (now > exp + tolerance) {
        return { ok: false, error: "token_expired" };
      }
      const nbf = payload["nbf"];
      if (nbf !== undefined && (typeof nbf !== "number" || !Number.isFinite(nbf))) {
        return { ok: false, error: "invalid_claims" };
      }
      if (typeof nbf === "number" && now + tolerance < nbf) {
        return { ok: false, error: "invalid_token" };
      }
      const iat = payload["iat"];
      if (iat !== undefined && (typeof iat !== "number" || !Number.isFinite(iat))) {
        return { ok: false, error: "invalid_claims" };
      }
      if (typeof iat === "number" && iat > now + tolerance) {
        return { ok: false, error: "invalid_token" };
      }
      const oid = payload["oid"];
      if (typeof oid !== "string" || oid.trim().length === 0) {
        return { ok: false, error: "invalid_claims" };
      }

      const roles = Array.isArray(payload["roles"]) ? payload["roles"].filter((value): value is string => typeof value === "string") : [];
      const role = roles.includes("Admin") ? "admin" : roles.includes("Faculty") ? "faculty" : undefined;
      if (role === undefined) {
        return { ok: false, error: "entra_role_required" };
      }
      return { ok: true, identity: { subject: oid, role }, expiresAt: exp };
    },
  };
}
