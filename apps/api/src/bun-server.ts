import {
  createBunRealtimeVoiceGatewayPostureInputFromEnvironment,
  createBunServerConfig,
  parsePort,
  registerApiSignalHandlers,
} from "@openclinxr/rest";
import { createOpenClinXrApiStartup, type StartedOpenClinXrApi } from "./api-bootstrap.js";

type BunRuntime = {
  serve: (options: {
    port: number;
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
  if (process.env["OPENCLINXR_PERSISTENCE"] !== "mongodb") {
    return createOpenClinXrApiStartup({ realtimeVoiceGatewayPosture }).startUp();
  }
  // Composition root: load Mongo boot from tools/ via a non-static specifier so apps/api
  // stays persistence-agnostic (architecture rule) and the default build graph is Mongo-free.
  const bootSpecifier = "../../../tools/openclinxr/api-mongo-boot.js";
  const bootModule = (await import(/* @vite-ignore */ bootSpecifier)) as {
    createBootedOpenClinXrApiStartup: (
      env?: NodeJS.ProcessEnv,
      extraOptions?: { realtimeVoiceGatewayPosture?: unknown },
    ) => Promise<{ startup: StartedOpenClinXrApi; boot: { mode: string; fallbackReason?: string } }>;
  };
  const { startup, boot } = await bootModule.createBootedOpenClinXrApiStartup(process.env, {
    realtimeVoiceGatewayPosture,
  });
  console.log(
    `OpenClinXR Bun API persistence mode: ${boot.mode}${boot.fallbackReason ? ` (fallback: ${boot.fallbackReason})` : ""}`,
  );
  return startup;
}

const pythonBackendWebSocketUrl = process.env["OPENCLINXR_PYTHON_VOICE_BACKEND_WS_URL"];
const main = async (): Promise<void> => {
  const startup = await resolveBunStartup();
  await startup.app.start();
  const config = createBunServerConfig(startup, {
    port: parsePort(),
    ...(pythonBackendWebSocketUrl ? { pythonBackendWebSocketUrl } : {}),
  });
  const server = bun.serve({
    port: config.port,
    fetch: (request, runningServer) => {
      if (config.canUpgradeWebSocketRequest(request)) {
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
