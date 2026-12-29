import { realpathSync } from "node:fs";
import { access, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Writes deploy-node/package.json for the App Service folder: entrypoint
// `node dist/server.js`, start script, and the exact versions of the
// dependencies the bundle cannot carry (msgpackr's native addon, express as
// the ws-transport peer, ws). Versions are read from what the workspace
// actually installed beside the Colyseus packages, never invented here.
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deployDir = path.join(appDir, "deploy-node");
const bundleEntry = path.join(deployDir, "dist/server.js");

await access(bundleEntry).catch(() => {
  throw new Error("Bundled entry not found at deploy-node/dist/server.js. Run build:azure-node first.");
});

const xrSyncServerDir = path.join(appDir, "node_modules/@openclinxr/xr-sync-server");

async function exactVersion(name: string, fromColyseusPackage: string): Promise<{ version: string; dir: string }> {
  const creatorPath = realpathSync(path.join(xrSyncServerDir, "node_modules/@colyseus", fromColyseusPackage, "package.json"));
  const requireFrom = createRequire(creatorPath);
  let entryPath: string;
  try {
    entryPath = requireFrom.resolve(name);
  } catch {
    throw new Error(`Cannot resolve an installed exact version for ${name}; refusing to guess one.`);
  }
  // Some packages do not export ./package.json; walk up from the entry file.
  let dir = path.dirname(entryPath);
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      const parsed = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8")) as { name?: string; version?: string };
      if (parsed.name === name && typeof parsed.version === "string" && parsed.version.length > 0) {
        return { version: parsed.version, dir };
      }
    } catch {
      // Keep walking up.
    }
    dir = path.dirname(dir);
  }
  throw new Error(`Installed ${name} carries no version; refusing to guess one.`);
}

await mkdir(deployDir, { recursive: true });
const externalPackages = {
  express: await exactVersion("express", "ws-transport"),
  msgpackr: await exactVersion("msgpackr", "core"),
  ws: await exactVersion("ws", "ws-transport"),
};
// Link the installed copies in so the folder runs as-is locally; the exact
// versions in package.json are what a hosted install uses.
const nodeModulesDir = path.join(deployDir, "node_modules");
await mkdir(nodeModulesDir, { recursive: true });
for (const [name, resolved] of Object.entries(externalPackages)) {
  const linkPath = path.join(nodeModulesDir, name);
  await access(linkPath).catch(async () => {
    await symlink(resolved.dir, linkPath, "dir");
  });
}
const deployPackageJson = {
  name: "@openclinxr/api",
  version: "0.1.0",
  private: true,
  type: "module",
  main: "dist/server.js",
  scripts: {
    start: "node dist/server.js",
  },
  dependencies: {
    express: externalPackages.express.version,
    msgpackr: externalPackages.msgpackr.version,
    ws: externalPackages.ws.version,
  },
};
await writeFile(path.join(deployDir, "package.json"), `${JSON.stringify(deployPackageJson, null, 2)}\n`);
