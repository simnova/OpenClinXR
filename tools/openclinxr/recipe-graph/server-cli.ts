/**
 * recipe:server — production entrypoint. Binds 127.0.0.1:RECIPE_PORT (default
 * 8787) and serves the recipe-graph fetch handler over node:http.
 *
 * Production deps: compile spawns `pnpm exec tsx RG/compile-cli.ts <id>` per
 * request (fresh process, so case edits are visible on the next compile);
 * scenarioFile greps the fixture sources for `scenarioId: "<id>"`;
 * overridesFile is the per-scenario recipe JSON next to the fixtures.
 */
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { accessSync, constants, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createRecipeServer } from "./server.js";
import type { RecipeFetchHandler } from "./server.js";
import { defaultRenderStill } from "./stills.js";
import type { RecipeGraph } from "./types.js";
import { WriteBackError } from "./write-back.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FIXTURES_DIR = join(REPO_ROOT, "packages", "openclinxr", "scenario-fixtures", "src");
const RECIPES_DIR = join(FIXTURES_DIR, "recipes");

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function runCompileCli(scenarioId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "pnpm",
      ["exec", "tsx", "tools/openclinxr/recipe-graph/compile-cli.ts", scenarioId],
      { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024, timeout: 180000 },
      (err, stdout, stderr) => {
        if (err !== null) {
          const tail = String(stderr).slice(-2000);
          reject(new WriteBackError(500, `compile of "${scenarioId}" failed: ${tail || String(err)}`));
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

async function compileScenario(scenarioId: string): Promise<RecipeGraph> {
  const stdout = await runCompileCli(scenarioId);
  try {
    return JSON.parse(stdout) as RecipeGraph;
  } catch {
    throw new WriteBackError(500, `compile of "${scenarioId}" did not print JSON`);
  }
}

function findScenarioFile(scenarioId: string): string {
  const re = new RegExp(`scenarioId\\s*:\\s*["']${escapeRegExp(scenarioId)}["']`);
  let files: string[];
  try {
    files = readdirSync(FIXTURES_DIR).filter((f) => f.endsWith(".ts"));
  } catch {
    throw new WriteBackError(500, `cannot list scenario fixtures`);
  }
  for (const f of files) {
    const text = readFileSync(join(FIXTURES_DIR, f), "utf8");
    if (re.test(text)) return join(FIXTURES_DIR, f);
  }
  throw new WriteBackError(404, `no case file declares scenarioId "${scenarioId}"`);
}

async function listScenariosFromGrep(): Promise<Array<{ scenarioId: string; title: string }>> {
  const out = new Map<string, string>();
  let files: string[];
  try {
    files = readdirSync(FIXTURES_DIR).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  } catch {
    return [];
  }
  for (const f of files) {
    const text = readFileSync(join(FIXTURES_DIR, f), "utf8");
    const re = /scenarioId\s*:\s*"([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const id = m[1] as string;
      if (out.has(id)) continue;
      const after = text.slice(m.index, m.index + 3000);
      const tm = /title\s*:\s*"([^"]+)"/.exec(after);
      out.set(id, tm?.[1] ?? id);
    }
  }
  return [...out.entries()]
    .map(([scenarioId, title]) => ({ scenarioId, title }))
    .sort((a, b) => (a.scenarioId < b.scenarioId ? -1 : a.scenarioId > b.scenarioId ? 1 : 0));
}

async function handleOne(
  httpReq: IncomingMessage,
  httpRes: ServerResponse,
  handler: RecipeFetchHandler,
): Promise<void> {
  try {
    const chunks: Buffer[] = [];
    for await (const c of httpReq) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const host = httpReq.headers.host ?? "127.0.0.1";
    const url = `http://${host}${httpReq.url ?? "/"}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(httpReq.headers)) {
      if (Array.isArray(v)) {
        for (const x of v) headers.append(k, x);
      } else if (v !== undefined) {
        headers.set(k, v);
      }
    }
    const init: RequestInit = { method: httpReq.method ?? "GET", headers };
    if (body.length > 0) {
      init.body = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      (init as Record<string, unknown>)["duplex"] = "half";
    }
    const response = await handler(new Request(url, init));
    const respBody = Buffer.from(await response.arrayBuffer());
    const outHeaders: Record<string, string> = {};
    response.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    httpRes.writeHead(response.status, outHeaders);
    httpRes.end(respBody);
  } catch (err) {
    httpRes.writeHead(500, { "content-type": "application/json" });
    httpRes.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
  }
}

/**
 * Station tools read machine-local binaries from env. Nodes inherit this
 * process's env, so fill each documented default when it is unset and the
 * binary exists; print every one so a missing binary is visible at startup,
 * not as a node failure. Defaults are the paths the tools name in their own
 * errors (case-skin/build.py: $HOME/Applications/Blender-5.3.app/...).
 */
const TOOL_ENV_DEFAULTS: Record<string, string> = {
  OPENCLINXR_BLENDER_53: join(homedir(), "Applications", "Blender-5.3.app", "Contents", "MacOS", "Blender"),
};

function fillToolEnv(): void {
  // Under `pnpm recipe:server`, `node` on PATH is pnpm's wrapper, which execs a
  // script path directly (EACCES on a non-executable .mjs). Tools that spawn
  // Node read OPENCLINXR_NODE first (seated_clip_bind_stage.py _node_bin).
  if (!process.env["OPENCLINXR_NODE"]) process.env["OPENCLINXR_NODE"] = process.execPath;
  console.log(`[recipe:server] OPENCLINXR_NODE=${process.env["OPENCLINXR_NODE"]}`);
  for (const [name, path] of Object.entries(TOOL_ENV_DEFAULTS)) {
    if (process.env[name]) {
      console.log(`[recipe:server] ${name}=${process.env[name]} (from env)`);
      continue;
    }
    try {
      accessSync(path, constants.X_OK);
      process.env[name] = path;
      console.log(`[recipe:server] ${name}=${path} (default)`);
    } catch {
      console.log(`[recipe:server] ${name} unset and ${path} not executable: nodes that need it will fail`);
    }
  }
}

function main(): void {
  fillToolEnv();
  const rawPort = process.env["RECIPE_PORT"] ?? "8787";
  const parsed = Number(rawPort);
  const port = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 8787;
  const handler = createRecipeServer({
    compile: compileScenario,
    scenarioFile: findScenarioFile,
    overridesFile: (scenarioId: string) => join(RECIPES_DIR, `${scenarioId}.recipe.json`),
    listScenarios: listScenariosFromGrep,
    repoRoot: REPO_ROOT,
    renderStill: (glb, outDir) => defaultRenderStill(glb, outDir),
  });
  const server = createServer((httpReq, httpRes) => {
    void handleOne(httpReq, httpRes, handler);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`[recipe:server] listening on http://127.0.0.1:${port}`);
  });
}

main();
