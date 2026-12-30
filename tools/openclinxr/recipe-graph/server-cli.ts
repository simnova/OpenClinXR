/**
 * recipe:server — production entrypoint. Binds 127.0.0.1:RECIPE_PORT (default
 * 8787) and serves the recipe-graph fetch handler over node:http.
 *
 * Production deps: compile spawns `pnpm exec tsx RG/compile-cli.ts <id>` per
 * request (fresh process, so case edits are visible on the next compile);
 * scenarioFile greps the fixture sources for `scenarioId: "<id>"`;
 * overridesFile is the per-scenario recipe JSON next to the fixtures.
 * Saved cases (F1) resolve through the same admin REST routes the admin
 * app uses (/admin/authored-scenarios) at the same API address the admin
 * dev server proxies to (OPENCLINXR_API_PROXY_TARGET, else
 * VITE_OPENCLINXR_API_BASE_URL, else http://localhost:3000). Identity is
 * the API's local dev default, exactly as in the admin UI: no token is
 * baked in; OPENCLINXR_API_ACCESS_TOKEN, when set in this process's env,
 * is sent as a header only and never logged, put in an address, or shown
 * on a page.
 */
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { accessSync, constants, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createOpenAiDraftClient, draftProvidersFromEnv } from "./draft.js";
import { refusedLocalRequest } from "./local-request.js";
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

