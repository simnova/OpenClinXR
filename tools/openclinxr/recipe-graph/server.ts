/**
 * Recipe-graph HTTP server: ComfyUI-style write path for a case blueprint's
 * recipe graph. Pure fetch handler (no framework) so tests call it directly
 * and server-cli.ts adapts it to node:http.
 */
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, normalize, sep } from "node:path";

import { RunManager, readLogTail, runLogPath } from "./run-nodes.js";
import type { RenderStillFn } from "./stills.js";
import { isStillView, StillStore } from "./stills.js";
import type { RecipeGraph, RecipeParamDryRunResponse } from "./types.js";
import {
  planCaseParam,
  planOverrideParam,
  unifiedDiff,
  validateParamValue,
  writeCaseParam,
  writeOverrideParam,
} from "./write-back.js";

export interface RecipeServerDeps {
  compile: (scenarioId: string) => Promise<RecipeGraph>;
  scenarioFile: (scenarioId: string) => string;
  overridesFile: (scenarioId: string) => string;
  listScenarios: () => Promise<Array<{ scenarioId: string; title: string }>>;
  repoRoot?: string;
  renderStill?: RenderStillFn;
  stillsDir?: string;
}

export type RecipeFetchHandler = (req: Request) => Promise<Response>;

const STORE_DIR = "/Volumes/files/openclinxr-assets/store";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function statusOf(err: unknown): number {
  if (err !== null && typeof err === "object" && "status" in err) {
    const s = (err as { status: unknown }).status;
    if (typeof s === "number" && Number.isInteger(s) && s >= 400 && s < 600) return s;
  }
  return 500;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function contentTypeFor(p: string): string {
  const dot = p.lastIndexOf(".");
  const ext = dot >= 0 ? p.slice(dot + 1).toLowerCase() : "";
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "glb":
      return "model/gltf-binary";
    case "gltf":
      return "model/gltf+json";
    case "json":
      return "application/json";
    case "log":
    case "txt":
    case "obj":
      return "text/plain";
    case "html":
      return "text/html";
    case "mp4":
      return "video/mp4";
    case "wav":
      return "audio/wav";
    case "mp3":
      return "audio/mpeg";
    default:
      return "application/octet-stream";
  }
}

function insideDir(file: string, dir: string): boolean {
  const d = normalize(dir);
  return file === d || file.startsWith(d.endsWith(sep) ? d : d + sep);
}

