import { parseBearerAuthorization, verifyAuthToken } from "@openclinxr/auth";
import {
  createBunRealtimeVoiceGatewayPostureInputFromEnvironment,
  createBunServerConfig,
  parsePort,
  registerApiSignalHandlers,
  resolveApiStartupFromEnvironment,
} from "@openclinxr/rest";
import { createOpenClinXrApiStartup, type StartedOpenClinXrApi } from "./api-bootstrap.js";

type BunRuntime = {
  serve: (options: {
    port: number;
    hostname?: string;
    fetch: (request: Request, server: BunServer) => Response | Promise<Response> | undefined;
    websocket: ReturnType<typeof createBunServerConfig>["websocket"];
  }) => { url?: URL; port?: number; stop(closeActiveConnections?: boolean): void | Promise<void> };
};

type BunServer = {
  upgrade(request: Request): boolean;
};

const bun = (globalThis as { Bun?: BunRuntime }).Bun;
if (!bun) {
  throw new Error("Bun runtime is required for apps/api/src/bun-server.ts. Use pnpm --filter @openclinxr/api dev:node as the local fallback until Bun is installed.");
}

async function resolveBunStartup(): Promise<StartedOpenClinXrApi> {
  const realtimeVoiceGatewayPosture = createBunRealtimeVoiceGatewayPostureInputFromEnvironment(process.env);
  return resolveApiStartupFromEnvironment({
    env: process.env,
    createMemoryStartup: () => createOpenClinXrApiStartup({ realtimeVoiceGatewayPosture }).startUp(),
    mongoBootSpecifier: "../../../tools/openclinxr/api-mongo-boot.js",
    importMongoBoot: (specifier) => import(/* @vite-ignore */ specifier),
    mongoOptions: { realtimeVoiceGatewayPosture },
    logPrefix: "OpenClinXR Bun API persistence mode",
  });
}

const pythonBackendWebSocketUrl = process.env["OPENCLINXR_PYTHON_VOICE_BACKEND_WS_URL"];
const main = async (): Promise<void> => {
  const startup = await resolveBunStartup();
  await startup.app.start();
  const config = createBunServerConfig(startup, {
    port: parsePort(),
    ...(pythonBackendWebSocketUrl ? { pythonBackendWebSocketUrl } : {}),
  });
  const { hosted, secret } = startup.app.context.auth;
  const server = bun.serve({
    port: config.port,
    hostname: config.hostname,
    fetch: (request, runningServer) => {
      if (config.canUpgradeWebSocketRequest(request)) {
        // The upgrade bypasses the HTTP auth middleware, so in hosted mode
        // it must check the bearer token itself before upgrading.
        if (hosted) {
          const bearer = parseBearerAuthorization(request.headers.get("authorization"));
          const verified = bearer ? verifyAuthToken({ token: bearer, secret }) : undefined;
          if (!verified?.ok) {
            return new Response("Unauthorized", { status: 401 });
          }
        }
        if (runningServer.upgrade(request)) {
          return undefined;
        }
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      return config.fetch(request);
    },
    websocket: config.websocket,
  });
  registerApiSignalHandlers({
    process,
    app: startup.app,
    closeServer: async () => {
      await server.stop(true);
    },
  });

  console.log(`OpenClinXR Bun/Hono API listening on ${server.url?.toString() ?? `http://localhost:${config.port}`}`);
  console.log(`Realtime WebSocket route contract: ${config.websocketPath}`);
};

await main().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`OpenClinXR Bun API startup failed: ${reason}`);
  process.exitCode = 1;
});
