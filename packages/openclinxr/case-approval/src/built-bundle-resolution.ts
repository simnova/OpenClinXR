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

import { resolveEnvironmentShellDescriptor } from "@openclinxr/asset-registry";
import { authoredContentIdentity, authoredContentIdentityEvidenceRef } from "@openclinxr/domain";
import {
  measureRoomGlbFrame,
  roomLayoutCoordinates,
  type RoomGlbFrame,
  type RoomLayoutPlan,
} from "@openclinxr/room-building/room-layout";

const {
  CHAIR_GLB_FILE,
  headingForDirection,
  ITEM_FRONT_LOCAL_AXIS,
  planFrontDirectionRuntime,
  planHeadDirectionRuntime,
  planToRuntime,
  SUPPORT_DECK_TOP_M,
  SUPPORT_GLB_FILE,
  SUPPORT_HEAD_LOCAL_AXIS,
  supineHeadingForHeadDirection,
  yawForLocalAxis,
} = roomLayoutCoordinates;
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

/**
 * LAY2: the served room layout — every planned item in runtime coordinates,
 * computed from the hash-checked plan file through the one mapping in
 * room-building's room_layout/coordinates.ts. Old bundles without a plan
 * carry no layout and play exactly as before.
 */
export type ServedLayout = {
  room: { widthM: number; depthM: number; ceilingHeightM: number };
  supports: Array<{
    actorId?: string | undefined;
    supportKind?: string | undefined;
    glbFileName: string;
    fixtureSlotId: string;
    position: { x: number; z: number };
    headingRadians: number;
    footprintMeters: { w: number; d: number };
    deckTopYMeters?: number | undefined;
    seatHeightMeters?: number | undefined;
  }>;
  actors: Array<{
    actorId: string;
    posture: "standing" | "seated" | "supine";
    position: { x: number; z: number };
    headingRadians: number;
    supportInstanceId?: string | undefined;
  }>;
  equipment: Array<{
    equipmentId: string;
    planEquipmentId: string;
    position: { x: number; z: number };
    headingRadians: number;
    label: string;
  }>;
  wallFixtures: Array<{
    name: string;
    wall: "north" | "south" | "west" | "east";
    centre: { x: number; y: number; z: number };
    lengthM: number;
  }>;
  learnerStart?: { position: { x: number; y: number; z: number }; lookAt: { x: number; y: number; z: number } } | undefined;
};

