import { access } from "node:fs/promises";
import type { Server } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serveAdminOnHttp, serveFetchOnHttp } from "../../../../tests/openclinxr/helpers/local-http.js";

function stop(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

// The API reads local/hosted auth settings synchronously from process.env at startup.
// Restore the runner's settings before yielding to any other work.
function withLocalAuth<T>(start: () => T): T {
  const keys = [
    "NODE_ENV", "OPENCLINXR_HOSTED", "WEBSITE_SITE_NAME", "FUNCTIONS_WORKER_RUNTIME",
    "OPENCLINXR_AUTH_SECRET", "OPENCLINXR_ENTRA_TENANT_ID", "OPENCLINXR_ENTRA_API_CLIENT_ID",
  ];
  const saved = keys.map((key) => [key, process.env[key]] as const);
  try {
    for (const key of keys) delete process.env[key];
    process.env["NODE_ENV"] = "test";
    return start();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** One fresh in-memory API per run. Both listeners let the OS assign their ports. */
export async function launch() {
  const root = new URL("../../../../", import.meta.url);
  const distDir = process.env["GOLDEN_PATH_ADMIN_DIST"] ?? fileURLToPath(new URL("apps/ui-admin/dist/", root));
  await access(join(distDir, "index.html"));

  // Load the API package's public entry under tsx, outside the Serenity type graph.
  const { createOpenClinXrApiStartup } = await import(new URL("apps/api/src/index.ts", root).href);
  const api = withLocalAuth(() => createOpenClinXrApiStartup({
    scriptedRepliesEnvironment: { OPENCLINXR_SCRIPTED_REPLIES: "1" },
  }).startUp());
  const backend = await serveFetchOnHttp({ port: 0, fetch: api.fetch });
  try {
    const admin = await serveAdminOnHttp({ uiPort: 0, apiPort: backend.port, distDir });
    let closing: Promise<void> | undefined;
    return {
      adminUrl: `http://127.0.0.1:${admin.port}`,
      apiUrl: `http://127.0.0.1:${backend.port}`,
      close() {
        return closing ??= Promise.all([stop(admin.server), stop(backend.server)]).then(() => {});
      },
    };
  } catch (error) {
    await stop(backend.server);
    throw error;
  }
}
