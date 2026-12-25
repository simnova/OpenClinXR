/**
 * P1 — built-bundle resolution core (shared by the play routes and by the
 * review-approval path).
 *
 * An approved authored case plays only the bundle approved for it. The
 * bundle identity is computed from RECORDED hashes only (the bundle file's
 * hash map plus the LOD tier shas recorded in the verified-as-recorded LOD
 * manifest), never from whether the bytes happened to match, so a changed
 * byte in a pinned tier still computes the pinned identity and reads
 * "damaged", not "older than the picture".
 *
 * Every recorded file counts where the recipe (the bundle) says there is
 * one: person GLB, LOD manifest + all three tiers (expected URLs only),
 * hair groom/index/manifest, room GLB/rig/report, and every equipment GLB.
 * A missing entry or a wrong hash refuses.
 *
 * Approval-time snapshotting lives here too: `snapshotCompleteBundleForScenario`
 * verifies the working bundle end to end and copies it under
 * `approved-bundle/<identity>/`. Play never writes a snapshot.
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { authoredContentIdentity } from "@openclinxr/domain";
import type { Scenario } from "@openclinxr/shared-schemas";

// The one shared authored-content identity (scenario-review-promotion's
// `authoredScenarioContentIdentity` wraps exactly this function).
const authoredScenarioContentIdentity = authoredContentIdentity;

export const BUILT_BUNDLE_IDENTITY_EVIDENCE_PREFIX = "builtBundleIdentity:";
export const LEARNER_NOT_READY_MESSAGE = "This case is not ready yet. Ask your faculty.";
export const DEFAULT_RUNS_DIR = "/Volumes/files/openclinxr-assets/store/recipe-runs";
const LOD_TIERS = ["room", "approach", "full"] as const;
export type LodTier = (typeof LOD_TIERS)[number];
export { LOD_TIERS };

export const PRECISE_REFUSAL_MESSAGES = {
  missing: "This case has no built patient and room yet. Build the patient and room, then it can be played.",
  stale:
    "This case changed after its patient and room were built. Build the patient and room again, then review it again.",
  damaged: "A built file for this case is damaged or missing. Build the patient and room again.",
  staleApproval:
    "The approval is older than the picture, review again. Build the patient and room, then review the case again.",
} as const;

export type BundleFileRef = { abs: string; rel: string; sha?: string | undefined };
export type ResolvedActor = {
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
export type ResolvedEquipment = { equipmentId: string; glb: BundleFileRef };
export type Resolution =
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

export type BundleShape = {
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

export function runsDirOf(deps: { runsDir?: string } = {}): string {
  return deps.runsDir ?? process.env["OPENCLINXR_RECIPE_RUNS_DIR"] ?? DEFAULT_RUNS_DIR;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sha256Hex(bytes: Buffer): string {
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

export async function verifyRef(ref: BundleFileRef | null): Promise<boolean> {
  if (ref === null) return false;
  if (ref.sha === undefined) return false;
  const actual = await hashFile(ref.abs);
  return actual !== undefined && actual === ref.sha;
}

/**
 * Identity from recorded hashes only: the bundle's own hash maps plus the
 * tier shas recorded in the LOD manifest. Callers push a tier sha whenever
 * the manifest records one, whether or not the tier bytes verify.
 */
export function bundleIdentityOf(bundle: BundleShape, caseDir: string, tierShas: string[]): string {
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
    let ok = scenarioActors.has(entry.actorId) && (await verifyRef(glb));
    // Hair counts where the bundle declares it: groom, index AND manifest.
    if (entry.hair !== undefined && entry.hair !== null) {
      ok = ok && (await verifyRef(hairGroom)) && (await verifyRef(hairIndex)) && (await verifyRef(hairManifest));
    }
    if (entry.lod) {
      if (lodManifest === null) {
        ok = false;
      } else {
        if (!(await verifyRef(lodManifest))) ok = false;
        try {
          const manifest = JSON.parse(await readFile(lodManifest.abs, "utf8")) as {
            tiers?: Record<string, { url?: unknown; sha256?: unknown }>;
          };
          for (const tier of LOD_TIERS) {
            const record = manifest.tiers?.[tier];
            const tierSha = typeof record?.sha256 === "string" ? record.sha256 : undefined;
            // Recorded tier shas enter the identity whether or not the
            // tier bytes verify — identity comes from the recording.
            if (tierSha !== undefined) tierShas.push(`${entry.actorId}:tier:${tier}:${tierSha}`);
            if (record?.url !== `tiers/${tier}.glb` || tierSha === undefined) {
              ok = false;
              continue;
            }
            const tierAbs = join(caseDir, dirname(lodManifest.rel), "tiers", `${tier}.glb`);
            const ref = refFor(tierAbs, caseDir, baseDir, tierSha);
            if (ref !== null && (await verifyRef(ref))) {
              tiers[tier] = ref;
            } else {
              ok = false;
            }
          }
        } catch {
          ok = false;
        }
      }
    }
    actors.push({ actorId: entry.actorId, role, glb, lodManifest, tiers, hairGroom, hairIndex, hairManifest, ok });
  }
  tierShas.sort();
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
  // The room counts whole: GLB, rig and report, where the bundle says so.
  const roomOk =
    roomGlb !== null &&
    roomRig !== null &&
    roomReport !== null &&
    (await verifyRef(roomGlb)) &&
    (await verifyRef(roomRig)) &&
    (await verifyRef(roomReport));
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