const SKIN_HIGH_PARTS = ["manifest", "albedo", "normal", "roughness"] as const;
export type BundleFileRef = { abs: string; rel: string; sha?: string | undefined };
export type SkinHighRefs = Record<(typeof SKIN_HIGH_PARTS)[number], BundleFileRef>;
export type ResolvedActor = {
  actorId: string;
  role: string;
  glb: BundleFileRef | null;
  lodManifest: BundleFileRef | null;
  tiers: Partial<Record<LodTier, BundleFileRef>>;
  hairGroom: BundleFileRef | null;
  hairIndex: BundleFileRef | null;
  hairManifest: BundleFileRef | null;
  /** PHY9: settled resting-pose JSON, where the bundle declares one. */
  restingPose: BundleFileRef | null;
  /** 4K skin pack files, where the bundle declares one. */
  skinHigh: SkinHighRefs | null;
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
      room: { glb: BundleFileRef | null; rig: BundleFileRef | null; report: BundleFileRef | null; layoutPlan: BundleFileRef | null };
      equipment: ResolvedEquipment[];
      layout?: ServedLayout | undefined;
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
    restingPose?: string;
    skinHigh?: Partial<Record<(typeof SKIN_HIGH_PARTS)[number], string>>;
    hashes?: Record<string, string>;
  }>;
  room?: { glb?: string; rig?: string; report?: string; layoutPlan?: string; hashes?: Record<string, string> };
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
): Promise<{ actors: ResolvedActor[]; tierShas: string[]; lodManifestDamaged: boolean }> {
  const actors: ResolvedActor[] = [];
  const tierShas: string[] = [];
  let lodManifestDamaged = false;
  const scenarioActors = new Map(scenario.actors.map((a) => [a.actorId, a.role]));
  for (const entry of bundle.actors) {
    const role = scenarioActors.get(entry.actorId) ?? "other";
    const hashes = entry.hashes ?? {};
    const glb = refFor(entry.glb, caseDir, baseDir, hashes[entry.glb]);
    const lodManifest = entry.lod ? refFor(entry.lod, caseDir, baseDir, hashes[entry.lod]) : null;
    const hairGroom = entry.hair?.groom ? refFor(entry.hair.groom, caseDir, baseDir, hashes[entry.hair.groom]) : null;
    const hairIndex = entry.hair?.index ? refFor(entry.hair.index, caseDir, baseDir, hashes[entry.hair.index]) : null;
    const hairManifest = entry.hair?.manifest ? refFor(entry.hair.manifest, caseDir, baseDir, hashes[entry.hair.manifest]) : null;
    const restingPose = entry.restingPose ? refFor(entry.restingPose, caseDir, baseDir, hashes[entry.restingPose]) : null;
    const tiers: Partial<Record<LodTier, BundleFileRef>> = {};
    let ok = scenarioActors.has(entry.actorId) && (await verifyRef(glb));
    // PHY9: a declared resting pose counts where the bundle declares it.
    if (entry.restingPose !== undefined) {
      ok = ok && (await verifyRef(restingPose));
    }
    let skinHigh: SkinHighRefs | null = null;
    if (entry.skinHigh !== undefined) {
      const refs: Partial<SkinHighRefs> = {};
      for (const part of SKIN_HIGH_PARTS) {
        const path = entry.skinHigh[part];
        const ref = path === undefined ? null : refFor(path, caseDir, baseDir, hashes[path]);
        if (ref !== null && (await verifyRef(ref))) refs[part] = ref;
        else ok = false;
      }
      if (SKIN_HIGH_PARTS.every((part) => refs[part] !== undefined)) skinHigh = refs as SkinHighRefs;
    }
    // Hair counts where the bundle declares it: groom, index AND manifest.
    if (entry.hair !== undefined && entry.hair !== null) {
      ok = ok && (await verifyRef(hairGroom)) && (await verifyRef(hairIndex)) && (await verifyRef(hairManifest));
    }
    if (entry.lod) {
      if (lodManifest === null) {
        ok = false;
        lodManifestDamaged = true;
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
          // P2: an unreadable LOD manifest is damage to a built file, never
          // a stale approval — flag it so resolution can say so even though
          // no tier shas could be recorded from it.
          lodManifestDamaged = true;
        }
      }
    }
    actors.push({ actorId: entry.actorId, role, glb, lodManifest, tiers, hairGroom, hairIndex, hairManifest, restingPose, skinHigh, ok });
  }
  tierShas.sort((a, b) => Number(a > b) - Number(a < b));
  return { actors, tierShas, lodManifestDamaged };
}

type ResolvedParts = {
  actors: ResolvedActor[];
  room: { glb: BundleFileRef | null; rig: BundleFileRef | null; report: BundleFileRef | null; layoutPlan: BundleFileRef | null };
  equipment: ResolvedEquipment[];
  bundleIdentity: string;
  allOk: boolean;
  lodManifestDamaged: boolean;
  layout?: ServedLayout | undefined;
};

/** LAY2: plan equipment id → runtime equipment id (the GLB catalog's spelling). */
const RUNTIME_EQUIPMENT_ID_BY_PLAN_ID: Readonly<Record<string, string>> = {
  "bedside-monitor": "bedside_monitor_equipment",
  "ecg-cart": "ecg_cart_equipment",
  "iv-pole": "iv_stand_equipment",
};

