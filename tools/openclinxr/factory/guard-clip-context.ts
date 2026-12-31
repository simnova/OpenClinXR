/**
 * guard-clip-context.ts — patient context for the guard-clip recipe (split from
 * add-missing-guard-clips.ts; one job: build the torso/arm context from a patient GLB, the
 * requested-region inventory, the derived skeleton profile, and each region's surface point).
 */

import { responseClipForBodyRegion, scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { AVERAGE_GUARDING_TRIGGERS } from "../../../packages/openclinxr/arena/physics-touch-contract/src/factory/habitus-tables.js";
import { deriveSkeletonProfile, deriveSkeletonProfileFromRigAsset } from "../../../packages/openclinxr/motion-compiler/src/compiler.js";
import type { DerivedSkeletonProfile } from "../../../packages/openclinxr/motion-compiler-lib/evidence/src/derive-skeleton-profile.js";
import { COMPLIANCE_TO_MOTION_REGION } from "../../../packages/openclinxr/motion-compiler-lib/program/src/motion-body-region.js";
import type { FkJoint as ProfileJoint } from "../../../packages/openclinxr/motion-compiler-lib/region-anchors/src/region-anchors.js";
import { dist3, fkPositions, type Quat, type TrackIn, type Vec3 } from "./guard-clip-geometry.js";
import { type GlbJson, nodeWorldMatrices, raycastSurface, type SkinnedMesh, sanitise, skinMeshes } from "./guard-clip-glb.js";

// App pressed-region centres (x, y in bind metres; front = +Z surface, neck_posterior = -Z),
// restated from the clinical-touch runtime's region layout in
// apps/ui-xr/src/clinical-touch-runtime.ts — the xy the learner actually presses.
export const REGION_CENTRES: Readonly<Record<string, { x: number; y: number; back: boolean }>> = {
  abdomen_ruq: { x: -0.11, y: 1.06, back: false },
  abdomen_rlq: { x: -0.1, y: 0.92, back: false },
  abdomen_luq: { x: 0.11, y: 1.06, back: false },
  abdomen_llq: { x: 0.1, y: 0.92, back: false },
  abdomen_epigastric: { x: 0, y: 1.14, back: false },
  abdomen_suprapubic: { x: 0, y: 0.86, back: false },
  chest_R: { x: -0.12, y: 1.28, back: false },
  chest_L: { x: 0.12, y: 1.28, back: false },
  neck_anterior: { x: 0, y: 1.5, back: false },
  neck_posterior: { x: 0, y: 1.5, back: true },
};

export const CONTACT_WINDOW = { startFraction: 0.4, endFraction: 0.72, positionToleranceMeters: 0.03, penetrationToleranceMeters: 0.01 } as const;
export const REST_CLOSE_SECONDS = 0.3;
export const CLEARANCE_START_M = 0.01;
/** Rest gates (GUARD2): palm centre and index/middle/ring fingertips at the hold. */
export const PALM_REST_TOLERANCE_M = 0.03;
export const PALM_DEPTH_TOLERANCE_M = 0.01;
export const PALM_ANGLE_TOLERANCE_DEG = 35;
export const CLEARANCE_MAX_M = 0.15;
export const PENETRATION_TOLERANCE_M = CONTACT_WINDOW.penetrationToleranceMeters;
export const FLOAT_TOLERANCE_M = 0.03;
export const TIP_GOAL_TOLERANCE_M = 0.03;
export const WRIST_TARGET_TOLERANCE_M = 0.02;
export const MAX_JOINT_STEP_DEG = 6;
export const SAMPLE_FPS = 60;
export const ARM_LANDMARKS = ["upper_armR", "forearmR", "handR", "upper_armL", "forearmL", "handL", "chest", "spine", "pelvis", "neck", "head"] as const;

export type PatientContext = {
  json: GlbJson;
  bin: Uint8Array;
  nodeIndexBySanitised: Map<string, number>;
  nodeNameByIndex: string[];
  bodyMeshIndex: number;
  /** Torso vertices in the pose the clips are played in (bind when no lying pose given). */
  torsoVerts: Vec3[];
  /** Same torso vertices at bind, index-aligned with torsoVerts. */
  torsoVertsBind: Vec3[];
  torsoTris: Uint32Array;
  torsoVertexOffset: number;
  bodyVertsBind: Vec3[];
  bodyJoints: Uint16Array;
  bodyWeights: Float32Array;
  skinJointNodes: number[];
  /** Lying-pose bone locals every posed measurement starts from (empty = bind). */
  baseOverrides: ReadonlyMap<string, Quat>;
  /** Bind wrist-to-middle-fingertip direction per side (surface tangent shifts). */
  bindFingerDir: Record<"R" | "L", Vec3>;
};

export function buildContext(json: GlbJson, bin: Uint8Array, baseOverrides: ReadonlyMap<string, Quat> = new Map()): PatientContext {
  const nodes = json.nodes;
  const names = nodes.map((n) => String(n.name ?? ""));
  const skin = json.skins[0]!;
  const jointNodes = skin.joints;
  const nodeIndexBySanitised = new Map<string, number>();
  nodes.forEach((_n, i) => { if (jointNodes.includes(i)) nodeIndexBySanitised.set(sanitise(names[i]!), i); });

  const { meshes } = skinMeshes(json, bin);
  const bodyEntry = [...meshes.entries()].find(([, m]) => m.name === "mpfb_robert_reference_body");
  const gownEntry = [...meshes.entries()].find(([, m]) => m.name === "openclinxr_real_garment_hospital_gown_mesh");
  if (!bodyEntry || !gownEntry) throw new Error("add-missing-guard-clips: expected the MPFB body mesh and the real garment gown mesh by name — refusing to guess which meshes carry the torso");
  const [bodyMeshIndex, body] = bodyEntry;
  const [, gown] = gownEntry;
  // Played-pose torso: same meshes skinned with the lying spine locals over bind.
  const posedMeshes = baseOverrides.size > 0
    ? skinMeshes(json, bin, new Map([...baseOverrides.entries()].flatMap(([name, q]) => {
      const nodeIdx = nodeIndexBySanitised.get(sanitise(name));
      return nodeIdx === undefined ? [] : [[nodeIdx, [q.x, q.y, q.z, q.w]] as const];
    }))).meshes
    : meshes;
  const posedBody = [...posedMeshes.entries()].find(([, m]) => m.name === body.name)?.[1] ?? body;
  const posedGown = [...posedMeshes.entries()].find(([, m]) => m.name === gown.name)?.[1] ?? gown;

  const eleOfNode = new Map(jointNodes.map((nodeIdx, k) => [nodeIdx, k] as const));
  const subtreeOf = (startNode: number): Set<number> => {
    const els = new Set<number>();
    const stack = [startNode];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const ele = eleOfNode.get(cur);
      if (ele !== undefined) els.add(ele);
      (nodes[cur]!.children ?? []).forEach((c) => stack.push(c));
    }
    return els;
  };
  const nodeByName = (name: string): number => {
    const i = names.indexOf(name);
    if (i < 0) throw new Error(`add-missing-guard-clips: rig carries no node "${name}"`);
    return i;
  };
  const armEls: Record<string, Set<number>> = {
    R: subtreeOf(nodeByName("shoulder01.R")),
    L: subtreeOf(nodeByName("shoulder01.L")),
  };
  const armWeight = (mesh: SkinnedMesh, els: Set<number>): Float32Array => {
    const w = new Float32Array(mesh.bindVerts.length);
    for (let i = 0; i < mesh.bindVerts.length; i += 1) {
      let s = 0;
      for (let c = 0; c < 4; c += 1) if (els.has(mesh.joints[i * 4 + c]!)) s += mesh.weights[i * 4 + c]!;
      w[i] = s;
    }
    return w;
  };
  const torsoMask = (mesh: SkinnedMesh): boolean[] => {
    const wr = armWeight(mesh, armEls["R"]!);
    const wl = armWeight(mesh, armEls["L"]!);
    return mesh.bindVerts.map((_, i) => wr[i]! < 0.3 && wl[i]! < 0.3);
  };
  const bodyMask = torsoMask(body);
  const gownMask = torsoMask(gown);
  const torsoVerts: Vec3[] = [];
  const torsoVertsBind: Vec3[] = [];
  const remapBody = new Map<number, number>();
  body.bindVerts.forEach((v, i) => {
    if (bodyMask[i]) {
      remapBody.set(i, torsoVerts.length);
      torsoVertsBind.push(v);
      torsoVerts.push(posedBody.bindVerts[i] ?? v);
    }
  });
  const remapGown = new Map<number, number>();
  gown.bindVerts.forEach((v, i) => {
    if (gownMask[i]) {
      remapGown.set(i, torsoVerts.length);
      torsoVertsBind.push(v);
      torsoVerts.push(posedGown.bindVerts[i] ?? v);
    }
  });
  const triList: number[] = [];
  const pushTris = (mesh: SkinnedMesh, remap: Map<number, number>): void => {
    for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
      const a = remap.get(mesh.indices[t]!); const b = remap.get(mesh.indices[t + 1]!); const c = remap.get(mesh.indices[t + 2]!);
      if (a === undefined || b === undefined || c === undefined) continue;
      triList.push(a, b, c);
    }
  };
  pushTris(body, remapBody);
  pushTris(gown, remapGown);

  const bindWorlds = nodeWorldMatrices(json);
  const bindPosOf = (name: string): Vec3 => {
    const idx = nodeIndexBySanitised.get(sanitise(name))!;
    const m = bindWorlds[idx]!;
    return { x: m[12]!, y: m[13]!, z: m[14]! };
  };
  const fingerDir = (side: "R" | "L"): Vec3 => {
    const from = bindPosOf(`wrist.${side}`);
    const to = bindPosOf(`finger3-3.${side}`);
    const dx = to.x - from.x; const dy = to.y - from.y; const dz = to.z - from.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    return { x: dx / len, y: dy / len, z: dz / len };
  };

  return {
    json,
    bin,
    nodeIndexBySanitised,
    nodeNameByIndex: names,
    bodyMeshIndex,
    torsoVerts,
    torsoVertsBind,
    torsoTris: Uint32Array.from(triList),
    torsoVertexOffset: 0,
    bodyVertsBind: body.bindVerts,
    bodyJoints: body.joints,
    bodyWeights: body.weights,
    skinJointNodes: jointNodes,
    baseOverrides,
    bindFingerDir: { R: fingerDir("R"), L: fingerDir("L") },
  };
}

