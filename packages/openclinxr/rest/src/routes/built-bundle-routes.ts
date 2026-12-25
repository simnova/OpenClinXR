/**
 * F4 — play the built patient in its own room (server side).
 *
 * An approved authored case version plays the bundle G1/G2 built for it
 * (`bundle-v<version>.json` under the recipe run folder in the asset store):
 * person GLB, LOD catalog + tiers, strand-hair groom/index/manifest, room
 * GLB/rig/report and any bundle equipment. Every file is hash-checked
 * against the bundle's recorded hashes (LOD tiers against the verified LOD
 * manifest) when the manifest is built and again when a file is served.
 *
 * Serving is by fixed slot only (`a0glb`, `a0hair`, `roomglb`, … and the LOD
 * catalog/tier routes) derived from the resolved bundle. No request path
 * ever reaches the file system unchecked: a slot that is not in the closed
 * bundle-derived map is a 404, and bundle-internal paths must stay inside
 * the case run folder.
 *
 * Approval binds the bundle identity: a review decision may carry
 * `builtBundleIdentity:<sha256>` evidence. The first verified serve under a
 * matching pin snapshots the bundle files under `approved-bundle/<identity>/`;
 * after that the approved version keeps playing that snapshot even if a
 * rebuild overwrites the working bundle. A pin with no matching snapshot
 * refuses learners as "older than the picture, review again".
 *
 * Learner answers carry only slot URLs — no absolute paths, no recipe picks,
 * no draft text, no hidden facts. Faculty preview (`?preview=faculty`)
 * returns the plain refusal message with per-file verdicts instead of a 409.
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { Scenario } from "@openclinxr/shared-schemas";
import type { Context, Hono } from "hono";
import type { ApiAppContext } from "../api-app-context.js";
import type { ApiAppVariables, ApiScenarioReviewDecisionRecord } from "../api-types.js";
import { authoredScenarioContentIdentity } from "../scenario-review-promotion.js";

export const BUILT_BUNDLE_IDENTITY_EVIDENCE_PREFIX = "builtBundleIdentity:";
const DEFAULT_RUNS_DIR = "/Volumes/files/openclinxr-assets/store/recipe-runs";
const SCENARIO_SLUG = /^[a-z0-9][a-z0-9_-]{0,127}$/u;
const LOD_TIERS = ["room", "approach", "full"] as const;
type LodTier = (typeof LOD_TIERS)[number];

const MESSAGES = {
  missing: "This case has no built patient and room yet. Build the patient and room, then it can be played.",
  stale:
    "This case changed after its patient and room were built. Build the patient and room again, then review it again.",
  damaged: "A built file for this case is damaged or missing. Build the patient and room again.",
  staleApproval:
    "The approval is older than the picture, review again. Build the patient and room, then review the case again.",
} as const;

type BundleFileRef = { abs: string; rel: string; sha?: string | undefined };
type ResolvedActor = {
  actorId: string;
  role: string;
  glb: BundleFileRef | null;
  lodManifest: BundleFileRef | null;
  tiers: Partial<Record<LodTier, BundleFileRef>>;
  hairGroom: BundleFileRef | null;
  hairIndex: BundleFileRef | null;
  hairManifest: BundleFileRef | null;
  ok: boolean;
};
type ResolvedEquipment = { equipmentId: string; glb: BundleFileRef };
type Resolution =
  | { kind: "shipped" }
  | { kind: "not_approved" }
  | { kind: "not_found" }
  | { kind: "refused"; reason: "missing_bundle" | "stale_bundle" | "damaged_bundle" | "stale_approval"; message: string; bundleIdentity?: string; actors: ResolvedActor[]; roomOk: boolean }
  | {
      kind: "built";
      bundleIdentity: string;
      bundle: Record<string, unknown>;
      baseDir: string;
      caseDir: string;
      actors: ResolvedActor[];
      room: { glb: BundleFileRef | null; rig: BundleFileRef | null; report: BundleFileRef | null };
      equipment: ResolvedEquipment[];
    };

type BundleShape = {
  caseId: string;
  version: number;
  identity: string | null;
  actors: Array<{
    actorId: string;
    glb: string;
    lod?: string | null;
    hair?: { groom?: string; manifest?: string; index?: string };
    hashes?: Record<string, string>;
  }>;
  room?: { glb?: string; rig?: string; report?: string; hashes?: Record<string, string> };
  equipment?: Array<{ equipmentId: string; glb: string; sha256?: string; hashes?: Record<string, string> }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function hashFile(abs: string): Promise<string | undefined> {
  try {
    return sha256Hex(await readFile(abs));
  } catch {
    return undefined;
  }
}

function insideDir(file: string, dir: string): boolean {
  const d = resolve(dir);
  const f = resolve(file);
  return f === d || f.startsWith(d.endsWith(sep) ? d : d + sep);
}

/** A bundle-internal path remapped onto the base (run folder or pinned snapshot). */
function refFor(abs: string, caseDir: string, baseDir: string, shaValue?: string): BundleFileRef | null {
  if (!abs || typeof abs !== "string") return null;
  const rel = relative(caseDir, abs);
  if (rel.startsWith("..") || rel === "" || rel.includes(`..${sep}`)) return null;
  const mapped = join(baseDir, rel);
  if (!insideDir(mapped, baseDir)) return null;
  return { abs: mapped, rel, ...(shaValue !== undefined ? { sha: shaValue } : {}) };
}