/**
 * LAY2: turn the hash-checked room-layout plan into served runtime
 * placements through the one mapping (coordinates.ts). The GLB frame is
 * measured from the built room GLB itself (its ceiling mesh centre falls
 * back to the measured +0.08 m extract offset when a painted finish
 * deleted that mesh). Returns undefined for a refused/unreadable plan or a
 * room file that cannot be measured —
 * the caller reads that as a damaged build, never a silent fallback.
 */
async function computeServedLayout(args: {
  scenario: Scenario;
  planRef: BundleFileRef;
  roomGlbRef: BundleFileRef;
}): Promise<ServedLayout | undefined> {
  let plan: RoomLayoutPlan;
  try {
    plan = JSON.parse(await readFile(args.planRef.abs, "utf8")) as RoomLayoutPlan;
  } catch {
    return undefined;
  }
  if (plan.schema !== "openclinxr.room-layout.v1" || plan.status !== "planned") return undefined;
  const environmentId = args.scenario.environment?.environmentId ?? plan.environmentId;
  const descriptor = resolveEnvironmentShellDescriptor(environmentId).descriptor;
  const slotIds = descriptor.fixtureSlots.map((slot) => slot.slotId);
  let frame: RoomGlbFrame;
  try {
    const measured = measureRoomGlbFrame(await readFile(args.roomGlbRef.abs));
    if (measured === undefined) return undefined;
    frame = {
      interiorCentreGlb: measured.interiorCentreGlb ?? { x: 0, z: 0.08 },
      allCentreGlb: measured.allCentreGlb,
    };
  } catch {
    return undefined;
  }
  const room = { widthM: plan.room.widthM, depthM: plan.room.depthM };
  const toRuntime = (point: { x: number; z: number }): { x: number; z: number } =>
    planToRuntime(point, room, frame, descriptor.roomDepthMeters);
  const roleByActorId = new Map(args.scenario.actors.map((actor) => [actor.actorId, actor.role]));
  const supports: ServedLayout["supports"] = [];
  // Each support needs its own slot: two people on one slot would both be bound to the same chair.
  const ownSlotId = (base: string): string => {
    const used = supports.filter((s) => s.fixtureSlotId === base || s.fixtureSlotId.startsWith(`${base}_`)).length;
    return used === 0 ? base : `${base}_${used + 1}`;
  };
  const actors: ServedLayout["actors"] = [];
  const equipment: ServedLayout["equipment"] = [];
  const directionByActorId = new Map<string, { headDir?: { x: number; z: number }; frontDir?: { x: number; z: number } }>();
  let learnerItem: RoomLayoutPlan["items"][number] | undefined;
  for (const item of plan.items) {
    const position = toRuntime(item.centre);
    if (item.kind === "support" && item.supportKind !== undefined && item.supportKind in SUPPORT_HEAD_LOCAL_AXIS) {
      const kind = item.supportKind as keyof typeof SUPPORT_HEAD_LOCAL_AXIS;
      const headDir = planHeadDirectionRuntime(item.rotationDeg, item.localW, item.localD);
      const fixtureSlotId = ownSlotId(slotIds.includes("stretcher") ? "stretcher" : slotIds.includes("exam_surface") ? "exam_surface" : "stretcher");
      supports.push({
        ...(item.actorId !== undefined ? { actorId: item.actorId } : {}),
        supportKind: kind,
        glbFileName: SUPPORT_GLB_FILE[kind],
        fixtureSlotId,
        position,
        headingRadians: yawForLocalAxis(SUPPORT_HEAD_LOCAL_AXIS[kind], headDir),
        footprintMeters: { w: item.footprint.w, d: item.footprint.d },
        deckTopYMeters: SUPPORT_DECK_TOP_M[kind],
      });
      if (item.actorId !== undefined) {
        actors.push({
          actorId: item.actorId,
          posture: "supine",
          position,
          headingRadians: supineHeadingForHeadDirection(headDir),
          supportInstanceId: `${environmentId}:${fixtureSlotId}`,
        });
        directionByActorId.set(item.actorId, { headDir });
      }
    } else if (item.kind === "chair") {
      const frontDir = planFrontDirectionRuntime(item.rotationDeg);
      const role = item.actorId !== undefined ? roleByActorId.get(item.actorId) : undefined;
      const fixtureSlotId = ownSlotId(role === "patient" ? "patient_chair" : "family_chair");
      supports.push({
        ...(item.actorId !== undefined ? { actorId: item.actorId } : {}),
        supportKind: "chair",
        glbFileName: CHAIR_GLB_FILE,
        fixtureSlotId,
        position,
        headingRadians: yawForLocalAxis("+z", frontDir),
        footprintMeters: { w: item.footprint.w, d: item.footprint.d },
        seatHeightMeters: 0.45,
      });
      if (item.actorId !== undefined) {
        actors.push({
          actorId: item.actorId,
          posture: "seated",
          position,
          headingRadians: headingForDirection(frontDir),
          supportInstanceId: `${environmentId}:${fixtureSlotId}`,
        });
        directionByActorId.set(item.actorId, { frontDir });
      }
    } else if (item.kind === "person" && item.actorId !== undefined) {
      const frontDir = planFrontDirectionRuntime(item.rotationDeg);
      actors.push({
        actorId: item.actorId,
        posture: "standing",
        position,
        headingRadians: headingForDirection(frontDir),
      });
      directionByActorId.set(item.actorId, { frontDir });
    } else if (item.kind === "equipment" && item.equipmentId !== undefined) {
      const runtimeId = RUNTIME_EQUIPMENT_ID_BY_PLAN_ID[item.equipmentId];
      if (runtimeId !== undefined) {
        const frontDir = planFrontDirectionRuntime(item.rotationDeg);
        equipment.push({
          equipmentId: runtimeId,
          planEquipmentId: item.equipmentId,
          position,
          headingRadians: yawForLocalAxis(ITEM_FRONT_LOCAL_AXIS[item.equipmentId] ?? "+z", frontDir),
          label: item.name,
        });
      }
    } else if (item.kind === "learner") {
      learnerItem = item;
    }
  }
  const wallFixtures: ServedLayout["wallFixtures"] = plan.room.wallFixtures.map((fixture) => {
    const along = fixture.fromM + fixture.lengthM / 2;
    const centrePlan = fixture.wall === "west"
      ? { x: 0.125, z: along }
      : fixture.wall === "east"
        ? { x: room.widthM - 0.125, z: along }
        : fixture.wall === "north"
          ? { x: along, z: 0.125 }
          : { x: along, z: room.depthM - 0.125 };
    const centre = toRuntime(centrePlan);
    return {
      name: fixture.name,
      wall: fixture.wall,
      centre: { ...centre, y: /clock/u.test(fixture.name) ? plan.room.ceilingHeightM - 0.4 : 1.45 },
      lengthM: fixture.lengthM,
    };
  });
  // Learner start: at the planned learner position, looking at the patient's face.
  let learnerStart: ServedLayout["learnerStart"];
  const patientActor = args.scenario.actors.find((actor) => actor.role === "patient");
  const patientServed = patientActor !== undefined ? actors.find((a) => a.actorId === patientActor.actorId) : undefined;
  if (learnerItem !== undefined && patientServed !== undefined) {
    const dirs = directionByActorId.get(patientServed.actorId);
    const support = supports.find((s) => s.actorId === patientServed.actorId);
    let face: { x: number; y: number; z: number };
    if (patientServed.posture === "supine" && dirs?.headDir !== undefined) {
      face = {
        x: patientServed.position.x + dirs.headDir.x * 0.55,
        y: (support?.deckTopYMeters ?? 0.72) + 0.3,
        z: patientServed.position.z + dirs.headDir.z * 0.55,
      };
    } else if (patientServed.posture === "seated" && dirs?.frontDir !== undefined) {
      face = {
        x: patientServed.position.x + dirs.frontDir.x * 0.2,
        y: 1.2,
        z: patientServed.position.z + dirs.frontDir.z * 0.2,
      };
    } else if (dirs?.frontDir !== undefined) {
      face = {
        x: patientServed.position.x + dirs.frontDir.x * 0.2,
        y: 1.55,
        z: patientServed.position.z + dirs.frontDir.z * 0.2,
      };
    } else {
      face = { x: patientServed.position.x, y: 1.2, z: patientServed.position.z };
    }
    const learnerPos = toRuntime(learnerItem.centre);
    learnerStart = { position: { x: learnerPos.x, y: 1.6, z: learnerPos.z }, lookAt: face };
  }
  return {
    room: { widthM: room.widthM, depthM: room.depthM, ceilingHeightM: plan.room.ceilingHeightM },
    supports,
    actors,
    equipment,
    wallFixtures,
    ...(learnerStart !== undefined ? { learnerStart } : {}),
  };
}