export function subtreeJointElements(ctx: PatientContext, startNodeName: string): Set<number> {
  const nodes = ctx.json.nodes;
  const start = ctx.nodeNameByIndex.indexOf(startNodeName);
  if (start < 0) throw new Error(`add-missing-guard-clips: no node "${startNodeName}"`);
  const eleOfNode = new Map(ctx.skinJointNodes.map((nodeIdx, k) => [nodeIdx, k] as const));
  const els = new Set<number>();
  const stack = [start];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const ele = eleOfNode.get(cur);
    if (ele !== undefined) els.add(ele);
    (nodes[cur]!.children ?? []).forEach((c) => stack.push(c));
  }
  return els;
}

export function posedBodyVerts(ctx: PatientContext, emitted: ReadonlyMap<string, { x: number; y: number; z: number; w: number }>): Vec3[] {
  const overrides = new Map<number, readonly number[]>();
  for (const [boneName, q] of ctx.baseOverrides) {
    const nodeIdx = ctx.nodeIndexBySanitised.get(sanitise(boneName));
    if (nodeIdx !== undefined) overrides.set(nodeIdx, [q.x, q.y, q.z, q.w]);
  }
  for (const [boneName, q] of emitted) {
    const nodeIdx = ctx.nodeIndexBySanitised.get(sanitise(boneName));
    if (nodeIdx === undefined) throw new Error(`add-missing-guard-clips: track bone "${boneName}" is not a joint`);
    overrides.set(nodeIdx, [q.x, q.y, q.z, q.w]);
  }
  const { meshes } = skinMeshes(ctx.json, ctx.bin, overrides);
  const body = meshes.get(ctx.bodyMeshIndex);
  if (!body) throw new Error("add-missing-guard-clips: body mesh missing after pose");
  return body.bindVerts;
}

