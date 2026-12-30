/**
 * P1 — play routes for an approved case's built bundle (server side).
 *
 * Resolution, identity and approval-time snapshotting live in
 * `@openclinxr/case-approval`; this file is only the HTTP contract:
 * - learner answers on refusal carry only "This case is not ready yet.
 *   Ask your faculty." — the precise reason (missing/damaged/older) goes
 *   to faculty preview and the server log (`console.warn` below);
 * - faculty preview (`?preview=faculty`) is guarded by the same
 *   `hasFacultyAccess(context.get("identity"))` check as every other
 *   faculty route (`packages/openclinxr/auth/src/jwt.ts`); the dev-default
 *   admin identity therefore previews in local mode only, exactly as on
 *   the other faculty routes, and a learner token never previews;
 * - files serve by fixed slot from the closed bundle-derived map; slots
 *   the client does not need (hair manifest, room report, LOD manifest
 *   as a file slot) are not served at all.
 */
import { readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";

import { hasFacultyAccess } from "@openclinxr/auth";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { Scenario } from "@openclinxr/shared-schemas";
import type { Context, Hono } from "hono";
import type { ApiAppContext } from "../api-app-context.js";
import type { ApiAppVariables, ApiScenarioReviewDecisionRecord } from "../api-types.js";
import {
  LEARNER_NOT_READY_MESSAGE,
  LOD_TIERS,
  PRECISE_REFUSAL_MESSAGES,
  pinFromDecisions,
  projectLodManifestForLearner,
  resolveBundleForScenario,
  runsDirOf,
  verifyRef,
  type BundleFileRef,
  type Resolution,
} from "@openclinxr/case-approval";
import { pediatricianClinicalApprovalCounts } from "@openclinxr/case-approval";
import { retiredAtOrAbove } from "@rest-lib/exam-assembly";

const SLOT_TYPES: Readonly<Record<string, string>> = {
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
};

const SCENARIO_SLUG = /^[a-z0-9][a-z0-9_-]{0,127}$/u;

/** Cache keyed by bundle path; revalidated by stat so a changed file re-hashes. */
const resolutionCache = new Map<string, { key: string; pin: string | undefined; resolution: Resolution }>();

async function cacheKey(files: Array<string | null>, bundlePath: string): Promise<string> {
  const parts: string[] = [];
  for (const p of [bundlePath, ...files]) {
    if (p === null) continue;
    const s = await stat(p).then((v) => `${v.mtimeMs}:${v.size}`).catch(() => "missing");
    parts.push(`${p}=${s}`);
  }
  return parts.join("|");
}

export type BuiltBundleRouteDeps = { runsDir?: string };

/** Register the built-bundle play routes (manifest, fixed file slots, LOD catalog/tiers). */
export function registerBuiltBundleRoutes(
  app: Hono<{ Variables: ApiAppVariables }>,
  ctx: ApiAppContext,
  deps: BuiltBundleRouteDeps = {},
): void {
  const { persistence } = ctx;

  const approvedScenarioFor = async (scenarioId: string): Promise<
    { kind: "authored"; scenario: Scenario } | { kind: "shipped" } | { kind: "not_approved" } | { kind: "not_found" }
  > => {
    const listed = (await Promise.resolve(persistence.listAuthoredScenarios?.() ?? [])) as Scenario[];
    const versions = listed.filter((s) => s.scenarioId === scenarioId);
    const pool = versions.length > 0 ? versions : [(await Promise.resolve(persistence.getAuthoredScenario?.(scenarioId)))].filter((s): s is Scenario => s !== undefined);
    if (pool.length > 0) {
      // RV1: a child case approved before the specialty statement existed
      // does not play as approved until its clinical step states
      // pediatrician again.
      const decisions = (await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? [])) as ApiScenarioReviewDecisionRecord[];
      // MVP8B: an approved version at or below a retired version of the same
      // case does not play (a newer approved version above the retirement
      // still does); the shipped fallback below is reached only when nothing
      // is stored for the case at all.
      const approved = pool
        .filter((s) => s.status === "approved" && pediatricianClinicalApprovalCounts(s, decisions)
          && !retiredAtOrAbove(pool, s))
        .sort((a, b) => b.version - a.version)[0];
      return approved !== undefined ? { kind: "authored", scenario: approved } : { kind: "not_approved" };
    }
    return scenarioBank.some((s) => s.scenarioId === scenarioId) ? { kind: "shipped" } : { kind: "not_found" };
  };

  const filesOf = (resolution: Resolution, bundlePath: string): string[] => {
    if (resolution.kind !== "built") return [bundlePath];
    return [
      bundlePath,
      ...resolution.actors.flatMap((a) => [
        a.glb?.abs ?? null,
        a.lodManifest?.abs ?? null,
        a.hairGroom?.abs ?? null,
        a.hairIndex?.abs ?? null,
        a.restingPose?.abs ?? null,
        ...Object.values(a.skinHigh ?? {}).map((ref) => ref.abs),
        ...Object.values(a.tiers).map((t) => t?.abs ?? null),
      ]),
      resolution.room.glb?.abs ?? null,
      resolution.room.rig?.abs ?? null,
      resolution.room.report?.abs ?? null,
      resolution.room.layoutPlan?.abs ?? null,
    ].filter((p): p is string => p !== null);
  };

  const resolveCached = async (scenario: Scenario): Promise<Resolution> => {
    const caseDir = join(runsDirOf(deps), scenario.scenarioId);
    const bundlePath = join(caseDir, `bundle-v${scenario.version}.json`);
    const decisions = (await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? [])) as ApiScenarioReviewDecisionRecord[];
    const pin = pinFromDecisions(decisions, scenario);
    const cached = resolutionCache.get(bundlePath);
    // Refusals are never served from cache: a rebuilt/restored bundle must
    // be seen on the next request.
    if (cached !== undefined && cached.resolution.kind === "built" && cached.pin === pin && (await cacheKey(filesOf(cached.resolution, bundlePath), bundlePath)) === cached.key) {
      return cached.resolution;
    }
    const resolution = await resolveBundleForScenario({ scenario, pin, runsDir: runsDirOf(deps) });
    resolutionCache.set(bundlePath, { key: await cacheKey(filesOf(resolution, bundlePath), bundlePath), pin, resolution });
    return resolution;
  };

  const slotMapFor = (resolution: Resolution): Map<string, { abs: string; sha: string | undefined }> => {
    const map = new Map<string, { abs: string; sha: string | undefined }>();
    if (resolution.kind !== "built" && resolution.kind !== "refused") return map;
    // Only slots the client loads: person, hair groom + index, room GLB +
    // rig, bundle equipment. The hair manifest, room report and the LOD
    // manifest file slot are deliberately absent — the LOD catalog has
    // its own route below.
    const put = (slot: string, ref: BundleFileRef | null) => {
      if (ref !== null) map.set(slot, { abs: ref.abs, sha: ref.sha });
    };
    resolution.actors.forEach((actor, i) => {
      put(`a${i}glb`, actor.glb);
      put(`a${i}hair`, actor.hairGroom);
      put(`a${i}hairindex`, actor.hairIndex);
      put(`a${i}pose`, actor.restingPose);
      for (const ref of Object.values(actor.skinHigh ?? {})) put(`skin/a${i}/${basename(ref.rel)}`, ref);
    });
    if (resolution.kind === "built") {
      put("roomglb", resolution.room.glb);
      put("roomrig", resolution.room.rig);
      resolution.equipment.forEach((row, j) => {
        put(`e${j}glb`, row.glb);
      });
    }
    return map;
  };

  const manifestFor = (scenario: Scenario, resolution: Resolution, preview: boolean) => {
    const base = `/scenarios/${scenario.scenarioId}/built-bundle`;
    const suffix = preview ? "?preview=faculty" : "";
    if (resolution.kind === "built") {
      return {
        play: "built",
        bundleIdentity: resolution.bundleIdentity,
        version: scenario.version,
        actors: resolution.actors.map((actor, i) => ({
          actorId: actor.actorId,
          role: actor.role,
          // PHY12 fix 7: the built bundle's cast carries the display name so
          // name addressing works even when scenarioForContext() is empty.
          displayName: scenario.actors.find((candidate) => candidate.actorId === actor.actorId)?.displayName,
          glb: `${base}/files/a${i}glb${suffix}`,
          lodCatalog: `${base}/lod/a${i}/manifest.json${suffix}`,
          hairIndex: `${base}/files/a${i}hairindex${suffix}`,
          hairGroom: `${base}/files/a${i}hair${suffix}`,
          ...(actor.restingPose !== null ? { restingPose: `${base}/files/a${i}pose${suffix}` } : {}),
          ...(actor.skinHigh !== null ? { skinHigh: `${base}/skin/a${i}/manifest.json${suffix}` } : {}),
          sha256: { glb: actor.glb?.sha, ...(actor.restingPose !== null ? { restingPose: actor.restingPose.sha } : {}) },
        })),
        room: resolution.room.glb !== null ? { glb: `${base}/files/roomglb${suffix}`, rig: `${base}/files/roomrig${suffix}` } : null,
        equipment: resolution.equipment.map((row, j) => ({ equipmentId: row.equipmentId, glb: `${base}/files/e${j}glb${suffix}` })),
        // LAY2: planned placements in runtime coordinates, from the
        // hash-checked plan. Absent on old bundles (plays exactly as before).
        ...(resolution.layout !== undefined ? { layout: resolution.layout } : {}),
      };
    }
    if (resolution.kind === "refused") {
      return {
        play: "refused_preview",
        reason: resolution.reason,
        message: resolution.message,
        ...(resolution.bundleIdentity !== undefined ? { bundleIdentity: resolution.bundleIdentity } : {}),
        actors: resolution.actors.map((actor, i) => ({
          actorId: actor.actorId,
          role: actor.role,
          displayName: scenario.actors.find((candidate) => candidate.actorId === actor.actorId)?.displayName,
          ok: actor.ok,
          ...(actor.ok && actor.glb !== null
            ? {
                glb: `${base}/files/a${i}glb${suffix}`,
                lodCatalog: `${base}/lod/a${i}/manifest.json${suffix}`,
                hairIndex: `${base}/files/a${i}hairindex${suffix}`,
                hairGroom: `${base}/files/a${i}hair${suffix}`,
                ...(actor.restingPose !== null ? { restingPose: `${base}/files/a${i}pose${suffix}` } : {}),
                ...(actor.skinHigh !== null ? { skinHigh: `${base}/skin/a${i}/manifest.json${suffix}` } : {}),
              }
            : {}),
        })),
        room: null,
        equipment: [],
      };
    }
    return { play: resolution.kind };
  };

  const guardScenarioId = (context: Context<{ Variables: ApiAppVariables }>): string | undefined => {
    const scenarioId = context.req.param("scenarioId") ?? "";
    return SCENARIO_SLUG.test(scenarioId) ? scenarioId : undefined;
  };

  const wantsPreview = (context: Context<{ Variables: ApiAppVariables }>): boolean =>
    new URL(context.req.url).searchParams.get("preview") === "faculty";
  // Same guard as every other faculty route (admin-graphql-routes.ts:45).
  const isFacultyPreview = (context: Context<{ Variables: ApiAppVariables }>): boolean =>
    wantsPreview(context) && hasFacultyAccess(context.get("identity"));

  const refuseLearner = (context: Context<{ Variables: ApiAppVariables }>, scenarioId: string, resolution: Extract<Resolution, { kind: "refused" }>) => {
    console.warn(`built-bundle refused scenario=${scenarioId} reason=${resolution.reason} bundleIdentity=${resolution.bundleIdentity ?? "none"}`);
    return context.json({ error: LEARNER_NOT_READY_MESSAGE }, 409);
  };

  // P2: every learner refusal on every route carries only the generic
  // message; the precise damaged reason is faculty-preview only.
  const damagedRefusal = (context: Context<{ Variables: ApiAppVariables }>, scenarioId: string, preview: boolean) => {
    if (!preview) {
      console.warn(`built-bundle refused scenario=${scenarioId} reason=damaged_bundle`);
      return context.json({ error: LEARNER_NOT_READY_MESSAGE }, 409);
    }
    return context.json({ error: PRECISE_REFUSAL_MESSAGES.damaged, reason: "damaged_bundle" }, 409);
  };

  app.get("/scenarios/:scenarioId/built-bundle", async (context) => {
    const scenarioId = guardScenarioId(context);
    if (scenarioId === undefined) return context.json({ error: "This case id is not valid." }, 400);
    const found = await approvedScenarioFor(scenarioId);
    if (found.kind === "shipped") return context.json({ play: "shipped" });
    if (found.kind === "not_approved") return context.json({ error: "authored_scenario_not_approved", reason: "not_approved" }, 404);
    if (found.kind === "not_found") return context.json({ error: "authored_scenario_not_found" }, 404);
    const preview = isFacultyPreview(context);
    const resolution = await resolveCached(found.scenario);
    if (resolution.kind === "refused" && !preview) return refuseLearner(context, scenarioId, resolution);
    return context.json(manifestFor(found.scenario, resolution, preview));
  });

  const serveSlot = async (
    context: Context<{ Variables: ApiAppVariables }>,
    slot: string,
  ): Promise<Response> => {
    const scenarioId = guardScenarioId(context);
    if (scenarioId === undefined) return context.json({ error: "This case id is not valid." }, 400);
    const found = await approvedScenarioFor(scenarioId);
    if (found.kind === "shipped") return context.json({ error: "This case plays its shipped files, not a built bundle." }, 404);
    if (found.kind !== "authored") return context.json({ error: "authored_scenario_not_found" }, 404);
    const preview = isFacultyPreview(context);
    const resolution = await resolveCached(found.scenario);
    const entry = slotMapFor(resolution).get(slot);
    if (entry === undefined || entry.abs === undefined) {
      return context.json({ error: "That built file does not exist for this case." }, 404);
    }
    if (resolution.kind === "refused" && !preview) return refuseLearner(context, scenarioId, resolution);
    if (entry.sha === undefined || !(await verifyRef({ abs: entry.abs, rel: entry.abs, sha: entry.sha }))) {
      return damagedRefusal(context, scenarioId, preview);
    }
    const bytes = await readFile(entry.abs).catch(() => undefined);
    if (bytes === undefined) return damagedRefusal(context, scenarioId, preview);
    const type = slot.endsWith("hair") ? "application/octet-stream" : (SLOT_TYPES[extname(entry.abs)] ?? "model/gltf-binary");
    return context.body(new Uint8Array(bytes), 200, { "content-type": type, "content-length": String(bytes.length) });
  };

  app.get("/scenarios/:scenarioId/built-bundle/files/:slot", (context) => serveSlot(context, context.req.param("slot") ?? ""));

  app.get("/scenarios/:scenarioId/built-bundle/skin/:aidx/:file", (context) =>
    serveSlot(context, `skin/${context.req.param("aidx") ?? ""}/${context.req.param("file") ?? ""}`));

  app.get("/scenarios/:scenarioId/built-bundle/lod/:aidx/manifest.json", async (context) => {
    const scenarioId = guardScenarioId(context);
    if (scenarioId === undefined) return context.json({ error: "This case id is not valid." }, 400);
    const found = await approvedScenarioFor(scenarioId);
    if (found.kind !== "authored") return context.json({ error: "That built file does not exist for this case." }, 404);
    const preview = isFacultyPreview(context);
    const resolution = await resolveCached(found.scenario);
    if (resolution.kind !== "built" && !(preview && resolution.kind === "refused")) {
      if (resolution.kind === "refused") return refuseLearner(context, scenarioId, resolution);
      return context.json({ error: "That built file does not exist for this case." }, 404);
    }
    const index = Number(context.req.param("aidx")?.replace(/^a/, ""));
    const actor = resolution.actors[index];
    if (actor?.lodManifest === null || actor?.lodManifest === undefined || actor.lodManifest.sha === undefined) {
      return context.json({ error: "That built file does not exist for this case." }, 404);
    }
    if (!(await verifyRef(actor.lodManifest))) return damagedRefusal(context, scenarioId, preview);
    try {
      const manifest = JSON.parse(await readFile(actor.lodManifest.abs, "utf8")) as Record<string, unknown>;
      return context.json(projectLodManifestForLearner(manifest));
    } catch {
      return damagedRefusal(context, scenarioId, preview);
    }
  });

  app.get("/scenarios/:scenarioId/built-bundle/lod/:aidx/tiers/:tierFile", async (context) => {
    const scenarioId = guardScenarioId(context);
    if (scenarioId === undefined) return context.json({ error: "This case id is not valid." }, 400);
    const tierFile = context.req.param("tierFile") ?? "";
    const tier = LOD_TIERS.find((t) => tierFile === `${t}.glb`);
    if (tier === undefined) return context.json({ error: "That built file does not exist for this case." }, 404);
    const found = await approvedScenarioFor(scenarioId);
    if (found.kind !== "authored") return context.json({ error: "That built file does not exist for this case." }, 404);
    const preview = isFacultyPreview(context);
    const resolution = await resolveCached(found.scenario);
    if (resolution.kind === "refused" && !preview) return refuseLearner(context, scenarioId, resolution);
    if (resolution.kind !== "built") return context.json({ error: "That built file does not exist for this case." }, 404);
    const index = Number(context.req.param("aidx")?.replace(/^a/, ""));
    const ref = resolution.actors[index]?.tiers[tier];
    if (ref === undefined || !(await verifyRef(ref))) {
      return damagedRefusal(context, scenarioId, preview);
    }
    const bytes = await readFile(ref.abs).catch(() => undefined);
    if (bytes === undefined) return damagedRefusal(context, scenarioId, preview);
    return context.body(new Uint8Array(bytes), 200, { "content-type": "model/gltf-binary", "content-length": String(bytes.length) });
  });
}