async function verifyRef(ref: BundleFileRef | null): Promise<boolean> {
  if (ref === null) return false;
  if (ref.sha === undefined) return false;
  const actual = await hashFile(ref.abs);
  return actual !== undefined && actual === ref.sha;
}

function bundleIdentityOf(bundle: BundleShape, caseDir: string, tierShas: string[]): string {
  const lines: string[] = [bundle.caseId, String(bundle.version), bundle.identity ?? ""];
  const entries: Array<[string, string]> = [];
  const collect = (hashes: Record<string, string> | undefined) => {
    for (const [p, h] of Object.entries(hashes ?? {})) {
      const rel = relative(caseDir, p);
      if (!rel.startsWith("..")) entries.push([rel, h]);
    }
  };
  for (const actor of bundle.actors) collect(actor.hashes);
  collect(bundle.room?.hashes);
  for (const row of bundle.equipment ?? []) collect(row.hashes);
  entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const [rel, h] of entries) lines.push(`${rel}:${h}`);
  lines.push(...tierShas);
  return sha256Hex(Buffer.from(lines.join("\n")));
}

async function loadBundleFile(bundlePath: string): Promise<{ text: string; bundle: BundleShape } | undefined> {
  let text: string;
  try {
    text = await readFile(bundlePath, "utf8");
  } catch {
    return undefined;
  }
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || typeof parsed["caseId"] !== "string" || typeof parsed["version"] !== "number" || !Array.isArray(parsed["actors"])) {
    throw new Error("bundle shape");
  }
  return { text, bundle: parsed as unknown as BundleShape };
}