export function weightsOn(ctx: PatientContext, els: Set<number>): Float32Array {
  const w = new Float32Array(ctx.bodyVertsBind.length);
  for (let i = 0; i < w.length; i += 1) {
    let s = 0;
    for (let c = 0; c < 4; c += 1) if (els.has(ctx.bodyJoints[i * 4 + c]!)) s += ctx.bodyWeights[i * 4 + c]!;
    w[i] = s;
  }
  return w;
}

export type BankGuardRow = {
  region: string;
  responseKind?: string;
  forceThreshold?: number;
  emotionEventId?: string;
  emotion?: string;
  responseClip?: string;
  dialogueLine?: string;
  traceTag?: string;
  __scenarioId?: string;
  __actorId?: string;
};

export type BankScenarioLike = {
  scenarioId: string;
  actors: { actorId: string; bodyMechanics?: { touchResponses?: BankGuardRow[] } }[];
};

export function requestedRegions(): { region: string; bankRow: BankGuardRow }[] {
  const bankByRegion = new Map<string, BankGuardRow>();
  for (const scenario of scenarioBank as unknown as BankScenarioLike[]) {
    for (const actor of scenario.actors ?? []) {
      for (const row of actor.bodyMechanics?.touchResponses ?? []) {
        if (row.responseKind === "guarding" && !bankByRegion.has(row.region)) {
          bankByRegion.set(row.region, { ...row, __scenarioId: scenario.scenarioId, __actorId: actor.actorId });
        }
      }
    }
  }
  const habitusByRegion: Map<string, (typeof AVERAGE_GUARDING_TRIGGERS)[number]> = new Map(AVERAGE_GUARDING_TRIGGERS.map((t) => [t.region, t] as const));
  const regions: { region: string; bankRow: BankGuardRow }[] = [];
  for (const pair of COMPLIANCE_TO_MOTION_REGION) {
    const bankRow = bankByRegion.get(pair.compliance);
    if (bankRow) {
      regions.push({ region: pair.compliance, bankRow });
      continue;
    }
    const habitus = habitusByRegion.get(pair.compliance);
    const token = pair.compliance.replace(/^abdomen_/u, "").toLowerCase();
    regions.push({
      region: pair.compliance,
      bankRow: {
        region: pair.compliance,
        responseKind: "guarding",
        forceThreshold: habitus?.forceThreshold ?? 0.5,
        emotionEventId: habitus?.emotionEventId ?? `guard_${token}_v1`,
        emotion: "pain",
        responseClip: responseClipForBodyRegion(pair.compliance),
        dialogueLine: habitus?.dialogueLine ?? "",
        traceTag: habitus?.traceTag ?? `clinical_touch_guard_${token}`,
      },
    });
  }
  return regions;
}