export function createRecipeServer(deps: RecipeServerDeps): RecipeFetchHandler {
  const repoRoot = deps.repoRoot ?? process.cwd();
  const runs = new RunManager({ repoRoot });
  const knownRunDirs = new Set<string>();
  const stills = new StillStore({ storeDir: deps.stillsDir, renderStill: deps.renderStill });

  return async function handler(req: Request): Promise<Response> {
    try {
      const url = new URL(req.url);
      const parts = url.pathname.split("/").filter((p) => p.length > 0);
      if (parts[0] !== "api" || parts[1] !== "recipe") {
        return json({ error: "not found" }, 404);
      }
      const rest = parts.slice(2);

      if (rest.length === 1 && rest[0] === "scenarios" && req.method === "GET") {
        return json(await deps.listScenarios());
      }

      if (rest.length === 1 && rest[0] === "file" && req.method === "GET") {
        const raw = url.searchParams.get("path");
        if (raw === null || raw.length === 0) return json({ error: "missing ?path=" }, 400);
        const p = normalize(raw);
        if (!isAbsolute(p)) return json({ error: "path must be absolute" }, 403);
        const allowed = [join(repoRoot, "apps", "ui-xr", "public"), STORE_DIR, ...knownRunDirs];
        if (!allowed.some((d) => insideDir(p, d))) {
          return json({ error: "path is outside the servable roots" }, 403);
        }
        const st = await stat(p).catch(() => undefined);
        if (st === undefined || !st.isFile()) return json({ error: "not found" }, 404);
        const data = await readFile(p);
        return new Response(data, {
          headers: {
            "content-type": contentTypeFor(p),
            "content-length": String(st.size),
          },
        });
      }

      if (rest.length === 1 && rest[0] === "still" && req.method === "GET") {
        const raw = url.searchParams.get("path");
        if (raw === null || raw.length === 0) return json({ error: "missing ?path=" }, 400);
        const viewRaw = url.searchParams.get("view") ?? "front";
        if (!isStillView(viewRaw)) return json({ error: `unknown view "${viewRaw}"` }, 400);
        const p = normalize(raw);
        if (!isAbsolute(p)) return json({ error: "path must be absolute" }, 403);
        const allowed = [join(repoRoot, "apps", "ui-xr", "public"), STORE_DIR, ...knownRunDirs];
        if (!allowed.some((d) => insideDir(p, d))) {
          return json({ error: "path is outside the servable roots" }, 403);
        }
        const st = await stat(p).catch(() => undefined);
        if (st === undefined || !st.isFile()) return json({ error: "not found" }, 404);
        try {
          const still = await stills.getStill(p, viewRaw);
          return new Response(new Uint8Array(still.bytes), {
            headers: {
              "content-type": "image/png",
              "content-length": String(still.bytes.length),
            },
          });
        } catch (err) {
          const status = statusOf(err);
          const message = messageOf(err);
          if (status === 502) {
            const stderr =
              err !== null && typeof err === "object" && "stderr" in err && typeof (err as { stderr: unknown }).stderr === "string"
                ? (err as { stderr: string }).stderr
                : message;
            return json({ error: message, stderr }, 502);
          }
          return json({ error: message }, status);
        }
      }

      if (rest.length === 2 && rest[1] === "graph" && req.method === "GET") {
        const scenarioId = decodeURIComponent(rest[0] as string);
        const graph = await deps.compile(scenarioId);
        knownRunDirs.add(normalize(graph.runDir));
        return json(graph);
      }

      if (rest.length === 2 && rest[1] === "param" && req.method === "PUT") {
        const scenarioId = decodeURIComponent(rest[0] as string);
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return json({ error: "invalid JSON body" }, 400);
        }
        if (body === null || typeof body !== "object") return json({ error: "body must be an object" }, 400);
        const rec = body as Record<string, unknown>;
        if (typeof rec["nodeId"] !== "string" || typeof rec["dest"] !== "string" || !("value" in rec)) {
          return json({ error: "body needs {nodeId: string, dest: string, value: unknown}" }, 400);
        }
        const nodeId = rec["nodeId"];
        const dest = rec["dest"];
        const value = rec["value"];
        const dryRun = rec["dryRun"] === true;
        const graph = await deps.compile(scenarioId);
        knownRunDirs.add(normalize(graph.runDir));
        const node = graph.nodes.find((n) => n.nodeId === nodeId);
        if (node === undefined) return json({ error: `unknown node "${nodeId}"` }, 404);
        const param = node.params.find((p) => p.dest === dest);
        if (param === undefined) return json({ error: `unknown param "${dest}" on node "${nodeId}"` }, 404);
        if (param.source.from === "case") {
          if (node.actorId === undefined) {
            return json({ error: `node "${nodeId}" has no actor for a case write` }, 400);
          }
          const file = deps.scenarioFile(scenarioId);
          validateParamValue(param, value);
          if (dryRun) {
            const plan = planCaseParam({ sourceFile: file, actorId: node.actorId, pointer: param.source.pointer, value });
            const response: RecipeParamDryRunResponse = {
              dryRun: true,
              file: plan.file,
              kind: plan.kind,
              pointer: plan.pointer,
              // Absent at the pointer: report the value the graph shows now (bind/table/default).
              before: plan.before ?? param.value,
              after: plan.after,
              unified: unifiedDiff(plan.file, plan.oldText, plan.newText),
            };
            return json(response);
          }
          writeCaseParam({ sourceFile: file, actorId: node.actorId, pointer: param.source.pointer, value, param });
          const fresh = await deps.compile(scenarioId);
          knownRunDirs.add(normalize(fresh.runDir));
          return json({ wrote: { file, kind: "case", pointer: param.source.pointer }, graph: fresh });
        }
        if (param.source.from === "param") {
          if (node.actorId === undefined) {
            return json({ error: `node "${nodeId}" has no actor for an override write` }, 400);
          }
          const file = deps.overridesFile(scenarioId);
          validateParamValue(param, value);
          if (dryRun) {
            const plan = planOverrideParam({
              overridesFile: file,
              actorId: node.actorId,
              stepId: node.stepId,
              dest,
              value,
            });
            const response: RecipeParamDryRunResponse = {
              dryRun: true,
              file: plan.file,
              kind: plan.kind,
              pointer: plan.pointer,
              // Absent at the pointer: report the value the graph shows now (bind/table/default).
              before: plan.before ?? param.value,
              after: plan.after,
              unified: unifiedDiff(plan.file, plan.oldText, plan.newText),
            };
            return json(response);
          }
          const wrote = writeOverrideParam({
            overridesFile: file,
            actorId: node.actorId,
            stepId: node.stepId,
            dest,
            value,
            param,
          });
          const fresh = await deps.compile(scenarioId);
          knownRunDirs.add(normalize(fresh.runDir));
          return json({ wrote: { file, kind: "override", pointer: wrote.pointer }, graph: fresh });
        }
        return json({ error: `param "${dest}" is not editable (source ${param.source.from})` }, 400);
      }

      if (rest.length === 2 && rest[1] === "run" && req.method === "POST") {
        const scenarioId = decodeURIComponent(rest[0] as string);
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return json({ error: "invalid JSON body" }, 400);
        }
        if (body === null || typeof body !== "object" || typeof (body as Record<string, unknown>)["nodeId"] !== "string") {
          return json({ error: "body needs {nodeId: string}" }, 400);
        }
        const entryNodeId = (body as Record<string, unknown>)["nodeId"] as string;
        const graph = await deps.compile(scenarioId);
        knownRunDirs.add(normalize(graph.runDir));
        const started = runs.startRun(scenarioId, graph, entryNodeId, () => deps.compile(scenarioId));
        return json(started);
      }

      if (rest.length === 3 && rest[1] === "run" && req.method === "GET") {
        const scenarioId = decodeURIComponent(rest[0] as string);
        const runId = decodeURIComponent(rest[2] as string);
        const record = runs.getRun(scenarioId, runId);
        if (record === undefined) return json({ error: `unknown run "${runId}"` }, 404);
        const nodes = await Promise.all(
          record.nodes.map(async (n) => ({
            nodeId: n.nodeId,
            status: n.status,
            exitCode: n.exitCode,
            startedAt: n.startedAt,
            endedAt: n.endedAt,
            logTail: await readLogTail(runLogPath(record.runDir, record.runId, n.nodeId)),
          })),
        );
        return json({ runId: record.runId, status: record.status, nodes });
      }

      if (
        (rest.length === 1 && req.method !== "GET") ||
        (rest.length === 2 && (rest[1] === "graph" || rest[1] === "param" || rest[1] === "run"))
      ) {
        return json({ error: "method not allowed" }, 405);
      }
      return json({ error: "not found" }, 404);
    } catch (err) {
      return json({ error: messageOf(err) }, statusOf(err));
    }
  };
}