async function resolveActors(
  bundle: BundleShape,
  scenario: Scenario,
  caseDir: string,
  baseDir: string,
): Promise<{ actors: ResolvedActor[]; tierShas: string[] }> {
  const actors: ResolvedActor[] = [];
  const tierShas: string[] = [];
  const scenarioActors = new Map(scenario.actors.map((a) => [a.actorId, a.role]));
  for (const entry of bundle.actors) {
    const role = scenarioActors.get(entry.actorId) ?? "other";
    const hashes = entry.hashes ?? {};
    const glb = refFor(entry.glb, caseDir, baseDir, hashes[entry.glb]);
    const lodManifest = entry.lod ? refFor(entry.lod, caseDir, baseDir, hashes[entry.lod]) : null;
    const hairGroom = entry.hair?.groom ? refFor(entry.hair.groom, caseDir, baseDir, hashes[entry.hair.groom]) : null;
    const hairIndex = entry.hair?.index ? refFor(entry.hair.index, caseDir, baseDir, hashes[entry.hair.index]) : null;
    const hairManifest = entry.hair?.manifest ? refFor(entry.hair.manifest, caseDir, baseDir, hashes[entry.hair.manifest]) : null;
    const tiers: Partial<Record<LodTier, BundleFileRef>> = {};
    let ok =
      scenarioActors.has(entry.actorId) &&
      (await verifyRef(glb)) &&
      (await verifyRef(hairGroom)) &&
      (await verifyRef(hairIndex));
    if (lodManifest !== null && (await verifyRef(lodManifest))) {
      try {
        const manifest = JSON.parse(await readFile(lodManifest.abs, "utf8")) as {
          tiers?: Record<string, { url?: unknown; sha256?: unknown }>;
        };
        for (const tier of LOD_TIERS) {
          const record = manifest.tiers?.[tier];
          const tierSha = typeof record?.sha256 === "string" ? record.sha256 : undefined;
          if (record?.url !== `tiers/${tier}.glb` || tierSha === undefined) continue;
          const tierAbs = join(caseDir, dirname(lodManifest.rel), "tiers", `${tier}.glb`);
          const ref = refFor(tierAbs, caseDir, baseDir, tierSha);
          if (ref !== null && (await verifyRef(ref))) {
            tiers[tier] = ref;
            tierShas.push(`${entry.actorId}:tier:${tier}:${tierSha}`);
          } else {
            ok = false;
          }
        }
      } catch {
        ok = false;
      }
    } else if (lodManifest !== null) {
      ok = false;
    }
    actors.push({ actorId: entry.actorId, role, glb, lodManifest, tiers, hairGroom, hairIndex, hairManifest, ok });
  }
  return { actors, tierShas };
}

type ResolvedParts = {
  actors: ResolvedActor[];
  room: { glb: BundleFileRef | null; rig: BundleFileRef | null; report: BundleFileRef | null };
  equipment: ResolvedEquipment[];
  bundleIdentity: string;
  allOk: boolean;
};

async function resolveFromBase(
  bundle: BundleShape,
  scenario: Scenario,
  caseDir: string,
  baseDir: string,
): Promise<ResolvedParts> {
  const { actors, tierShas } = await resolveActors(bundle, scenario, caseDir, baseDir);
  const roomHashes = bundle.room?.hashes ?? {};
  const roomGlb = bundle.room?.glb ? refFor(bundle.room.glb, caseDir, baseDir, roomHashes[bundle.room.glb]) : null;
  const roomRig = bundle.room?.rig ? refFor(bundle.room.rig, caseDir, baseDir, roomHashes[bundle.room.rig]) : null;
  const roomReport = bundle.room?.report ? refFor(bundle.room.report, caseDir, baseDir, roomHashes[bundle.room.report]) : null;
  const roomOk = (roomGlb === null || (await verifyRef(roomGlb))) && (roomRig === null || (await verifyRef(roomRig)));
  const equipment: ResolvedEquipment[] = [];
  let equipmentOk = true;
  for (const row of bundle.equipment ?? []) {
    const expected = row.sha256 ?? row.hashes?.[row.glb];
    const ref = refFor(row.glb, caseDir, baseDir, expected);
    if (ref === null || !(await verifyRef(ref))) {
      equipmentOk = false;
      continue;
    }
    equipment.push({ equipmentId: row.equipmentId, glb: ref });
  }
  const bundleIdentity = bundleIdentityOf(bundle, caseDir, tierShas);
  const allOk = actors.every((a) => a.ok) && roomOk && equipmentOk && actors.length > 0;
  return {
    actors,
    room: { glb: roomGlb, rig: roomRig, report: roomReport },
    equipment,
    bundleIdentity,
    allOk,
  };
}

function pinFromDecisions(
  decisions: ApiScenarioReviewDecisionRecord[],
  scenario: Scenario,
): string | undefined {
  const identity = authoredScenarioContentIdentity(scenario);
  const matching = decisions
    .filter((d) => d.scenarioId === scenario.scenarioId && d.version === scenario.version && d.decision === "approved")
    .filter((d) => d.evidenceRefs.some((ref) => ref === `authoredContentIdentity:${identity}`))
    .sort((a, b) => Date.parse(a.reviewedAt) - Date.parse(b.reviewedAt));
  for (let i = matching.length - 1; i >= 0; i -= 1) {
    const ref = matching[i]?.evidenceRefs.find((r) => r.startsWith(BUILT_BUNDLE_IDENTITY_EVIDENCE_PREFIX));
    if (ref !== undefined) return ref.slice(BUILT_BUNDLE_IDENTITY_EVIDENCE_PREFIX.length);
  }
  return undefined;
}