export type RecipeProfile = {
  rigFingerprint: string;
  jointNames: readonly string[];
  joints: readonly ProfileJoint[];
  bindFrame: Readonly<Record<string, Vec3>>;
  regionAnchorSpace: string;
  regionAnchors: Record<string, Vec3>;
};

export function buildProfile(glbPath: string): { profile: RecipeProfile; rig: DerivedSkeletonProfile } {
  const rig = deriveSkeletonProfileFromRigAsset(glbPath, [...ARM_LANDMARKS]);
  const positions = Object.values(rig.bindFrame) as Vec3[];
  const ys = positions.map((p) => p.y);
  const bodyExtent = {
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
    halfWidth: Math.max(...positions.map((p) => Math.abs(p.x))),
    halfDepth: Math.max(...positions.map((p) => Math.abs(p.z))),
  };
  // Bind-pose FK self-check: FK from the profile's own joint table must reproduce the
  // deriver's bindFrame, or no measurement taken from this profile can be trusted.
  const bindFk = fkPositions(rig.joints, new Map(), Object.keys(rig.bindFrame));
  let worst = 0;
  for (const [bone, pos] of bindFk) {
    const expected = (rig.bindFrame as Record<string, Vec3>)[bone]!;
    worst = Math.max(worst, dist3(pos, expected));
  }
  if (worst > 1e-4) {
    // The deriver's bindFrame is node-TRS accumulation; the joint-table FK skips non-joint
    // ancestors. Only proceed when the discrepancy is confined to non-arm bones.
    const armBones = ["upperarm01R", "upperarm02R", "lowerarm01R", "lowerarm02R", "wristR", "upperarm01L", "upperarm02L", "lowerarm01L", "lowerarm02L", "wristL"];
    const armWorst = Math.max(...armBones.map((b) => dist3(bindFk.get(b)!, (rig.bindFrame as Record<string, Vec3>)[b]!)));
    if (armWorst > 1e-4) throw new Error(`add-missing-guard-clips: bind FK self-check failed on the arm chain (${armWorst.toExponential(3)} m) — refusing to trust measurements from this profile`);
  }
  const allMotion = COMPLIANCE_TO_MOTION_REGION.map((p) => p.motion);
  const produced = deriveSkeletonProfile(
    {
      rigFingerprint: rig.rigFingerprint,
      effectorBone: rig.landmarks["handR"]?.boneName ?? "handR",
      joints: rig.joints,
      bindFrame: rig.bindFrame,
      bodyExtent,
    },
    [...allMotion],
  );
  return {
    profile: {
      rigFingerprint: produced.rigFingerprint,
      jointNames: rig.jointNames,
      joints: produced.joints,
      bindFrame: produced.bindFrame,
      regionAnchorSpace: produced.regionAnchorSpace,
      regionAnchors: { ...produced.regionAnchors },
    },
    rig,
  };
}

