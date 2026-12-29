import { access, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Writes deploy-node/package.json for the App Service folder: entrypoint
// `node dist/server.js`, start script, and no dependencies — the bundle
// carries everything it needs (see tsdown.server.config.ts). Any stale
// node_modules from an older packaging is removed so the folder holds
// only dist/ and package.json.
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deployDir = path.join(appDir, "deploy-node");

for (const entry of ["dist/server.js", "dist/api-mongo-boot.js"]) {
  await access(path.join(deployDir, entry)).catch(() => {
    throw new Error(`Bundled entry not found at deploy-node/${entry}. Run build:azure-node first.`);
  });
}

await rm(path.join(deployDir, "node_modules"), { recursive: true, force: true });
await mkdir(deployDir, { recursive: true });
const deployPackageJson = {
  name: "@openclinxr/api",
  version: "0.1.0",
  private: true,
  type: "module",
  main: "dist/server.js",
  scripts: {
    start: "node dist/server.js",
  },
};
await writeFile(path.join(deployDir, "package.json"), `${JSON.stringify(deployPackageJson, null, 2)}\n`);