function runCompileCli(scenarioId: string, scenario?: Record<string, unknown>): Promise<string> {
  // Stdin does not survive the `pnpm exec` spawn, so a saved case object
  // travels via a per-compile temp file (removed when the compile ends).
  let tempDir: string | undefined;
  const args = ["exec", "tsx", "tools/openclinxr/recipe-graph/compile-cli.ts", scenarioId];
  if (scenario !== undefined) {
    tempDir = mkdtempSync(join(tmpdir(), "openclinxr-recipe-case-"));
    const scenarioFile = join(tempDir, "scenario.json");
    writeFileSync(scenarioFile, JSON.stringify(scenario));
    args.push("--scenario-file", scenarioFile);
  }
  return new Promise((resolve, reject) => {
    execFile(
      "pnpm",
      args,
      { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024, timeout: 180000 },
      (err, stdout, stderr) => {
        if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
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

async function compileScenario(scenarioId: string, scenario?: Record<string, unknown>): Promise<RecipeGraph> {
  const stdout = await runCompileCli(scenarioId, scenario);
  try {
    return JSON.parse(stdout) as RecipeGraph;
  } catch {
    throw new WriteBackError(500, `compile of "${scenarioId}" did not print JSON`);
  }
}

const ADMIN_API_BASE_URL = (
  process.env["OPENCLINXR_API_PROXY_TARGET"] ??
  process.env["VITE_OPENCLINXR_API_BASE_URL"] ??
  "http://localhost:3000"
).replace(/\/$/, "");

function adminApiHeaders(): Record<string, string> {
  const token = process.env["OPENCLINXR_API_ACCESS_TOKEN"]?.trim();
  return {
    accept: "application/json",
    "content-type": "application/json",
    ...(token !== undefined && token.length > 0 ? { authorization: `Bearer ${token}` } : {}),
  };
}

function plainApiError(status: number, body: unknown): string {
  if (body !== null && typeof body === "object") {
    const record = body as Record<string, unknown>;
    const details = Array.isArray(record["details"]) ? record["details"].filter((d) => typeof d === "string") : [];
    const parts = [record["error"], record["reason"], ...details].filter(
      (part): part is string => typeof part === "string" && part.length > 0,
    );
    if (parts.length > 0) return parts.join("; ");
  }
  return `saved case request failed (${status})`;
}

async function fetchSavedScenario(scenarioId: string): Promise<Record<string, unknown> | undefined> {
  let response: Response;
  try {
    response = await fetch(
      `${ADMIN_API_BASE_URL}/admin/authored-scenarios/${encodeURIComponent(scenarioId)}`,
      { headers: adminApiHeaders() },
    );
  } catch {
    // No store reachable: fall back to the built-in path. A saved-case
    // write then finds no fixture file and saves nothing; a save that
    // reaches this client through a loaded case still fails plainly below.
    return undefined;
  }
  if (response.status === 404) return undefined;
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    throw new WriteBackError(502, plainApiError(response.status, body));
  }
  const scenario = (body as { scenario?: unknown } | undefined)?.scenario;
  return scenario !== null && typeof scenario === "object" ? (scenario as Record<string, unknown>) : undefined;
}

async function saveSavedScenario(
  scenario: Record<string, unknown>,
): Promise<{ scenarioId: string; version: number }> {
  let response: Response;
  try {
    response = await fetch(`${ADMIN_API_BASE_URL}/admin/authored-scenarios`, {
      method: "POST",
      headers: adminApiHeaders(),
      body: JSON.stringify({ scenario }),
    });
  } catch {
    throw new WriteBackError(502, "the saved-case store is unreachable; nothing was saved");
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const status = response.status >= 400 && response.status < 600 ? response.status : 502;
    throw new WriteBackError(status, plainApiError(response.status, body));
  }
  const record = body as { scenarioId?: unknown; version?: unknown };
  return {
    scenarioId: typeof record.scenarioId === "string" ? record.scenarioId : String(scenario["scenarioId"]),
    version: typeof record.version === "number" ? record.version : Number(scenario["version"]),
  };
}

async function listSavedScenarios(): Promise<Array<{ scenarioId: string; title: string }>> {
  let response: Response;
  try {
    response = await fetch(`${ADMIN_API_BASE_URL}/admin/authored-scenarios`, { headers: adminApiHeaders() });
  } catch {
    return [];
  }
  if (!response.ok) return [];
  const body: unknown = await response.json().catch(() => undefined);
  const scenarios = (body as { scenarios?: unknown } | undefined)?.scenarios;
  if (!Array.isArray(scenarios)) return [];
  const out: Array<{ scenarioId: string; title: string }> = [];
  for (const entry of scenarios) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (typeof record["scenarioId"] === "string") {
      out.push({
        scenarioId: record["scenarioId"],
        title: typeof record["title"] === "string" ? record["title"] : record["scenarioId"],
      });
    }
  }
  return out;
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
    const refused = refusedLocalRequest(httpReq.headers);
    if (refused !== undefined) {
      httpRes.writeHead(403, { "content-type": "application/json" });
      httpRes.end(JSON.stringify({ error: refused }));
      return;
    }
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
  // F2 draft provider: same env settings as the model gateway. Only the
  // provider ids and model names are ever printed — never a key, never
  // a prompt or the facts in it.
  const draftProviders = draftProvidersFromEnv(process.env);
  const draftClient = createOpenAiDraftClient({ providers: draftProviders });
  for (const provider of draftProviders) {
    console.log(`[recipe:server] recipe draft provider ${provider.providerId} model ${provider.model}`);
  }
  if (draftProviders.length === 0) {
    console.log("[recipe:server] recipe draft not configured (no model key in env); the plain list still works");
  }
  const handler = createRecipeServer({
    compile: compileScenario,
    scenarioFile: findScenarioFile,
    overridesFile: (scenarioId: string) => join(RECIPES_DIR, `${scenarioId}.recipe.json`),
    listScenarios: listScenariosFromGrep,
    repoRoot: REPO_ROOT,
    renderStill: (glb, outDir, opts) => defaultRenderStill(glb, outDir, opts),
    savedCase: { load: fetchSavedScenario, save: saveSavedScenario },
    listSavedScenarios,
    recipeDraft: {
      configured: draftProviders.length > 0,
      model: draftProviders[0]?.model ?? "",
      complete: draftClient.complete,
    },
  });
  const server = createServer((httpReq, httpRes) => {
    void handleOne(httpReq, httpRes, handler);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`[recipe:server] listening on http://127.0.0.1:${port}`);
  });
}

main();
