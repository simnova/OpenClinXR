import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";

/** Environment bag consulted for the hosted/local auth decision. */
export type ApiAuthPostureEnvironment = Readonly<Record<string, string | undefined>>;

export type ApiAuthPosture = {
  readonly hosted: boolean;
  readonly secret: string;
  readonly allowDevDefaultIdentity: boolean;
};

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
  options: { readonly secret?: string; readonly allowDevDefaultIdentity?: boolean } = {},
): ApiAuthPosture {
  const hosted = isHostedAuthEnvironment(environment);
  const environmentSecret = environment["OPENCLINXR_AUTH_SECRET"];
  const secret = environmentSecret !== undefined && environmentSecret.length > 0
    ? environmentSecret
    : options.secret ?? DEFAULT_DEV_AUTH_SECRET;

  if (hosted && (secret.length < 32 || secret === DEFAULT_DEV_AUTH_SECRET)) {
    throw new Error(HOSTED_SECRET_MESSAGE);
  }

  return {
    hosted,
    secret,
    allowDevDefaultIdentity: hosted ? false : options.allowDevDefaultIdentity !== false,
  };
}