async function snapshotBundle(args: {
  bundleText: string;
  bundlePath: string;
  caseDir: string;
  pinnedDir: string;
  version: number;
  files: BundleFileRef[];
}): Promise<void> {
  await mkdir(args.pinnedDir, { recursive: true });
  for (const file of args.files) {
    const dest = join(args.pinnedDir, file.rel);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(file.abs, dest);
  }
  await writeFile(join(args.pinnedDir, `bundle-v${args.version}.json`), args.bundleText);
}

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

/** Register the F4 built-bundle play routes (manifest, fixed file slots, LOD catalog/tiers). */
export function registerBuiltBundleRoutes(
  app: Hono<{ Variables: ApiAppVariables }>,
  ctx: ApiAppContext,
  deps: BuiltBundleRouteDeps = {},
): void {
  const runsDirOf = () => deps.runsDir ?? process.env["OPENCLINXR_RECIPE_RUNS_DIR"] ?? DEFAULT_RUNS_DIR;
  const { persistence } = ctx;

  const approvedScenarioFor = async (scenarioId: string): Promise<
    { kind: "authored"; scenario: Scenario } | { kind: "shipped" } | { kind: "not_approved" } | { kind: "not_found" }
  > => {
    const listed = (await Promise.resolve(persistence.listAuthoredScenarios?.() ?? [])) as Scenario[];
    const versions = listed.filter((s) => s.scenarioId === scenarioId);
    const pool = versions.length > 0 ? versions : [(await Promise.resolve(persistence.getAuthoredScenario?.(scenarioId)))].filter((s): s is Scenario => s !== undefined);
    if (pool.length > 0) {
      const approved = pool.filter((s) => s.status === "approved").sort((a, b) => b.version - a.version)[0];
      return approved !== undefined ? { kind: "authored", scenario: approved } : { kind: "not_approved" };
    }
    return scenarioBank.some((s) => s.scenarioId === scenarioId) ? { kind: "shipped" } : { kind: "not_found" };
  };

  const resolveBundle = async (scenario: Scenario): Promise<Resolution> => {
    const runsDir = runsDirOf();
    const caseDir = join(runsDir, scenario.scenarioId);
    const bundlePath = join(caseDir, `bundle-v${scenario.version}.json`);
    const decisions = (await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? [])) as ApiScenarioReviewDecisionRecord[];
    const pin = pinFromDecisions(decisions, scenario);
    const expectedIdentity = authoredScenarioContentIdentity(scenario);

    const tryResolve = async (
      baseDir: string,
      path: string,
    ): Promise<{ resolved: Awaited<ReturnType<typeof resolveFromBase>>; bundle: BundleShape; text: string } | undefined> => {
      let loaded: Awaited<ReturnType<typeof loadBundleFile>>;
      try {
        loaded = await loadBundleFile(path);
      } catch {
        return undefined;
      }
      if (loaded === undefined) return undefined;
      const { bundle } = loaded;
      if (bundle.caseId !== scenario.scenarioId || bundle.version !== scenario.version) return undefined;
      const resolved = await resolveFromBase(bundle, scenario, caseDir, baseDir);
      return { resolved, bundle, text: loaded.text };
    };

    if (pin !== undefined) {
      const pinnedDir = join(caseDir, "approved-bundle", pin);
      const pinned = await tryResolve(pinnedDir, join(pinnedDir, `bundle-v${scenario.version}.json`));
      if (pinned !== undefined && pinned.resolved.bundleIdentity === pin && pinned.resolved.allOk) {
        return { kind: "built", bundleIdentity: pin, bundle: pinned.bundle, baseDir: pinnedDir, caseDir, actors: pinned.resolved.actors, room: pinned.resolved.room, equipment: pinned.resolved.equipment };
      }
      const current = await tryResolve(caseDir, bundlePath);
      if (current !== undefined && current.resolved.bundleIdentity === pin && current.resolved.allOk && current.bundle.identity === expectedIdentity) {
        const files = [
          ...current.resolved.actors.flatMap((a) => [a.glb, a.lodManifest, a.hairGroom, a.hairIndex, a.hairManifest, ...Object.values(a.tiers)]),
          current.resolved.room.glb,
          current.resolved.room.rig,
          current.resolved.room.report,
          ...current.resolved.equipment.map((e) => e.glb),
        ].filter((f): f is BundleFileRef => f !== null);
        await snapshotBundle({ bundleText: current.text, bundlePath, caseDir, pinnedDir, version: scenario.version, files });
        const snap = await tryResolve(pinnedDir, join(pinnedDir, `bundle-v${scenario.version}.json`));
        if (snap !== undefined && snap.resolved.allOk) {
          return { kind: "built", bundleIdentity: pin, bundle: snap.bundle, baseDir: pinnedDir, caseDir, actors: snap.resolved.actors, room: snap.resolved.room, equipment: snap.resolved.equipment };
        }
        return { kind: "built", bundleIdentity: pin, bundle: current.bundle, baseDir: caseDir, caseDir, actors: current.resolved.actors, room: current.resolved.room, equipment: current.resolved.equipment };
      }
      // Same identity but the files themselves no longer verify: damaged, not stale.
      const sameIdentityDamaged =
        (pinned !== undefined && pinned.resolved.bundleIdentity === pin && !pinned.resolved.allOk) ||
        (current !== undefined && current.resolved.bundleIdentity === pin && !current.resolved.allOk);
      if (sameIdentityDamaged) {
        const bad = pinned !== undefined && pinned.resolved.bundleIdentity === pin ? pinned : current;
        return { kind: "refused", reason: "damaged_bundle", message: MESSAGES.damaged, bundleIdentity: pin, actors: bad?.resolved.actors ?? [], roomOk: false };
      }
      if (pinned === undefined && current === undefined) {
        return { kind: "refused", reason: "missing_bundle", message: MESSAGES.missing, actors: [], roomOk: false };
      }
      if (pinned !== undefined) {
        return { kind: "refused", reason: "stale_approval", message: MESSAGES.staleApproval, bundleIdentity: pinned.resolved.bundleIdentity, actors: pinned.resolved.actors, roomOk: true };
      }
      return { kind: "refused", reason: "stale_approval", message: MESSAGES.staleApproval, actors: [], roomOk: false };
    }

    let loaded: Awaited<ReturnType<typeof loadBundleFile>>;
    try {
      loaded = await loadBundleFile(bundlePath);
    } catch {
      return { kind: "refused", reason: "damaged_bundle", message: MESSAGES.damaged, actors: [], roomOk: false };
    }
    if (loaded === undefined) {
      return { kind: "refused", reason: "missing_bundle", message: MESSAGES.missing, actors: [], roomOk: false };
    }
    const { bundle } = loaded;
    if (bundle.caseId !== scenario.scenarioId || bundle.version !== scenario.version || bundle.identity !== expectedIdentity) {
      return { kind: "refused", reason: "stale_bundle", message: MESSAGES.stale, actors: [], roomOk: false };
    }
    const resolved = await resolveFromBase(bundle, scenario, caseDir, caseDir);
    if (!resolved.allOk) {
      return { kind: "refused", reason: "damaged_bundle", message: MESSAGES.damaged, bundleIdentity: resolved.bundleIdentity, actors: resolved.actors, roomOk: resolved.room.glb !== null };
    }
    return { kind: "built", bundleIdentity: resolved.bundleIdentity, bundle, baseDir: caseDir, caseDir, actors: resolved.actors, room: resolved.room, equipment: resolved.equipment };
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
        ...Object.values(a.tiers).map((t) => t?.abs ?? null),
      ]),
      resolution.room.glb?.abs ?? null,
      resolution.room.rig?.abs ?? null,
    ].filter((p): p is string => p !== null);
  };

  const resolveCached = async (scenario: Scenario): Promise<Resolution> => {
    const caseDir = join(runsDirOf(), scenario.scenarioId);
    const bundlePath = join(caseDir, `bundle-v${scenario.version}.json`);
    const decisions = (await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? [])) as ApiScenarioReviewDecisionRecord[];
    const pin = pinFromDecisions(decisions, scenario);
    const cached = resolutionCache.get(bundlePath);
    // Refusals are never cached: a damaged/missing verdict depends on files
    // the refused resolution may not list, and a rebuilt bundle must be
    // seen on the next request.
    if (cached !== undefined && cached.resolution.kind === "built" && cached.pin === pin && (await cacheKey(filesOf(cached.resolution, bundlePath), bundlePath)) === cached.key) {
      return cached.resolution;
    }
    const resolution = await resolveBundle(scenario);
    resolutionCache.set(bundlePath, { key: await cacheKey(filesOf(resolution, bundlePath), bundlePath), pin, resolution });
    return resolution;
  };

  const slotMapFor = (resolution: Resolution): Map<string, { abs: string; sha: string | undefined; verified: boolean }> => {
    const map = new Map<string, { abs: string; sha: string | undefined; verified: boolean }>();
    if (resolution.kind !== "built" && resolution.kind !== "refused") return map;
    const put = (slot: string, ref: BundleFileRef | null, verified: boolean) => {
      if (ref !== null) map.set(slot, { abs: ref.abs, sha: ref.sha, verified });
    };
    resolution.actors.forEach((actor, i) => {
      put(`a${i}glb`, actor.glb, actor.ok);
      put(`a${i}hair`, actor.hairGroom, actor.hairGroom !== null);
      put(`a${i}hairindex`, actor.hairIndex, actor.hairIndex !== null);
      put(`a${i}hairmanifest`, actor.hairManifest, actor.hairManifest !== null);
      put(`a${i}lodmanifest`, actor.lodManifest, actor.lodManifest !== null);
    });
    if (resolution.kind === "built") {
      put("roomglb", resolution.room.glb, resolution.room.glb !== null);
      put("roomrig", resolution.room.rig, resolution.room.rig !== null);
      put("roomreport", resolution.room.report, resolution.room.report !== null);
      resolution.equipment.forEach((row, j) => put(`e${j}glb`, row.glb, true));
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
          glb: `${base}/files/a${i}glb${suffix}`,
          lodCatalog: `${base}/lod/a${i}/manifest.json${suffix}`,
          hairIndex: `${base}/files/a${i}hairindex${suffix}`,
          hairGroom: `${base}/files/a${i}hair${suffix}`,
          hairManifest: `${base}/files/a${i}hairmanifest${suffix}`,
          sha256: { glb: actor.glb?.sha },
        })),
        room: resolution.room.glb !== null ? { glb: `${base}/files/roomglb${suffix}`, rig: `${base}/files/roomrig${suffix}` } : null,
        equipment: resolution.equipment.map((row, j) => ({ equipmentId: row.equipmentId, glb: `${base}/files/e${j}glb${suffix}` })),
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
          ok: actor.ok,
          ...(actor.ok && actor.glb !== null
            ? {
                glb: `${base}/files/a${i}glb${suffix}`,
                lodCatalog: `${base}/lod/a${i}/manifest.json${suffix}`,
                hairIndex: `${base}/files/a${i}hairindex${suffix}`,
                hairGroom: `${base}/files/a${i}hair${suffix}`,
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

  app.get("/scenarios/:scenarioId/built-bundle", async (context) => {
    const scenarioId = guardScenarioId(context);
    if (scenarioId === undefined) return context.json({ error: "This case id is not valid." }, 400);
    const found = await approvedScenarioFor(scenarioId);
    if (found.kind === "shipped") return context.json({ play: "shipped" });
    if (found.kind === "not_approved") return context.json({ error: "authored_scenario_not_approved", reason: "not_approved" }, 404);
    if (found.kind === "not_found") return context.json({ error: "authored_scenario_not_found" }, 404);
    const preview = new URL(context.req.url).searchParams.get("preview") === "faculty";
    const resolution = await resolveCached(found.scenario);
    if (resolution.kind === "refused" && !preview) {
      return context.json({ error: resolution.message, reason: resolution.reason }, 409);
    }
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
    const preview = new URL(context.req.url).searchParams.get("preview") === "faculty";
    const resolution = await resolveCached(found.scenario);
    const entry = slotMapFor(resolution).get(slot);
    if (entry === undefined || entry.abs === undefined) {
      return context.json({ error: "That built file does not exist for this case." }, 404);
    }
    if (resolution.kind === "refused" && !preview) {
      return context.json({ error: resolution.message, reason: resolution.reason }, 409);
    }
    if (entry.sha === undefined || !(await verifyRef({ abs: entry.abs, rel: entry.abs, sha: entry.sha }))) {
      return context.json({ error: MESSAGES.damaged, reason: "damaged_bundle" }, 409);
    }
    const bytes = await readFile(entry.abs).catch(() => undefined);
    if (bytes === undefined) return context.json({ error: MESSAGES.damaged, reason: "damaged_bundle" }, 409);
    const type = slot.endsWith("hair") ? "application/octet-stream" : entry.abs.endsWith(".json") ? "application/json" : "model/gltf-binary";
    return context.body(new Uint8Array(bytes), 200, { "content-type": type, "content-length": String(bytes.length) });
  };

  app.get("/scenarios/:scenarioId/built-bundle/files/:slot", (context) => serveSlot(context, context.req.param("slot") ?? ""));

  app.get("/scenarios/:scenarioId/built-bundle/lod/:aidx/manifest.json", async (context) => {
    const scenarioId = guardScenarioId(context);
    if (scenarioId === undefined) return context.json({ error: "This case id is not valid." }, 400);
    const found = await approvedScenarioFor(scenarioId);
    if (found.kind !== "authored") return context.json({ error: "That built file does not exist for this case." }, 404);
    const preview = new URL(context.req.url).searchParams.get("preview") === "faculty";
    const resolution = await resolveCached(found.scenario);
    if (resolution.kind !== "built" && !(preview && resolution.kind === "refused")) {
      if (resolution.kind === "refused") return context.json({ error: resolution.message, reason: resolution.reason }, 409);
      return context.json({ error: "That built file does not exist for this case." }, 404);
    }
    const index = Number(context.req.param("aidx")?.replace(/^a/, ""));
    const actor = resolution.actors[index];
    if (actor?.lodManifest === null || actor?.lodManifest === undefined || actor.lodManifest.sha === undefined) {
      return context.json({ error: "That built file does not exist for this case." }, 404);
    }
    if (!(await verifyRef(actor.lodManifest))) return context.json({ error: MESSAGES.damaged, reason: "damaged_bundle" }, 409);
    try {
      const manifest = JSON.parse(await readFile(actor.lodManifest.abs, "utf8")) as Record<string, unknown>;
      const source = isRecord(manifest["source"]) ? { ...manifest["source"], file: "person.glb" } : manifest["source"];
      return context.json({ ...manifest, source });
    } catch {
      return context.json({ error: MESSAGES.damaged, reason: "damaged_bundle" }, 409);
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
    const preview = new URL(context.req.url).searchParams.get("preview") === "faculty";
    const resolution = await resolveCached(found.scenario);
    if (resolution.kind === "refused" && !preview) return context.json({ error: resolution.message, reason: resolution.reason }, 409);
    if (resolution.kind !== "built") return context.json({ error: "That built file does not exist for this case." }, 404);
    const index = Number(context.req.param("aidx")?.replace(/^a/, ""));
    const ref = resolution.actors[index]?.tiers[tier];
    if (ref === undefined || !(await verifyRef(ref))) {
      return context.json({ error: MESSAGES.damaged, reason: "damaged_bundle" }, 409);
    }
    const bytes = await readFile(ref.abs).catch(() => undefined);
    if (bytes === undefined) return context.json({ error: MESSAGES.damaged, reason: "damaged_bundle" }, 409);
    return context.body(new Uint8Array(bytes), 200, { "content-type": "model/gltf-binary", "content-length": String(bytes.length) });
  });
}