function raycastBestSurface(
  verts: Vec3[],
  tris: Uint32Array,
  centre: { x: number; y: number },
  back: boolean,
): { point: Vec3; normal: Vec3 } | null {
  const offsets: [number, number][] = [[0, 0], [0.01, 0], [-0.01, 0], [0, 0.01], [0, -0.01], [0.02, 0], [-0.02, 0], [0, 0.02], [0, -0.02], [0.03, 0.01], [-0.03, 0.01], [0.01, 0.03], [-0.01, 0.03]];
  // A centre ray can fall in a mesh seam (the neck front at x=0 does) and hit the far surface;
  // prefer the foremost hit among the offset probes so the surface point is on the pressed side.
  let best: { point: Vec3; normal: Vec3 } | null = null;
  for (const [dx, dy] of offsets) {
    const hit = raycastSurface(verts, tris, centre.x + dx, centre.y + dy, back);
    if (!hit) continue;
    if (best === null || (back ? hit.point.z < best.point.z : hit.point.z > best.point.z)) best = hit;
  }
  return best;
}

function lyingSurfaceParts(ctx: PatientContext, region: string): {
  centre: { x: number; y: number; back: boolean };
  bindHit: { point: Vec3; normal: Vec3 };
  vertexIndex: number;
  posedPoint: Vec3;
  incidentNormal: Vec3;
} {
  const centre = REGION_CENTRES[region]!;
  // Lying pose: the pressed anatomical point is the bind surface vertex posed by the
  // lying spine; solve against the posed surface at that vertex, not at the bind xy.
  const bindHit = raycastBestSurface(ctx.torsoVertsBind, ctx.torsoTris, centre, centre.back);
  if (!bindHit) throw new Error(`add-missing-guard-clips: no bind torso surface hit near region "${region}" centre (${centre.x}, ${centre.y})`);
  let vertexIndex = -1;
  let vertexDist = Infinity;
  ctx.torsoVertsBind.forEach((v, i) => {
    const d = dist3(v, bindHit.point);
    if (d < vertexDist) { vertexDist = d; vertexIndex = i; }
  });
  const posedPoint = ctx.torsoVerts[vertexIndex]!;
  let nx = 0; let ny = 0; let nz = 0;
  for (let t = 0; t + 2 < ctx.torsoTris.length; t += 3) {
    const a = ctx.torsoTris[t]!; const b = ctx.torsoTris[t + 1]!; const c = ctx.torsoTris[t + 2]!;
    if (a !== vertexIndex && b !== vertexIndex && c !== vertexIndex) continue;
    const pa = ctx.torsoVerts[a]!; const pb = ctx.torsoVerts[b]!; const pc = ctx.torsoVerts[c]!;
    const ux = pb.x - pa.x; const uy = pb.y - pa.y; const uz = pb.z - pa.z;
    const vx = pc.x - pa.x; const vy = pc.y - pa.y; const vz = pc.z - pa.z;
    nx += uy * vz - uz * vy; ny += uz * vx - ux * vz; nz += ux * vy - uy * vx;
  }
  const len = Math.hypot(nx, ny, nz);
  let incidentNormal = bindHit.normal;
  if (len >= 1e-9) {
    incidentNormal = { x: nx / len, y: ny / len, z: nz / len };
    if (centre.back ? incidentNormal.z > 0 : incidentNormal.z < 0) incidentNormal = { x: -incidentNormal.x, y: -incidentNormal.y, z: -incidentNormal.z };
  }
  return { centre, bindHit, vertexIndex, posedPoint, incidentNormal };
}