async function resolveFromBase(
  bundle: BundleShape,
  scenario: Scenario,
  caseDir: string,
  baseDir: string,
): Promise<ResolvedParts> {
  const { actors, tierShas, lodManifestDamaged } = await resolveActors(bundle, scenario, caseDir, baseDir);
  const roomHashes = bundle.room?.hashes ?? {};
  const roomGlb = bundle.room?.glb ? refFor(bundle.room.glb, caseDir, baseDir, roomHashes[bundle.room.glb]) : null;
  const roomRig = bundle.room?.rig ? refFor(bundle.room.rig, caseDir, baseDir, roomHashes[bundle.room.rig]) : null;
  const roomReport = bundle.room?.report ? refFor(bundle.room.report, caseDir, baseDir, roomHashes[bundle.room.report]) : null;
  // LAY2: the layout plan counts like the other room files where the bundle
  // declares it — hash-checked, and served as runtime placements only when
  // it verifies and converts. Old bundles without a plan: layout absent,
  // roomOk exactly as before.
  const layoutPlanRef = bundle.room?.layoutPlan
    ? refFor(bundle.room.layoutPlan, caseDir, baseDir, roomHashes[bundle.room.layoutPlan])
    : null;
  let layout: ServedLayout | undefined;
  let layoutOk = bundle.room?.layoutPlan === undefined;
  if (bundle.room?.layoutPlan !== undefined && layoutPlanRef !== null && roomGlb !== null && (await verifyRef(layoutPlanRef))) {
    layout = await computeServedLayout({ scenario, planRef: layoutPlanRef, roomGlbRef: roomGlb });
    layoutOk = layout !== undefined;
  }
  // The room counts whole: GLB, rig and report, where the bundle says so.
  const roomOk =
    roomGlb !== null &&
    roomRig !== null &&
    roomReport !== null &&
    layoutOk &&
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
    room: { glb: roomGlb, rig: roomRig, report: roomReport, layoutPlan: layoutPlanRef },
    equipment,
    bundleIdentity,
    allOk,
    lodManifestDamaged,
    ...(layout !== undefined ? { layout } : {}),
  };
}

