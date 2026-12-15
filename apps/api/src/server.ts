import { serve } from "@hono/node-server";
import { parsePort, registerApiSignalHandlers } from "@openclinxr/rest";
import {
  createNodeServerConfig,
  createOpenClinXrApiStartup,
  type StartedOpenClinXrApi,
} from "./api-bootstrap.js";

const port = parsePort();

async function resolveStartup(): Promise<StartedOpenClinXrApi> {
  if (process.env["OPENCLINXR_PERSISTENCE"] !== "mongodb") {
    return createOpenClinXrApiStartup().startUp();
  }
  // Composition root: load Mongo boot from tools/ via a non-static specifier so apps/api
  // stays persistence-agnostic (architecture rule) and the default build graph is Mongo-free.
  const bootSpecifier = "../../../tools/openclinxr/api-mongo-boot.js";
  const bootModule = (await import(/* @vite-ignore */ bootSpecifier)) as {
    createBootedOpenClinXrApiStartup: (
      env?: NodeJS.ProcessEnv,
    ) => Promise<{ startup: StartedOpenClinXrApi; boot: { mode: string; fallbackReason?: string } }>;
  };
  const { startup, boot } = await bootModule.createBootedOpenClinXrApiStartup(process.env);
  console.log(
    `OpenClinXR API persistence mode: ${boot.mode}${boot.fallbackReason ? ` (fallback: ${boot.fallbackReason})` : ""}`,
  );
  return startup;
}

async function main(): Promise<void> {
  const startup = await resolveStartup();
  await startup.app.start();
  const server = serve(createNodeServerConfig(startup, { port }));
  registerApiSignalHandlers({
    process,
    app: startup.app,
    closeServer: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  });
  console.log(`OpenClinXR API listening on http://localhost:${port}`);
}

await main().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`OpenClinXR API startup failed: ${reason}`);
  process.exitCode = 1;
});
