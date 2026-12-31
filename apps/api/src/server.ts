import { createServer } from "node:http";
import { getRequestListener, serve } from "@hono/node-server";
import { parsePort, registerApiSignalHandlers, resolveApiStartupFromEnvironment } from "@openclinxr/rest";
import { createEncounterServer, isRoomMatchmakePath } from "@openclinxr/xr-sync-server";
import {
  createNodeServerConfig,
  createOpenClinXrApiStartup,
  EXAM_ROOM_PATH_PREFIX,
  examRoomEnabled,
  resolveExamRoomCheckpointDir,
  type StartedOpenClinXrApi,
} from "./api-bootstrap.js";

const port = parsePort();

async function resolveStartup(): Promise<StartedOpenClinXrApi> {
  return resolveApiStartupFromEnvironment({
    env: process.env,
    createMemoryStartup: () => createOpenClinXrApiStartup().startUp(),
    mongoBootSpecifier: process.env["OPENCLINXR_BUNDLED_MONGO_BOOT"] === "1" ? "./api-mongo-boot.js" : "../../../tools/openclinxr/api-mongo-boot.js",
    importMongoBoot: (specifier) => import(/* @vite-ignore */ specifier),
    logPrefix: "OpenClinXR API persistence mode",
  });
}

async function main(): Promise<void> {
  const startup = await resolveStartup();
  await startup.app.start();
  const config = createNodeServerConfig(startup, { port });
  const roomEnabled = examRoomEnabled(process.env);
  let examRoom: Awaited<ReturnType<typeof createEncounterServer>> | null = null;
  let server: ReturnType<typeof serve> | null = null;
  let sharedServer: ReturnType<typeof createServer> | null = null;
  if (roomEnabled) {
    // One process, one port: the host's own handler is registered first and
    // skips the room's matchmaking paths; the room then serves only its
    // prefixed matchmaking and WebSocket paths on the same server.
    const apiListener = getRequestListener(startup.fetch);
    sharedServer = createServer((request, response) => {
      if (isRoomMatchmakePath(request.url, EXAM_ROOM_PATH_PREFIX)) {
        return;
      }
      void apiListener(request, response);
    });
    sharedServer.on("upgrade", (request, socket) => {
      const pathname = (request.url ?? "/").split("?")[0] ?? "/";
      const roomUpgrade = new RegExp(`^${EXAM_ROOM_PATH_PREFIX}/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+$`).test(pathname);
      if (!roomUpgrade) {
        socket.write("HTTP/1.1 426 Upgrade Required\r\n\r\n");
        socket.end();
      }
    });
    examRoom = await createEncounterServer({
      httpServer: sharedServer,
      pathPrefix: EXAM_ROOM_PATH_PREFIX,
      authSecret: startup.app.context.auth.secret,
      hosted: startup.app.context.auth.hosted,
      checkpointDir: resolveExamRoomCheckpointDir(process.env, process.cwd(), startup.app.context.auth.hosted),
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      sharedServer?.once("error", rejectListen);
      sharedServer?.listen(config.port, config.hostname, () => resolveListen());
    });
    server = sharedServer;
  } else {
    server = serve(config);
  }
  registerApiSignalHandlers({
    process,
    app: startup.app,
    closeServer: async () => {
      // The room writes its checkpoint and closes first, then the API server.
      await examRoom?.close();
      await new Promise<void>((resolveClose, rejectClose) => {
        server?.close((error) => error ? rejectClose(error) : resolveClose());
      });
    },
  });
  console.log(`OpenClinXR API listening on http://${config.hostname}:${config.port}`);
  if (examRoom) {
    console.log(`OpenClinXR exam room enabled under ${EXAM_ROOM_PATH_PREFIX}`);
  }
}

await main().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`OpenClinXR API startup failed: ${reason}`);
  process.exit(1);
});