export function pinFromDecisions(
  decisions: Array<{ scenarioId: string; version: number; decision: string; reviewedAt: string; evidenceRefs: readonly string[] }>,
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

function snapshotFilesOf(resolved: ResolvedParts): BundleFileRef[] {
  return [
    ...resolved.actors.flatMap((a) => [a.glb, a.lodManifest, a.hairGroom, a.hairIndex, a.hairManifest, ...Object.values(a.tiers)]),
    resolved.room.glb,
    resolved.room.rig,
    resolved.room.report,
    ...resolved.equipment.map((e) => e.glb),
  ].filter((f): f is BundleFileRef => f !== null);
}

type TryResolved = { resolved: ResolvedParts; bundle: BundleShape; text: string };

async function tryResolve(
  scenario: Scenario,
  caseDir: string,
  baseDir: string,
  path: string,
): Promise<TryResolved | undefined> {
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
}

async function resolveCompleteWorkingBundle(args: {
  scenario: Scenario;
  runsDir?: string;
}): Promise<{ identity: string; resolved: ResolvedParts; text: string; caseDir: string } | undefined> {
  const runsDir = runsDirOf(args);
  const caseDir = join(runsDir, args.scenario.scenarioId);
  const bundlePath = join(caseDir, `bundle-v${args.scenario.version}.json`);
  const current = await tryResolve(args.scenario, caseDir, caseDir, bundlePath);
  if (current === undefined) return undefined;
  const expectedIdentity = authoredScenarioContentIdentity(args.scenario);
  if (current.bundle.identity !== expectedIdentity || !current.resolved.allOk) return undefined;
  return { identity: current.resolved.bundleIdentity, resolved: current.resolved, text: current.text, caseDir };
}

/** Read-only: the identity of the complete working build, if one verifies. */
export async function completeBundleIdentityForScenario(args: {
  scenario: Scenario;
  runsDir?: string;
}): Promise<string | undefined> {
  return (await resolveCompleteWorkingBundle(args))?.identity;
}

/**
 * Approval time: verify the working bundle for this exact case version end
 * to end and, only when it is complete, snapshot it under its identity.
 * Returns the identity the approval must record, or undefined when there
 * is no complete build (approval of the case text still stands).
 */
export async function snapshotCompleteBundleForScenario(args: {
  scenario: Scenario;
  runsDir?: string;
}): Promise<string | undefined> {
  const complete = await resolveCompleteWorkingBundle(args);
  if (complete === undefined) return undefined;
  await snapshotBundle({
    bundleText: complete.text,
    pinnedDir: join(complete.caseDir, "approved-bundle", complete.identity),
    version: args.scenario.version,
    files: snapshotFilesOf(complete.resolved),
  });
  return complete.identity;
}

/** Play-time resolution. Never writes a snapshot. */
export async function resolveBundleForScenario(args: {
  scenario: Scenario;
  pin: string | undefined;
  runsDir?: string;
}): Promise<Resolution> {
  const { scenario, pin } = args;
  const runsDir = runsDirOf(args);
  const caseDir = join(runsDir, scenario.scenarioId);
  const bundlePath = join(caseDir, `bundle-v${scenario.version}.json`);
  const expectedIdentity = authoredScenarioContentIdentity(scenario);

  if (pin !== undefined) {
    const pinnedDir = join(caseDir, "approved-bundle", pin);
    const pinned = await tryResolve(scenario, caseDir, pinnedDir, join(pinnedDir, `bundle-v${scenario.version}.json`));
    if (pinned !== undefined && pinned.resolved.bundleIdentity === pin && pinned.resolved.allOk) {
      return { kind: "built", bundleIdentity: pin, bundle: pinned.bundle, baseDir: pinnedDir, caseDir, actors: pinned.resolved.actors, room: pinned.resolved.room, equipment: pinned.resolved.equipment };
    }
    const current = await tryResolve(scenario, caseDir, caseDir, bundlePath);
    if (current !== undefined && current.resolved.bundleIdentity === pin && current.resolved.allOk && current.bundle.identity === expectedIdentity) {
      return { kind: "built", bundleIdentity: pin, bundle: current.bundle, baseDir: caseDir, caseDir, actors: current.resolved.actors, room: current.resolved.room, equipment: current.resolved.equipment };
    }
    // Same recorded identity but the files themselves no longer verify: damaged, not stale.
    const sameIdentityDamaged =
      (pinned !== undefined && pinned.resolved.bundleIdentity === pin && !pinned.resolved.allOk) ||
      (current !== undefined && current.resolved.bundleIdentity === pin && !current.resolved.allOk);
    if (sameIdentityDamaged) {
      const bad = pinned !== undefined && pinned.resolved.bundleIdentity === pin ? pinned : current;
      return { kind: "refused", reason: "damaged_bundle", message: PRECISE_REFUSAL_MESSAGES.damaged, bundleIdentity: pin, actors: bad?.resolved.actors ?? [], roomOk: false };
    }
    if (pinned === undefined && current === undefined) {
      return { kind: "refused", reason: "missing_bundle", message: PRECISE_REFUSAL_MESSAGES.missing, actors: [], roomOk: false };
    }
    const mismatch = pinned ?? current;
    return {
      kind: "refused",
      reason: "stale_approval",
      message: PRECISE_REFUSAL_MESSAGES.staleApproval,
      ...(mismatch !== undefined ? { bundleIdentity: mismatch.resolved.bundleIdentity } : {}),
      actors: mismatch?.resolved.actors ?? [],
      roomOk: false,
    };
  }

  // No pin: an authored case never plays an unapproved build. There are no
  // legacy built cases to keep alive.
  let loaded: Awaited<ReturnType<typeof loadBundleFile>>;
  try {
    loaded = await loadBundleFile(bundlePath);
  } catch {
    return { kind: "refused", reason: "damaged_bundle", message: PRECISE_REFUSAL_MESSAGES.damaged, actors: [], roomOk: false };
  }
  if (loaded === undefined) {
    return { kind: "refused", reason: "missing_bundle", message: PRECISE_REFUSAL_MESSAGES.missing, actors: [], roomOk: false };
  }
  const { bundle } = loaded;
  if (bundle.caseId !== scenario.scenarioId || bundle.version !== scenario.version || bundle.identity !== expectedIdentity) {
    return { kind: "refused", reason: "stale_bundle", message: PRECISE_REFUSAL_MESSAGES.stale, actors: [], roomOk: false };
  }
  const resolved = await resolveFromBase(bundle, scenario, caseDir, caseDir);
  if (!resolved.allOk) {
    return { kind: "refused", reason: "damaged_bundle", message: PRECISE_REFUSAL_MESSAGES.damaged, bundleIdentity: resolved.bundleIdentity, actors: resolved.actors, roomOk: resolved.room.glb !== null };
  }
  return {
    kind: "refused",
    reason: "stale_approval",
    message: PRECISE_REFUSAL_MESSAGES.staleApproval,
    bundleIdentity: resolved.bundleIdentity,
    actors: resolved.actors,
    roomOk: true,
  };
}

/**
 * The LOD catalog a learner may see: only the fields the loader consumes,
 * rebuilt field by field so nothing recorded beside them (notes, picks,
 * draft text) can ride along.
 */
export function projectLodManifestForLearner(manifest: Record<string, unknown>): Record<string, unknown> {
  const source = isRecord(manifest["source"]) ? manifest["source"] : {};
  const tiersIn = isRecord(manifest["tiers"]) ? manifest["tiers"] : {};
  const tiers: Record<string, unknown> = {};
  for (const tier of LOD_TIERS) {
    const record = isRecord(tiersIn[tier]) ? tiersIn[tier] : {};
    tiers[tier] = {
      url: record["url"],
      bytes: record["bytes"],
      sha256: record["sha256"],
      triangles: record["triangles"],
      mode: record["mode"],
    };
  }
  return {
    schemaVersion: manifest["schemaVersion"],
    source: { file: "person.glb", bytes: source["bytes"], sha256: source["sha256"] },
    anatomyProfile: manifest["anatomyProfile"] ?? null,
    tiers,
    regions: manifest["regions"] ?? {},
    unavailableRegions: manifest["unavailableRegions"] ?? [],
    roomSatisfiedRegions: manifest["roomSatisfiedRegions"] ?? [],
    initialTier: manifest["initialTier"] ?? "room",
    inspectionFallbackTier: manifest["inspectionFallbackTier"] ?? "full",
  };
}
