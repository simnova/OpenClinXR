import { mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { hasFacultyAccess } from "@openclinxr/auth";
import type { Hono } from "hono";
import type { ApiAppVariables, ApiPersistenceSink } from "../api-types.js";
import { currentCaseSnapshot } from "../current-case-identity.js";
import { outdatedFacultyCompileLocks } from "../faculty-compile-lock-store.js";
import { readJsonBody } from "../json-body.js";
import { parseStationPayloads } from "../station-payload-validation.js";

/** What the route needs from its owner: where the workspace root is, and the saved cases. */
export type WorldCompileContext = {
  repoRoot: () => string;
  persistence: Pick<ApiPersistenceSink, "getAuthoredScenario">;
};

/**
 * Faculty world-compile route (WCG faculty button -> API).
 *
 * The admin UI compileEncounterWorld POSTs /internal/world-compile with a
 * scenarioId; this route invokes compileEncounterMaterialization (the World
 * Compile Graph compile runner in tools/openclinxr/factory) against the newest
 * dated encounter-materialization-evidence JSON for the scenario under
 * docs/openclinxr/ and writes the compiled report under the gitignored
 * .openclinxr/evidence/world-compile/ dir. The compile plans wardrobe bakes
 * (compileNodes with wouldInvoke/skippedBakers) and honours the faculty
 * compile-locks the API itself persists — it never spawns Blender and never
 * promotes or publishes a packet.
 *
 * The runner is loaded through a non-static import specifier (same pattern as
 * the Mongo boot in bun-server.ts/server.ts) so apps/api never statically
 * depends on tools/openclinxr source.
 */
export function registerWorldCompileRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: WorldCompileContext): void {
  const repoRoot = ctx.repoRoot;
  const priorDir = join(repoRoot(), "docs", "openclinxr");
  const outDir = join(repoRoot(), ".openclinxr", "evidence", "world-compile");
  app.post("/internal/world-compile", async (context) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }

    const body = (await readJsonBody(context)) as { scenarioId?: unknown; compileNodes?: unknown; infinigenPrompt?: unknown; removedNodeIds?: unknown; stationPayloads?: unknown };
    const scenarioId =
      typeof body.scenarioId === "string" && body.scenarioId.trim().length > 0 ? body.scenarioId.trim() : undefined;
    if (!scenarioId || !SCENARIO_ID_PATTERN.test(scenarioId)) {
      return context.json({ error: "invalid_body", reason: "scenarioId_required" }, 400);
    }
    const compileNodes = Array.isArray(body.compileNodes) ? body.compileNodes : undefined;
    const removedNodeIds = Array.isArray(body.removedNodeIds)
      ? body.removedNodeIds.filter((id): id is string => typeof id === "string")
      : undefined;
    const infinigenPrompt =
      typeof body.infinigenPrompt === "string" && body.infinigenPrompt.trim().length > 0
        ? body.infinigenPrompt.trim()
        : undefined;

    const parsedPayloads = parseStationPayloads(body.stationPayloads);
    if (!parsedPayloads.ok) {
      return context.json({ error: "invalid_body", reason: parsedPayloads.reason }, 400);
    }
    const stationPayloads = parsedPayloads.value;

    const priorPath = await resolvePriorEvidencePathForScenario(scenarioId, priorDir);
    if (!priorPath) {
      return context.json(
        {
          error: "no_prior_evidence",
          reason: `no dated encounter-materialization evidence JSON for ${scenarioId} under docs/openclinxr/; compileEncounterMaterialization requires a prior report or a bundle report`,
        },
        409,
      );
    }

    // A lock keeps an item as it was reviewed. Once the case has changed, keeping
    // it would carry old clothing or equipment into the new version.
    try {
      const current = await currentCaseSnapshot(scenarioId, ctx.persistence);
      const outdatedLocks = await outdatedFacultyCompileLocks(scenarioId, current.authoredContentIdentity, repoRoot(), current.version);
      if (outdatedLocks.length > 0) {
        return context.json(
          {
            error: "outdated_faculty_locks",
            reason: `The case has changed since these items were locked: ${[...new Set(outdatedLocks.map((nodeId) => nodeId.split(":")[1] ?? nodeId))].join(", ")}. Check each one, then switch its lock off and on again.`,
            outdatedLocks,
          },
          409,
        );
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown_compile_lock_store_error";
      return context.json({ error: "world_compile_failed", reason }, 500);
    }

    // Load the compile runner through a non-static specifier so the default
    // build graph stays tools-free and the typecheck never resolves it.
    // Import + mkdir stay inside the try so a missing module or an unwritable
    // dir ends in the shaped { error: "world_compile_failed" } 500 below,
    // never an unshaped Hono 500.
    // Resolved from the workspace root, so moving this file cannot break it.
    const compileSpecifier = pathToFileURL(
      join(repoRoot(), "tools", "openclinxr", "factory", "encounter-materialization-compile.js"),
    ).href;

    const outPath = join(outDir, `${scenarioId}-${new Date().toISOString().slice(0, 10)}.json`);

    try {
      const compileModule = (await import(/* @vite-ignore */ compileSpecifier)) as WorldCompileModule;
      await mkdir(dirname(outPath), { recursive: true });
      const result = await compileModule.compileEncounterMaterialization({
        priorPath,
        outPath,
        ...(compileNodes ? { compileNodes } : {}),
        ...(removedNodeIds && removedNodeIds.length > 0 ? { removedNodeIds } : {}),
        ...(infinigenPrompt ? { infinigenPrompt } : {}),
        ...(stationPayloads ? { stationPayloads } : {}),
      });
      const nodes = (result.report.compileNodes ?? []) as Array<{ wouldInvoke?: string | null }>;
      return context.json({
        schemaVersion: "openclinxr.world-compile.api.v1",
        scenarioId,
        acceptedCompileNodes: compileNodes?.length ?? 0,
        acceptedInfinigenPrompt: Boolean(infinigenPrompt),
        claimBoundary: "faculty_world_compile_plan_only",
        notEvidenceFor: ["live_blender_bake", "review_packet_promotion", "quest_readiness"],
        compileVersion: result.compileVersion,
        nodeCount: nodes.length,
        wouldInvokeBlenderCount: nodes.filter((node) => node.wouldInvoke === "blender").length,
        wouldInvokeTrellisCount: nodes.filter((node) => node.wouldInvoke === "trellis").length,
        skippedBakers: result.skippedBakers,
        priorPath: pathRelativeToRepo(repoRoot(), priorPath),
        outPath: pathRelativeToRepo(repoRoot(), outPath),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown_world_compile_error";
      return context.json({ error: "world_compile_failed", reason }, 500);
    }
  });
}

export { parseStationPayloads };

/** Scenario ids are slug-like; refuse anything that could escape a directory. */
const SCENARIO_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

/**
 * Resolve the newest dated encounter-materialization evidence JSON for a case
 * (e.g. peds_asthma_parent_anxiety_v1 ->
 * encounter-materialization-evidence-peds-asthma-parent-anxiety-2026-05-28.json).
 * The dated file name drops the `_vN` suffix and hyphenates; the compile's own
 * datedSiblingPath keeps the raw scenarioId, so both spellings are accepted.
 * Returns null when no dated JSON validates for the case — compile requires a
 * prior report or a bundle report.
 */
export async function resolvePriorEvidencePathForScenario(scenarioId: string, priorEvidenceDir: string): Promise<string | null> {
  const accepted = new Set([scenarioId, scenarioId.replace(/_(?:v\d+|\d+)$/, "")]);
  let entries: string[] = [];
  try {
    entries = await readdir(priorEvidenceDir);
  } catch {
    return null;
  }
  let best: { path: string; date: string } | null = null;
  for (const entry of entries) {
    const match = /^encounter-materialization-evidence-(.+)-(\d{4}-\d{2}-\d{2})\.json$/.exec(entry);
    if (!match) continue;
    const scenarioKey = match[1]?.replace(/-/g, "_");
    if (scenarioKey === undefined || !accepted.has(scenarioKey)) continue;
    const evidenceDate = match[2];
    if (evidenceDate === undefined) continue;
    if (!best || evidenceDate > best.date) {
      best = { path: join(priorEvidenceDir, entry), date: evidenceDate };
    }
  }
  if (!best) return null;
  // The file must actually be evidence.v1 for THIS case before a compile runs against it.
  try {
    const raw = JSON.parse(await readFile(best.path, "utf8")) as { schemaVersion?: unknown; scenarioId?: unknown };
    if (raw.schemaVersion !== "openclinxr.encounter-materialization-evidence.v1" || raw.scenarioId !== scenarioId) {
      return null;
    }
  } catch {
    return null;
  }
  return best.path;
}

/** Structural view of the factory compile runner (loaded non-statically). */
type WorldCompileModule = {
  compileEncounterMaterialization: (opts: {
    priorPath: string;
    outPath?: string;
    compileNodes?: unknown[];
    removedNodeIds?: string[];
    infinigenPrompt?: string;
    stationPayloads?: Record<string, Record<string, unknown>>;
  }) => Promise<{
    compileVersion: number;
    skippedBakers: string[];
    report: { scenarioId?: string | null; compileNodes?: unknown[] };
  }>;
};

function pathRelativeToRepo(repoRootPath: string, absolutePath: string): string {
  const prefix = repoRootPath.endsWith("/") ? repoRootPath : `${repoRootPath}/`;
  return absolutePath.startsWith(prefix) ? absolutePath.slice(prefix.length) : absolutePath;
}
