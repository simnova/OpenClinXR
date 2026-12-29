import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import type { EntraVerifierSettings } from "@openclinxr/auth";

/** Environment bag consulted for the hosted/local auth decision. */
export type ApiAuthPostureEnvironment = Readonly<Record<string, string | undefined>>;

/** Entra options a composition root may supply; the environment supplies tenant and API client id. */
export type ApiEntraAuthOptions = {
  tenantId?: string;
  apiClientId?: string;
  authorityBaseUrl?: string;
  fetchFn?: typeof fetch;
  clockToleranceSeconds?: number;
  refreshCooldownSeconds?: number;
};

export type ApiAuthPosture = {
  readonly hosted: boolean;
  readonly secret: string;
  readonly allowDevDefaultIdentity: boolean;
  readonly entra: EntraVerifierSettings | undefined;
  /** Browser origins answered in hosted mode; empty only in local mode. */
  readonly corsAllowedOrigins: readonly string[];
};

const HOSTED_CORS_MESSAGE =
  "Hosted mode requires OPENCLINXR_CORS_ALLOWED_ORIGINS to name at least one allowed browser origin (comma separated).";

const ENTRA_HALF_CONFIGURED_MESSAGE =
  "Entra sign-in requires both OPENCLINXR_ENTRA_TENANT_ID and OPENCLINXR_ENTRA_API_CLIENT_ID to be set.";

const HOSTED_SECRET_MESSAGE =
  "Hosted mode requires OPENCLINXR_AUTH_SECRET to be set to a secret of at least 32 characters that is not the local development default.";

/**
 * Hosted means the process is not a developer's own machine: explicitly
 * opted in, running as production, or carrying a known Azure variable.
 * Read once at app-context creation — the single path the Node server, the
 * Bun server, the Mongo boot and the Azure bundle all start through — so no
 * request can change it after start-up.
 */
export function isHostedAuthEnvironment(environment: ApiAuthPostureEnvironment): boolean {
  return environment["OPENCLINXR_HOSTED"]?.trim() === "1"
    || environment["NODE_ENV"]?.trim() === "production"
    || nonEmpty(environment["WEBSITE_SITE_NAME"])
    || nonEmpty(environment["FUNCTIONS_WORKER_RUNTIME"]);
}

function nonEmpty(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** Hosted servers bind every interface; local servers stay on loopback. */
export function apiServerHostname(environment: ApiAuthPostureEnvironment): string {
  return isHostedAuthEnvironment(environment) ? "0.0.0.0" : "127.0.0.1";
}

/**
 * Resolve secret + dev-identity posture for one app instance.
 *
 * Secret precedence: `OPENCLINXR_AUTH_SECRET` from the environment wins over
 * the composition-code option, which wins over the local-dev default. In
 * hosted mode the dev identity is always off (an explicit option cannot
 * switch it back on) and an unusable secret fails start-up with a plain
 * message that never includes the secret's value.
 */
export function resolveApiAuthPosture(
  environment: ApiAuthPostureEnvironment,
  options: {
    readonly secret?: string;
    readonly allowDevDefaultIdentity?: boolean;
    readonly entra?: ApiEntraAuthOptions;
    readonly corsAllowedOrigins?: readonly string[];
  } = {},
): ApiAuthPosture {
  const hosted = isHostedAuthEnvironment(environment);
  const environmentSecret = environment["OPENCLINXR_AUTH_SECRET"];
  const secret = environmentSecret !== undefined && environmentSecret.length > 0
    ? environmentSecret
    : options.secret ?? DEFAULT_DEV_AUTH_SECRET;

  if (hosted && (secret.length < 32 || secret === DEFAULT_DEV_AUTH_SECRET)) {
    throw new Error(HOSTED_SECRET_MESSAGE);
  }

  const corsAllowedOrigins = resolveCorsAllowedOrigins(environment, options.corsAllowedOrigins);
  if (hosted && corsAllowedOrigins.length === 0) {
    throw new Error(HOSTED_CORS_MESSAGE);
  }

  return {
    hosted,
    secret,
    allowDevDefaultIdentity: hosted ? false : options.allowDevDefaultIdentity !== false,
    entra: resolveEntraSettings(environment, options.entra),
    corsAllowedOrigins,
  };
}

/**
 * Allowed browser origins come from the one comma-separated setting
 * OPENCLINXR_CORS_ALLOWED_ORIGINS; the composition option wins when given.
 * Entries are trimmed and a trailing slash is dropped, so an origin is
 * compared exactly as a browser sends it.
 */
function resolveCorsAllowedOrigins(
  environment: ApiAuthPostureEnvironment,
  option: readonly string[] | undefined,
): readonly string[] {
  const raw = option ?? (environment["OPENCLINXR_CORS_ALLOWED_ORIGINS"]?.split(",") ?? []);
  return raw
    .map((entry) => entry.trim().replace(/\/$/u, ""))
    .filter((entry) => entry.length > 0);
}

/**
 * Entra is on only when both settings are present; the composition option
 * wins per field over the environment, so server code can supply the
 * authority base (sovereign cloud or a test server) beside the env tenant
 * and client id. Exactly one of tenant/client id is a start-up error with a
 * plain message that names the variables and never prints their values.
 * Without Entra settings only the API's own tokens work.
 */
function resolveEntraSettings(
  environment: ApiAuthPostureEnvironment,
  options: ApiEntraAuthOptions | undefined,
): EntraVerifierSettings | undefined {
  const tenantId = options?.tenantId?.trim() || environment["OPENCLINXR_ENTRA_TENANT_ID"]?.trim() || undefined;
  const apiClientId = options?.apiClientId?.trim() || environment["OPENCLINXR_ENTRA_API_CLIENT_ID"]?.trim() || undefined;
  if ((tenantId === undefined) !== (apiClientId === undefined)) {
    throw new Error(ENTRA_HALF_CONFIGURED_MESSAGE);
  }
  if (tenantId === undefined || apiClientId === undefined) {
    return undefined;
  }
  return {
    tenantId,
    apiClientId,
    ...(options?.authorityBaseUrl !== undefined ? { authorityBaseUrl: options.authorityBaseUrl } : {}),
    ...(options?.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
    ...(options?.clockToleranceSeconds !== undefined ? { clockToleranceSeconds: options.clockToleranceSeconds } : {}),
    ...(options?.refreshCooldownSeconds !== undefined ? { refreshCooldownSeconds: options.refreshCooldownSeconds } : {}),
  };
}