export function pinFromDecisions(
  decisions: Array<{ scenarioId: string; version: number; decision: string; reviewedAt: string; evidenceRefs: readonly string[] }>,
  scenario: Scenario,
): string | undefined {
  const identity = authoredScenarioContentIdentity(scenario);
  const matching = decisions
    .filter((d) => d.scenarioId === scenario.scenarioId && d.version === scenario.version && d.decision === "approved")
    .filter((d) => d.evidenceRefs.some((ref) => ref === authoredContentIdentityEvidenceRef(identity)))
    .sort((a, b) => Date.parse(a.reviewedAt) - Date.parse(b.reviewedAt));
  // P2: the newest approval decides. An approval that recorded no build
  // means no pin — never fall back to an older approval's snapshot.
  const newest = matching[matching.length - 1];
  if (newest === undefined) return undefined;
  const pinRef = newest.evidenceRefs.find((r) => r.startsWith(BUILT_BUNDLE_IDENTITY_EVIDENCE_PREFIX));
  return pinRef === undefined ? undefined : pinRef.slice(BUILT_BUNDLE_IDENTITY_EVIDENCE_PREFIX.length);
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
    ...resolved.actors.flatMap((a) => [a.glb, a.lodManifest, a.hairGroom, a.hairIndex, a.hairManifest, a.restingPose, ...Object.values(a.skinHigh ?? {}), ...Object.values(a.tiers)]),
    resolved.room.glb,
    resolved.room.rig,
    resolved.room.report,
    resolved.room.layoutPlan,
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
      return { kind: "built", bundleIdentity: pin, bundle: pinned.bundle, baseDir: pinnedDir, caseDir, actors: pinned.resolved.actors, room: pinned.resolved.room, equipment: pinned.resolved.equipment, ...(pinned.resolved.layout !== undefined ? { layout: pinned.resolved.layout } : {}) };
    }
    // P2: a present-but-damaged approved snapshot is damaged — it is never
    // masked by falling back to the working copy, which may have been
    // rebuilt since. Same recorded identity but unverifying files, or an
    // unreadable LOD manifest in the snapshot, reads damaged, not stale.
    if (pinned !== undefined && ((pinned.resolved.bundleIdentity === pin && !pinned.resolved.allOk) || pinned.resolved.lodManifestDamaged)) {
      return { kind: "refused", reason: "damaged_bundle", message: PRECISE_REFUSAL_MESSAGES.damaged, bundleIdentity: pin, actors: pinned.resolved.actors, roomOk: false };
    }
    const current = await tryResolve(scenario, caseDir, caseDir, bundlePath);
    if (current !== undefined && current.resolved.bundleIdentity === pin && current.resolved.allOk && current.bundle.identity === expectedIdentity) {
      return { kind: "built", bundleIdentity: pin, bundle: current.bundle, baseDir: caseDir, caseDir, actors: current.resolved.actors, room: current.resolved.room, equipment: current.resolved.equipment, ...(current.resolved.layout !== undefined ? { layout: current.resolved.layout } : {}) };
    }
    if (current !== undefined && ((current.resolved.bundleIdentity === pin && !current.resolved.allOk) || current.resolved.lodManifestDamaged)) {
      return { kind: "refused", reason: "damaged_bundle", message: PRECISE_REFUSAL_MESSAGES.damaged, bundleIdentity: pin, actors: current.resolved.actors, roomOk: false };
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
 * The LOD catalog a learner may see (P3): every field the browser loader
 * accepts, rebuilt field by field so unknown keys at every depth are
 * dropped, valid values pass through unchanged, and a required field
 * that is invalid throws — the catalog route answers that as a damaged
 * build, never a silently rewritten value. The loader contract is
 * `parseHumanoidLodCatalog` in @openclinxr/station-humanoid-lod's
 * catalog.ts (used by the xr-asset-loading runtime for built catalogs);
 * the field-by-field list lives in
 * the-projected-lod-catalog-keeps-valid-values.test.ts. Free-text fields
 * the loader only type-checks (source.file, tier mode, anatomyProfile,
 * unavailable reason) pass only through the grammars the builders emit:
 * a `<stem>.glb` basename, the room builder's mode enum
 * (room/build.mjs), profile-name tokens, and kebab-case reason tokens.
 * One shipped-only addition passes through under the same rule:
 * `questTiers`, the licences-gate record of the native-Quest
 * `tiers/<tier>.quest.glb` siblings (tools/spine/checks/licences.ts).
 * The loader ignores it and the runtime rewrites shipped tier URLs
 * itself, so it is provenance only — but dropping it would make the
 * projection differ from the shipped manifest it mirrors. When
 * present it must be exactly the room and approach records, each
 * `{url: tiers/<tier>.quest.glb, bytes > 0, sha256 hex64}` with no
 * other keys; anything else is damaged. When absent it stays absent,
 * so older and built-bundle manifests project exactly as before.
 */
const LOD_REGION_ID = /^[a-z][a-z0-9-]{0,63}$/u;
const LOD_SHA256 = /^[a-f0-9]{64}$/u;
const LOD_SOURCE_FILE = /^[a-z0-9][a-z0-9_.-]*\.glb$/u;
const LOD_ANATOMY_PROFILE = /^[a-z][a-z0-9-]{0,63}(?:\.profile)?$/u;
const LOD_REASON_TOKEN = /^[a-z][a-z0-9-]{0,63}$/u;
const LOD_TIER_MODES = new Set(["geometry-and-textures", "geometry-only", "pruned", "source", "texture-only"]);
const QUEST_LOD_TIERS = ["room", "approach"] as const;
const QUEST_LOD_TIER_KEYS = new Set(["url", "bytes", "sha256"]);

function lodDamaged(field: string): Error {
  return new Error(`damaged LOD catalog: invalid ${field}`);
}

function lodRequiredBytes(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw lodDamaged(field);
  return value;
}

function lodRequiredSha256(value: unknown, field: string): string {
  if (typeof value !== "string" || !LOD_SHA256.test(value)) throw lodDamaged(field);
  return value;
}

export function projectLodManifestForLearner(manifest: Record<string, unknown>): Record<string, unknown> {
  if (manifest["schemaVersion"] !== 1) throw lodDamaged("schemaVersion");
  if (manifest["initialTier"] !== "room") throw lodDamaged("initialTier");
  if (manifest["inspectionFallbackTier"] !== "full") throw lodDamaged("inspectionFallbackTier");
  const anatomyProfile = manifest["anatomyProfile"];
  if (anatomyProfile !== null && (typeof anatomyProfile !== "string" || !LOD_ANATOMY_PROFILE.test(anatomyProfile))) {
    throw lodDamaged("anatomyProfile");
  }

  const source = manifest["source"];
  if (!isRecord(source)) throw lodDamaged("source");
  if (typeof source["file"] !== "string" || !LOD_SOURCE_FILE.test(source["file"])) throw lodDamaged("source.file");
  const sourceBytes = lodRequiredBytes(source["bytes"], "source.bytes");
  const sourceSha256 = lodRequiredSha256(source["sha256"], "source.sha256");

  const tiersIn = manifest["tiers"];
  if (!isRecord(tiersIn)) throw lodDamaged("tiers");
  const tiers: Record<string, unknown> = {};
  for (const tier of LOD_TIERS) {
    const record = tiersIn[tier];
    if (!isRecord(record)) throw lodDamaged(`tiers.${tier}`);
    if (record["url"] !== `tiers/${tier}.glb`) throw lodDamaged(`tiers.${tier}.url`);
    const triangles = record["triangles"];
    if (typeof triangles !== "number" || !Number.isSafeInteger(triangles) || triangles < 0) throw lodDamaged(`tiers.${tier}.triangles`);
    if (typeof record["mode"] !== "string" || !LOD_TIER_MODES.has(record["mode"])) throw lodDamaged(`tiers.${tier}.mode`);
    tiers[tier] = {
      url: record["url"],
      triangles,
      mode: record["mode"],
      bytes: lodRequiredBytes(record["bytes"], `tiers.${tier}.bytes`),
      sha256: lodRequiredSha256(record["sha256"], `tiers.${tier}.sha256`),
    };
  }
  const full = tiers["full"] as { bytes: number; sha256: string };
  if (full.bytes !== sourceBytes || full.sha256 !== sourceSha256) throw lodDamaged("tiers.full source mismatch");

  const regionsIn = manifest["regions"];
  if (!isRecord(regionsIn)) throw lodDamaged("regions");
  const regions: Record<string, unknown> = {};
  const regionNames = new Set<string>();
  for (const [id, entry] of Object.entries(regionsIn)) {
    if (!LOD_REGION_ID.test(id)) throw lodDamaged(`regions.${id}`);
    if (!isRecord(entry)) throw lodDamaged(`regions.${id}`);
    if (entry["url"] !== `regions/${id}.bin`) throw lodDamaged(`regions.${id}.url`);
    if (entry["baseTier"] !== "room") throw lodDamaged(`regions.${id}.baseTier`);
    regions[id] = {
      url: entry["url"],
      bytes: lodRequiredBytes(entry["bytes"], `regions.${id}.bytes`),
      sha256: lodRequiredSha256(entry["sha256"], `regions.${id}.sha256`),
      baseTier: entry["baseTier"],
    };
    regionNames.add(id);
  }

  const roomSatisfiedIn = manifest["roomSatisfiedRegions"];
  if (!Array.isArray(roomSatisfiedIn)) throw lodDamaged("roomSatisfiedRegions");
  const roomSatisfiedRegions: string[] = [];
  for (const entry of roomSatisfiedIn) {
    if (typeof entry !== "string" || !LOD_REGION_ID.test(entry) || regionNames.has(entry)) {
      throw lodDamaged(`roomSatisfiedRegions entry ${String(entry)}`);
    }
    regionNames.add(entry);
    roomSatisfiedRegions.push(entry);
  }

  const unavailableIn = manifest["unavailableRegions"];
  if (!Array.isArray(unavailableIn)) throw lodDamaged("unavailableRegions");
  const unavailableRegions: Array<Record<string, unknown>> = [];
  for (const entry of unavailableIn) {
    if (!isRecord(entry)) throw lodDamaged("unavailableRegions entry");
    const { name, fallbackTier, reason } = entry;
    if (typeof name !== "string" || !LOD_REGION_ID.test(name) || regionNames.has(name)) {
      throw lodDamaged(`unavailableRegions entry ${String(name)}`);
    }
    if (fallbackTier !== "full") throw lodDamaged(`unavailableRegions.${name}.fallbackTier`);
    if (typeof reason !== "string" || !LOD_REASON_TOKEN.test(reason)) throw lodDamaged(`unavailableRegions.${name}.reason`);
    regionNames.add(name);
    unavailableRegions.push({ name, fallbackTier, reason });
  }

  // questTiers: optional provenance record for the native-Quest siblings.
  // Present means exactly room+approach, each rebuilt field by field from
  // validated values only; unknown tier or entry keys refuse rather than
  // ride along. Absent stays absent.
  let questTiers: Record<string, unknown> | undefined;
  const questTiersIn = manifest["questTiers"];
  if (questTiersIn !== undefined) {
    if (!isRecord(questTiersIn)) throw lodDamaged("questTiers");
    for (const key of Object.keys(questTiersIn)) {
      if (!(QUEST_LOD_TIERS as readonly string[]).includes(key)) throw lodDamaged("questTiers");
    }
    questTiers = {};
    for (const tier of QUEST_LOD_TIERS) {
      const record = questTiersIn[tier];
      if (!isRecord(record)) throw lodDamaged(`questTiers.${tier}`);
      for (const key of Object.keys(record)) {
        if (!QUEST_LOD_TIER_KEYS.has(key)) throw lodDamaged(`questTiers.${tier}`);
      }
      if (record["url"] !== `tiers/${tier}.quest.glb`) throw lodDamaged(`questTiers.${tier}.url`);
      questTiers[tier] = {
        url: record["url"],
        bytes: lodRequiredBytes(record["bytes"], `questTiers.${tier}.bytes`),
        sha256: lodRequiredSha256(record["sha256"], `questTiers.${tier}.sha256`),
      };
    }
  }

  return {
    schemaVersion: 1,
    source: { file: source["file"], bytes: sourceBytes, sha256: sourceSha256 },
    anatomyProfile,
    tiers,
    regions,
    unavailableRegions,
    roomSatisfiedRegions,
    initialTier: "room",
    inspectionFallbackTier: "full",
    ...(questTiers !== undefined ? { questTiers } : {}),
  };
}
