import assert from "node:assert/strict";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../../..");
const evidence = join(root, ".openclinxr/evidence/makehuman-meshopt-study/humanoid-lod-station");
const output = join(evidence, "preview");
const deps = process.env.OPENCLINXR_STUDY_DEPENDENCIES ??
  (existsSync(join(root, "node_modules/.pnpm")) ? join(root, "node_modules") : resolve(root, "../../../node_modules"));
const require = createRequire(join(deps, "humanoid-lod-preview.cjs"));
const esbuild = (await readdir(join(deps, ".pnpm"))).find(name => name.startsWith("esbuild@"));
assert.ok(esbuild);
const { build } = require(join(deps, ".pnpm", esbuild, "node_modules/esbuild"));
const bundle = (await build({
  entryPoints: [join(here, "browser.ts")], bundle: true, write: false, platform: "browser",
  nodePaths: [deps],
  alias: { "@openclinxr/xr-scene/skin-shade-loader": join(root, "packages/openclinxr/xr-scene/src/skin-shader/skin-shade-loader.ts") },
})).outputFiles[0].contents;
const routes = new Map();
for (const [actor, label] of [["w2", "w2-qualified"], ["tara", "tara-final"]]) {
  const folder = join(evidence, label);
  const manifest = join(folder, "manifest.json");
  const catalog = JSON.parse(await readFile(manifest, "utf8"));
  routes.set("/" + actor + "/manifest.json", { path: manifest, mime: "application/json" });
  for (const entry of [...Object.values(catalog.tiers), ...Object.values(catalog.regions)]) {
    assert.match(entry.url, /^(?:tiers\/(?:room|approach|full)\.glb|regions\/[a-z][a-z0-9-]*\.bin)$/);
    const path = join(folder, entry.url);
    assert.equal((await stat(path)).size, entry.bytes);
    routes.set("/" + actor + "/" + entry.url, { path, bytes: entry.bytes,
      mime: entry.url.endsWith(".glb") ? "model/gltf-binary" : "application/octet-stream" });
  }
}
const html = await readFile(join(here, "index.html"));
const server = createServer((req, res) => {
  const options = { "Cache-Control": "no-store", "Permissions-Policy": "xr-spatial-tracking=(self)" };
  if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
  if (req.url === "/") return res.writeHead(200, { ...options, "Content-Type": "text/html; charset=utf-8" }).end(html);
  if (req.url === "/favicon.ico") return res.writeHead(204).end();
  if (req.url === "/preview.js") return res.writeHead(200, { ...options, "Content-Type": "text/javascript" }).end(bundle);
  const route = routes.get(req.url);
  if (!route) return res.writeHead(404).end();
  res.writeHead(200, { ...options, "Content-Type": route.mime,
    ...(route.bytes ? { "Content-Length": route.bytes } : {}) });
  if (req.method === "HEAD") return res.end();
  const stream = createReadStream(route.path);
  stream.on("error", error => res.destroy(error));
  res.on("close", () => stream.destroy());
  stream.pipe(res);
});
await mkdir(output, { recursive: true });
const positional = process.argv[2] ? Number(process.argv[2]) : 0;
assert.ok(Number.isInteger(positional) && positional >= 0 && positional <= 65535);
await new Promise((done, reject) => {
  server.once("error", reject);
  server.listen(positional, "127.0.0.1", done);
});
const url = "http://127.0.0.1:" + server.address().port + "/";
await writeFile(join(output, process.argv[3] === "--test" ? "server-test.json" : "server.json"), JSON.stringify({ url, pid: process.pid, actors: ["w2", "tara"] }, null, 2) + "\n");
console.log(url);
