import { serve } from "@hono/node-server";
import { parsePort, registerApiSignalHandlers, resolveApiStartupFromEnvironment } from "@openclinxr/rest";
import {
  createNodeServerConfig,
  createOpenClinXrApiStartup,
  type StartedOpenClinXrApi,
} from "./api-bootstrap.js";

const port = parsePort();

async function resolveStartup(): Promise<StartedOpenClinXrApi> {
  return resolveApiStartupFromEnvironment({
    env: process.env,
    createMemoryStartup: () => createOpenClinXrApiStartup().startUp(),
    mongoBootSpecifier: "../../../tools/openclinxr/api-mongo-boot.js",
    importMongoBoot: (specifier) => import(/* @vite-ignore */ specifier),
    logPrefix: "OpenClinXR API persistence mode",
  });
}

async function main(): Promise<void> {
  const startup = await resolveStartup();
  await startup.app.start();
  const config = createNodeServerConfig(startup, { port });
  const server = serve(config);
  registerApiSignalHandlers({
    process,
    app: startup.app,
    closeServer: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  });
  console.log(`OpenClinXR API listening on http://${config.hostname}:${config.port}`);
}

await main().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`OpenClinXR API startup failed: ${reason}`);
  process.exitCode = 1;
});