export function surfaceForRegion(ctx: PatientContext, region: string): { point: Vec3; normal: Vec3 } {
  const centre = REGION_CENTRES[region];
  if (!centre) throw new Error(`add-missing-guard-clips: no pressed-region centre restated for "${region}"`);
  if (ctx.baseOverrides.size === 0) {
    const best = raycastBestSurface(ctx.torsoVerts, ctx.torsoTris, centre, centre.back);
    if (best) return best;
    throw new Error(`add-missing-guard-clips: no torso surface hit near region "${region}" centre (${centre.x}, ${centre.y})`);
  }
  const parts = lyingSurfaceParts(ctx, region);
  const posedHit = raycastBestSurface(ctx.torsoVerts, ctx.torsoTris, parts.posedPoint, parts.centre.back);
  if (posedHit) return posedHit;
  return { point: parts.posedPoint, normal: parts.bindHit.normal };
}

/**
 * Surface candidates for one region in the lying pose, in preference order: the posed
 * surface at the pressed vertex xy, the posed vertex with its incident-triangle normal,
 * and the posed surface under the runtime hit-box centre xy. The bent torso's patches
 * meet at angles, so a neighbouring patch can be the one a flat hand can rest on within
 * tolerance; the compiler tries each candidate and keeps the first that passes its gates.
 */
export function surfaceCandidatesForRegion(ctx: PatientContext, region: string): { point: Vec3; normal: Vec3 }[] {
  if (ctx.baseOverrides.size === 0) return [surfaceForRegion(ctx, region)];
  const parts = lyingSurfaceParts(ctx, region);
  const candidates: { point: Vec3; normal: Vec3 }[] = [];
  const push = (candidate: { point: Vec3; normal: Vec3 } | null): void => {
    if (!candidate) return;
    if (candidates.some((c) => dist3(c.point, candidate.point) < 0.005)) return;
    candidates.push(candidate);
  };
  push(raycastBestSurface(ctx.torsoVerts, ctx.torsoTris, parts.posedPoint, parts.centre.back));
  push({ point: parts.posedPoint, normal: parts.incidentNormal });
  push(raycastBestSurface(ctx.torsoVerts, ctx.torsoTris, parts.centre, parts.centre.back));
  // Tangent shifts of the first candidate: on the bent torso the flat palm plane
  // meets the surface at an angle, so pressing a little uphill or downhill of the
  // centre can be the patch the fingertips also reach within tolerance.
  const first = candidates[0];
  if (first) {
    const side: "R" | "L" = parts.centre.x > 0 ? "L" : "R";
    const fdir = ctx.bindFingerDir[side];
    const along = fdir.x * first.normal.x + fdir.y * first.normal.y + fdir.z * first.normal.z;
    let tx = fdir.x - along * first.normal.x;
    let ty = fdir.y - along * first.normal.y;
    let tz = fdir.z - along * first.normal.z;
    const tl = Math.hypot(tx, ty, tz);
    if (tl > 1e-6) {
      tx /= tl; ty /= tl; tz /= tl;
      for (const shift of [0.0075, -0.0075, 0.015, -0.015, 0.0225, -0.0225, 0.03, -0.03]) {
        const hit = raycastSurface(
          ctx.torsoVerts,
          ctx.torsoTris,
          first.point.x + tx * shift,
          first.point.y + ty * shift,
          parts.centre.back,
        );
        push(hit);
      }
      // Lateral shifts (around the surface, perpendicular to the finger tangent) for
      // patches the fingertips reach nearer the pressed vertex.
      let lx = first.normal.y * tz - first.normal.z * ty;
      let ly = first.normal.z * tx - first.normal.x * tz;
      let lz = first.normal.x * ty - first.normal.y * tx;
      const ll = Math.hypot(lx, ly, lz);
      if (ll > 1e-6) {
        lx /= ll; ly /= ll; lz /= ll;
        for (const shift of [0.015, -0.015, 0.03, -0.03]) {
          const hit = raycastSurface(
            ctx.torsoVerts,
            ctx.torsoTris,
            first.point.x + lx * shift,
            first.point.y + ly * shift,
            parts.centre.back,
          );
          push(hit);
        }
      }
    }
  }
  if (candidates.length === 0) throw new Error(`add-missing-guard-clips: no posed torso surface near region "${region}"`);
  // Nearest patches first: the hand should rest as close to the pressed vertex as the
  // gates allow; farther patches are fallbacks for regions whose near patches fail.
  candidates.sort((a, b) => dist3(a.point, parts.posedPoint) - dist3(b.point, parts.posedPoint));
  return candidates;
}
