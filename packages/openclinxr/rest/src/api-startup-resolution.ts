import { isHostedAuthEnvironment } from "./api-auth-posture.js";

const HOSTED_MEMORY_WARNING =
  "Warning: hosted in-memory storage: exam codes and records are lost when the server stops.";

type ApiStartupEnvironment = Record<string, string | undefined> & {
  OPENCLINXR_PERSISTENCE?: string;
};

type MongoBootResult<Startup> = {
  startup: Startup;
  boot: { mode: string; fallbackReason?: string };
};

export type ApiStartupResolutionOptions<Startup, MongoOptions = undefined> = {
  env: ApiStartupEnvironment;
  createMemoryStartup: () => Startup;
  mongoBootSpecifier: string;
  importMongoBoot: (specifier: string) => Promise<unknown>;
  mongoOptions?: MongoOptions;
  logPrefix: string;
  log?: (message: string) => void;
};

/** Resolve the process-selected API persistence boot without coupling an app entrypoint to MongoDB. */
export async function resolveApiStartupFromEnvironment<Startup, MongoOptions = undefined>(
  options: ApiStartupResolutionOptions<Startup, MongoOptions>,
): Promise<Startup> {
  if (options.env.OPENCLINXR_PERSISTENCE !== "mongodb") {
    if (isHostedAuthEnvironment(options.env)) (options.log ?? console.log)(HOSTED_MEMORY_WARNING);
    return options.createMemoryStartup();
  }

  const bootModule = (await options.importMongoBoot(options.mongoBootSpecifier)) as {
    createBootedOpenClinXrApiStartup: (
      env: ApiStartupEnvironment,
      extraOptions?: MongoOptions,
    ) => Promise<MongoBootResult<Startup>>;
  };
  const { startup, boot } = await bootModule.createBootedOpenClinXrApiStartup(options.env, options.mongoOptions);
  (options.log ?? console.log)(
    `${options.logPrefix}: ${boot.mode}${boot.fallbackReason ? ` (fallback: ${boot.fallbackReason})` : ""}`,
  );
  if (boot.mode === "memory" && isHostedAuthEnvironment(options.env)) (options.log ?? console.log)(HOSTED_MEMORY_WARNING);
  return startup;
}
