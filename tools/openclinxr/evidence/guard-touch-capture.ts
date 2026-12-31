/**
 * guard-touch-capture.ts — in-app guard-touch evidence: for each requested pressed region on
 * the ED chest-pain scenario patient, screenshot the supine patient before the touch, at the
 * response action's real hold midpoint, and after the clip settles, through the same
 * clinical-touch path the smoke gate uses (projected-region mouse click, region-derived
 * response clip). A per-frame sampler installed in the page records skinned palm/fingertip
 * positions, signed distances to the skinned gown+torso surface, wrist speed, height above
 * the mattress, rail clearance, the pressed-point distance and every arm-chain bone local;
 * "hold" is read from the playing action's own clock, never from wall-clock guesses.
 * Reports and pictures go to the caller's run directory, never into docs/.
 *
 * Run: tsx tools/openclinxr/evidence/guard-touch-capture.ts --out-dir <dir> \
 *        --regions chest_R,abdomen_ruq,... --report <guard-clip-report.json>
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawnPortlessDevServer, stopPortlessDevServer } from "./lib/portless-server.js";
import { chromium } from "./lib/slotted-playwright.js";

const SCENARIO_ID = "ed_chest_pain_priority_v1";
const REST_CLOSE_SECONDS = 0.3;
/** The pressed point must stay under the hand; a palm is about 0.1 m long and people do not aim at one spot. */
const PRESSED_POINT_LIMIT_M = 0.06;
const HOLD_FRACTION = (0.4 + 0.72) / 2;
const DEFAULT_BIND_GLB = "apps/ui-xr/public/generated-humanoids/mpfb-gown-ed-robert-hayes.glb";
// App pressed-region centres in bind-frame metres (xy), restated from the clinical-touch
// runtime layout; used only to locate the pressed surface vertex on the skinned torso.
const REGION_CENTRES: Record<string, { x: number; y: number }> = {
  chest_R: { x: -0.12, y: 1.28 },
  chest_L: { x: 0.12, y: 1.28 },
  abdomen_ruq: { x: -0.11, y: 1.06 },
  abdomen_rlq: { x: -0.1, y: 0.92 },
  abdomen_luq: { x: 0.11, y: 1.06 },
  abdomen_llq: { x: 0.1, y: 0.92 },
};
const SIDE_FOR_REGION: Record<string, "R" | "L"> = {
  chest_R: "R", abdomen_ruq: "R", abdomen_rlq: "R", chest_L: "L", abdomen_luq: "L", abdomen_llq: "L",
};
type Vec3 = { x: number; y: number; z: number };
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
function quatAngleDeg(a: readonly number[], b: readonly number[]): number {
  const d = Math.min(1, Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!));
  return (2 * Math.acos(d) * 180) / Math.PI;
}

type ClipDurations = Readonly<Record<string, number>>;

function parseArgs(argv: string[]): { outDir: string; regions: string[]; report: string; bindGlb: string } {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  let outDir = "";
  let regions: string[] = [];
  let report = "";
  let bindGlb = DEFAULT_BIND_GLB;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--out-dir") outDir = args[++i] ?? "";
    else if (arg === "--regions") regions = (args[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--report") report = args[++i] ?? "";
    else if (arg === "--bind-glb") bindGlb = args[++i] ?? "";
    else throw new Error(`guard-touch-capture: unknown arg ${arg}`);
  }
  if (!outDir || regions.length === 0 || !report) {
    throw new Error("guard-touch-capture: --out-dir, --regions and --report are required");
  }
  return { outDir, regions, report, bindGlb };
}

async function clipDurationsFromReport(reportPath: string): Promise<ClipDurations> {
  const parsed = JSON.parse(await readFile(reportPath, "utf8")) as {
    clips?: { clipName?: string; durationSeconds?: number }[];
  };
  const out: Record<string, number> = {};
  for (const clip of parsed.clips ?? []) {
    if (typeof clip.clipName === "string" && typeof clip.durationSeconds === "number") {
      out[clip.clipName] = clip.durationSeconds;
    }
  }
  return out;
}

/** Bind-pose local quaternions by sanitised bone name, read straight from the shipped GLB. */
async function bindLocalsFromGlb(glbPath: string): Promise<Record<string, number[]>> {
  const bytes = await readFile(glbPath);
  const jsonSize = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.subarray(20, 20 + jsonSize).toString()) as {
    nodes?: { name?: string; rotation?: number[] }[];
  };
  const out: Record<string, number[]> = {};
  for (const node of gltf.nodes ?? []) {
    if (!node.name) continue;
    const key = node.name.replaceAll(".", "");
    out[key] = node.rotation && node.rotation.length === 4 ? node.rotation : [0, 0, 0, 1];
  }
  return out;
}

type Sample = {
  tMs: number;
  actionName: string | null;
  actionTime: number | null;
  actionDuration: number | null;
  chainRef?: Record<string, number[]> | null;
  localsAll?: Record<string, number[][]>;
  chainActionTime?: number | null;
  palm: Record<string, Vec3>;
  tips: Record<string, Vec3[]>;
  wristSpeed: Record<string, number | null>;
  aboveDeck: Record<string, number>;
  railClearance: Record<string, number | null>;
  surface: Record<string, { unsigned: number; signed: number }>;
  pressed: Record<string, Vec3>;
  locals: Record<string, number[]>;
};

/**
 * In-page per-frame sampler script (plain JS string, evaluated in the page like the
 * body-LOD gate capture). Records skinned palm/fingertip positions, signed distances to
 * the nearest sampled skinned torso vertex, wrist speed, height above the mattress,
 * rail clearance, pressed-point positions and arm-chain bone locals, plus the playing
 * response action's own clock read from the owned-chain claim.
 */
function guardSamplerScript(actorId: string, centres: Record<string, { x: number; y: number }>): string {
  return `
(() => {
  const scene = window.__openClinXrDebugScene;
  if (!scene) throw new Error("guard sampler: __openClinXrDebugScene missing");
  const actorId = ${JSON.stringify(actorId)};
  const centres = ${JSON.stringify(centres)};
  const actorRoots = [];
  scene.traverse((o) => { if (o.userData && o.userData.openClinXrActorId === actorId) actorRoots.push(o); });
  if (actorRoots.length === 0) throw new Error("guard sampler: patient root missing");
  // The slot group also carries LOD tier copies with their own skeletons; measure the
  // humanoid root itself (the subtree the mixer and supine hold drive), identified by
  // its supine plant stamps.
  const humanoidRoots = actorRoots.filter((o) => o.userData && o.userData.openClinXrSupinePoseBones !== undefined);
  const measureRoots = humanoidRoots.length > 0 ? humanoidRoots : actorRoots;
  const bones = new Map();
  const bonesAll = new Map();
  const meshes = [];
  for (const root of measureRoots) {
    root.traverse((o) => {
      if (o.name && !bones.has(o.name)) bones.set(o.name, o);
      if (o.name) { const a = bonesAll.get(o.name) || []; a.push(o); bonesAll.set(o.name, a); }
      if (o.isSkinnedMesh) meshes.push(o);
    });
  }
  let stretcher = null;
  scene.traverse((o) => { if (!stretcher && o.userData && o.userData.fixtureSlotId === "stretcher") stretcher = o; });
  const deckTopY = stretcher && typeof stretcher.userData.deckTopYMeters === "number" ? stretcher.userData.deckTopYMeters : 0.55;
  const wristRef = bones.get("wristR");
  if (!wristRef) throw new Error("guard sampler: wristR missing");
  const V3 = wristRef.position.constructor;
  const Q4 = wristRef.quaternion.constructor;
  const armSubtree = new Set();
  for (const side of ["L", "R"]) {
    const startBone = bones.get("shoulder01" + side);
    if (startBone) startBone.traverse((o) => { if (o.name) armSubtree.add(o.name); });
  }
  const measuredWrist = bones.get("wristR");
  const torsoMeshes = meshes.filter((m) => /mpfb.*body|reference_body|real_garment|hospital_gown/i.test(m.name)
    && (!m.skeleton || !measuredWrist || m.skeleton.bones.includes(measuredWrist)));
  const kept = [];
  const lanes = ["getX", "getY", "getZ", "getW"];
  for (const mesh of torsoMeshes) {
    const pos = mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.position;
    const nor = mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.normal;
    const idx = mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.skinIndex;
    const wgt = mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.skinWeight;
    const skelBones = (mesh.skeleton && mesh.skeleton.bones) || [];
    if (!pos || !idx || !wgt) continue;
    for (let i = 0; i < pos.count; i += 1) {
      let armW = 0;
      let domLane = 0;
      let domW = -1;
      for (let c = 0; c < 4; c += 1) {
        const w = wgt[lanes[c]](i);
        const boneName = (skelBones[Math.round(idx[lanes[c]](i))] || {}).name || "";
        if (armSubtree.has(boneName)) armW += w;
        if (w > domW) { domW = w; domLane = c; }
      }
      if (armW >= 0.3) continue;
      const domIdx = Math.round(idx[lanes[domLane]](i));
      kept.push({
        mesh: mesh, index: i,
        bind: { x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i) },
        normal: nor ? { x: nor.getX(i), y: nor.getY(i), z: nor.getZ(i) } : { x: 0, y: 0, z: 1 },
        domBone: skelBones[domIdx] || null,
      });
    }
  }
  if (kept.length === 0) throw new Error("guard sampler: no torso vertices kept");
  const stride = Math.max(1, Math.ceil(kept.length / 6000));
  const sampled = kept.filter((v, i) => i % stride === 0);
  // Incident triangles for sampled vertices (for closest-triangle signed distances).
  const sampledSet = new Set(sampled.map((v) => v.mesh.uuid + ":" + v.index));
  const adjacency = new Map();
  for (const mesh of torsoMeshes) {
    const indexAttr = mesh.geometry && mesh.geometry.index;
    if (!indexAttr || !indexAttr.array) continue;
    const arr = indexAttr.array;
    for (let t = 0; t + 2 < arr.length; t += 3) {
      const tri = [arr[t], arr[t + 1], arr[t + 2]];
      for (const vi of tri) {
        const key = mesh.uuid + ":" + vi;
        if (!sampledSet.has(key)) continue;
        const list = adjacency.get(key) || [];
        list.push(tri);
        adjacency.set(key, list);
      }
    }
  }
  const pressedVert = new Map();
  for (const entry of Object.entries(centres)) {
    const region = entry[0];
    const centre = entry[1];
    let best = null;
    let bestScore = Infinity;
    for (const v of kept) {
      const dxy = Math.hypot(v.bind.x - centre.x, v.bind.y - centre.y);
      if (dxy > 0.06) continue;
      const score = dxy - v.bind.z * 0.01;
      if (score < bestScore) { bestScore = score; best = v; }
    }
    if (best) pressedVert.set(region, best);
  }
  function worldOf(o) {
    const v = o.getWorldPosition(new V3());
    return { x: v.x, y: v.y, z: v.z };
  }
  const chainNames = [];
  for (const side of ["L", "R"]) {
    chainNames.push("clavicle" + side, "shoulder01" + side, "upperarm01" + side, "upperarm02" + side, "lowerarm01" + side, "lowerarm02" + side, "wrist" + side, "metacarpal1" + side, "metacarpal2" + side, "metacarpal3" + side, "metacarpal4" + side);
    for (let f = 1; f <= 5; f += 1) for (let j = 1; j <= 3; j += 1) chainNames.push("finger" + f + "-" + j + side);
  }
  chainNames.push("spine05", "spine04", "spine03", "spine02", "spine01");
  const samples = [];
  const sampler = {
    samples: samples,
    held: null,
    clipEnding: null,
    resume: function () { if (sampler.held) sampler.held.paused = false; sampler.held = null; },
    reset: function () { samples.length = 0; sampler.resume(); },
    // Only the asked region's clip is held: a click that lands on a neighbour starts another one.
    arm: function (clipEnding) { sampler.clipEnding = clipEnding; },
  };
  window.__openClinXrGuardSampler = sampler;
  const prevWrist = {};
  let prevActionTime = null;
  function posedVert(v) {
    const p = v.mesh.getVertexPosition(v.index, new V3());
    p.applyMatrix4(v.mesh.matrixWorld);
    return p;
  }
  function frame() {
    window.requestAnimationFrame(frame);
    try {
      const now = window.performance.now();
      for (const root of measureRoots) root.updateMatrixWorld(true);
      for (const m of torsoMeshes) { if (m.skeleton && m.skeleton.update) m.skeleton.update(); }
      let action = null;
      let chainRef = null;
      let chainActionTime = null;
      scene.traverse((o) => {
        if (action) return;
        const chains = o.userData && o.userData.openClinXrOwnedBoneChains;
        if (!chains) return;
        for (const chain of chains) {
          if (chain.ownerId === "one_shot_response_clip" && chain.action && typeof chain.action.getClip === "function") {
            action = chain.action;
            chainRef = chain.reference || null;
            chainActionTime = chain.action.time;
          }
        }
      });
      const palm = {};
      const tips = {};
      const wristSpeed = {};
      const aboveDeck = {};
      const railClearance = {};
      const locals = {};
      for (const name of chainNames) {
        const b = bones.get(name);
        if (b) locals[name] = [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w];
      }
      const localsAll = {};
      for (const name of ["upperarm01R", "lowerarm01R", "wristR", "finger2-1R", "upperarm01L", "lowerarm01L", "wristL"]) {
        const copies = bonesAll.get(name) || [];
        localsAll[name] = copies.map((b) => [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w]);
      }
      for (const side of ["L", "R"]) {
        const wrist = bones.get("wrist" + side);
        if (!wrist) continue;
        const wp = worldOf(wrist);
        const bases = [2, 3, 4].map((f) => { const b = bones.get("finger" + f + "-1" + side); return b ? worldOf(b) : wp; });
        palm[side] = {
          x: (wp.x + bases[0].x + bases[1].x + bases[2].x) / 4,
          y: (wp.y + bases[0].y + bases[1].y + bases[2].y) / 4,
          z: (wp.z + bases[0].z + bases[1].z + bases[2].z) / 4,
        };
        tips[side] = [2, 3, 4].map((f) => { const b = bones.get("finger" + f + "-3" + side); return b ? worldOf(b) : wp; });
        const prev = prevWrist[side];
        // On the action's own clock: a slow headless page stretches wall time and would hide a jump.
        const step = action ? action.time - (prevActionTime === null ? 0 : prevActionTime) : 0;
        wristSpeed[side] = prev && step > 0 ? Math.hypot(wp.x - prev.x, wp.y - prev.y, wp.z - prev.z) / step : null;
        prevWrist[side] = wp;
        aboveDeck[side] = palm[side].y - deckTopY;
        railClearance[side] = stretcher ? 0.45 - Math.abs(stretcher.worldToLocal(new V3(palm[side].x, palm[side].y, palm[side].z)).z) : null;
      }
      prevActionTime = action ? action.time : null;
      if (action && sampler.clipEnding !== null && action.getClip().name.endsWith(sampler.clipEnding) && action.time >= ${HOLD_FRACTION} * (action.getClip().duration - ${REST_CLOSE_SECONDS})) {
        // Stop the clip here until the picture is taken, so picture and numbers show one pose.
        action.paused = true;
        sampler.held = action;
        sampler.clipEnding = null;
      }
      const axisA = bones.get("spine05") ? worldOf(bones.get("spine05")) : { x: 0, y: 0, z: 0 };
      const axisB = bones.get("spine01") ? worldOf(bones.get("spine01")) : { x: 0, y: 1, z: 0 };
      const surface = {};
      const probePoints = [];
      for (const side of ["L", "R"]) {
        if (palm[side]) probePoints.push(["palm" + side, palm[side]], ["tip2" + side, tips[side][0]], ["tip3" + side, tips[side][1]], ["tip4" + side, tips[side][2]]);
      }
      const posedSampled = sampled.map((v) => {
        const p = posedVert(v);
        let nx = v.normal.x; let ny = v.normal.y; let nz = v.normal.z;
        if (v.domBone) {
          const q = v.domBone.getWorldQuaternion(new Q4());
          const nv = new V3(nx, ny, nz).applyQuaternion(q);
          nx = nv.x; ny = nv.y; nz = nv.z;
        }
        return { x: p.x, y: p.y, z: p.z, nx: nx, ny: ny, nz: nz, mesh: v.mesh, index: v.index };
      });
      function closestOnTriangle(p, a, b, c) {
        const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
        const acx = c.x - a.x, acy = c.y - a.y, acz = c.z - a.z;
        const apx = p.x - a.x, apy = p.y - a.y, apz = p.z - a.z;
        const d1 = abx * apx + aby * apy + abz * apz;
        const d2 = acx * apx + acy * apy + acz * apz;
        if (d1 <= 0 && d2 <= 0) return a;
        const bpx = p.x - b.x, bpy = p.y - b.y, bpz = p.z - b.z;
        const d3 = abx * bpx + aby * bpy + abz * bpz;
        const d4 = acx * bpx + acy * bpy + acz * bpz;
        if (d3 >= 0 && d4 <= d3) return b;
        const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) {
          const v = d1 / (d1 - d3);
          return { x: a.x + v * abx, y: a.y + v * aby, z: a.z + v * abz };
        }
        const cpx = p.x - c.x, cpy = p.y - c.y, cpz = p.z - c.z;
        const d5 = abx * cpx + aby * cpy + abz * cpz;
        const d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) return c;
        const vb = d5 * d2 - d1 * d6;
        if (vb <= 0 && d2 >= 0 && d6 <= 0) {
          const w = d2 / (d2 - d6);
          return { x: a.x + w * acx, y: a.y + w * acy, z: a.z + w * acz };
        }
        const va = d3 * d6 - d5 * d4;
        if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
          const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
          return { x: b.x + w * (c.x - b.x), y: b.y + w * (c.y - b.y), z: b.z + w * (c.z - b.z) };
        }
        const denom = 1 / (va + vb + vc);
        const v = vb * denom;
        const w = vc * denom;
        return { x: a.x + abx * v + acx * w, y: a.y + aby * v + acy * w, z: a.z + abz * v + acz * w };
      }
      function skinnedNormal(mesh, vertIndex) {
        const nor = mesh.geometry.attributes.normal;
        const idx = mesh.geometry.attributes.skinIndex;
        const wgt = mesh.geometry.attributes.skinWeight;
        const mats = mesh.skeleton.boneMatrices;
        const bonesArr = mesh.skeleton.bones;
        let nx = 0, ny = 0, nz = 0;
        const bx = nor.getX(vertIndex), by = nor.getY(vertIndex), bz = nor.getZ(vertIndex);
        for (let c = 0; c < 4; c += 1) {
          const w = wgt[lanes[c]](vertIndex);
          if (w <= 0) continue;
          const bi = Math.round(idx[lanes[c]](vertIndex));
          const o = bi * 16;
          nx += w * (mats[o] * bx + mats[o + 4] * by + mats[o + 8] * bz);
          ny += w * (mats[o + 1] * bx + mats[o + 5] * by + mats[o + 9] * bz);
          nz += w * (mats[o + 2] * bx + mats[o + 6] * by + mats[o + 10] * bz);
          void bonesArr;
        }
        const len = Math.hypot(nx, ny, nz) || 1;
        return { x: nx / len, y: ny / len, z: nz / len };
      }
      for (const pair of probePoints) {
        const label = pair[0];
        const point = pair[1];
        const nearest = [];
        for (const s of posedSampled) {
          const dx = point.x - s.x; const dy = point.y - s.y; const dz = point.z - s.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (nearest.length < 48) { nearest.push({ s: s, d2: d2 }); }
          else {
            let worstIdx = 0;
            for (let k = 1; k < nearest.length; k += 1) if (nearest[k].d2 > nearest[worstIdx].d2) worstIdx = k;
            if (d2 < nearest[worstIdx].d2) nearest[worstIdx] = { s: s, d2: d2 };
          }
        }
        let best = nearest[0].s;
        let unsigned = Math.sqrt(nearest[0].d2);
        let signed = (point.x - best.x) * best.nx + (point.y - best.y) * best.ny + (point.z - best.z) * best.nz;
        const seenTri = new Set();
        let triBest = null;
        for (const near of nearest) {
          const tris = adjacency.get(near.s.mesh.uuid + ":" + near.s.index) || [];
          for (const tri of tris) {
            const key = tri[0] + "," + tri[1] + "," + tri[2];
            if (seenTri.has(key)) continue;
            seenTri.add(key);
            const pa = posedVert({ mesh: near.s.mesh, index: tri[0] });
            const pb = posedVert({ mesh: near.s.mesh, index: tri[1] });
            const pc = posedVert({ mesh: near.s.mesh, index: tri[2] });
            const A = { x: pa.x, y: pa.y, z: pa.z }, B = { x: pb.x, y: pb.y, z: pb.z }, C = { x: pc.x, y: pc.y, z: pc.z };
            const cp = closestOnTriangle(point, A, B, C);
            const dx = point.x - cp.x, dy = point.y - cp.y, dz = point.z - cp.z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (triBest && d2 >= triBest.d2) continue;
            let fnx = (B.y - A.y) * (C.z - A.z) - (B.z - A.z) * (C.y - A.y);
            let fny = (B.z - A.z) * (C.x - A.x) - (B.x - A.x) * (C.z - A.z);
            let fnz = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x);
            const fl = Math.hypot(fnx, fny, fnz) || 1;
            fnx /= fl; fny /= fl; fnz /= fl;
            // Orient outward like the recipe: away from the torso spine axis.
            const abx2 = axisB.x - axisA.x, aby2 = axisB.y - axisA.y, abz2 = axisB.z - axisA.z;
            const abLen2 = abx2 * abx2 + aby2 * aby2 + abz2 * abz2 || 1;
            const tt = Math.max(0, Math.min(1, ((cp.x - axisA.x) * abx2 + (cp.y - axisA.y) * aby2 + (cp.z - axisA.z) * abz2) / abLen2));
            const rx = cp.x - (axisA.x + abx2 * tt), ry = cp.y - (axisA.y + aby2 * tt), rz = cp.z - (axisA.z + abz2 * tt);
            if (fnx * rx + fny * ry + fnz * rz < 0) { fnx = -fnx; fny = -fny; fnz = -fnz; }
            triBest = { d2: d2, signed: dx * fnx + dy * fny + dz * fnz };
          }
        }
        if (triBest) { unsigned = Math.sqrt(triBest.d2); signed = triBest.signed; }
        surface[label] = { unsigned: unsigned, signed: signed };
      }
      const pressed = {};
      for (const entry of pressedVert.entries()) {
        const p = posedVert(entry[1]);
        pressed[entry[0]] = { x: p.x, y: p.y, z: p.z };
      }
      samples.push({
        tMs: now,
        actionName: action ? action.getClip().name : null,
        actionTime: action ? action.time : null,
        actionDuration: action ? action.getClip().duration : null,
        chainRef: chainRef, chainActionTime: chainActionTime,
        palm: palm, tips: tips, wristSpeed: wristSpeed, aboveDeck: aboveDeck,
        railClearance: railClearance, surface: surface, pressed: pressed, locals: locals, localsAll: localsAll,
      });
      if (samples.length > 6000) samples.splice(0, samples.length - 6000);
    } catch (err) {
      samples.push({ error: String(err) });
    }
  }
  window.requestAnimationFrame(frame);
  return { meshes: torsoMeshes.map((m) => m.name), torsoVerts: kept.length, stride: stride, railHalfWidthM: stretcher ? 0.45 : null };
})()
`;
}

/** Hold-camera framing script: patient length fills at least half the picture height. */
function guardFramingScript(actorId: string): string {
  return `
(() => {
  const actorId = ${JSON.stringify(actorId)};
  const scene = window.__openClinXrDebugScene;
  if (!scene) throw new Error("guard framing: __openClinXrDebugScene missing");
  let runtimeCamera = null;
  scene.traverse((o) => { if (!runtimeCamera && (o.isPerspectiveCamera === true || o.type === "PerspectiveCamera")) runtimeCamera = o; });
  if (!runtimeCamera) throw new Error("guard framing: runtime camera missing");
  const roots = [];
  scene.traverse((o) => { if (o.userData && o.userData.openClinXrActorId === actorId) roots.push(o); });
  if (roots.length === 0) throw new Error("guard framing: patient root missing");
  const bones = new Map();
  for (const r of roots) r.traverse((o) => { if (o.name && !bones.has(o.name)) bones.set(o.name, o); });
  scene.traverse((o) => {
    if (o.userData && o.userData.openClinXrActorId && o.userData.openClinXrActorId !== actorId) o.visible = false;
  });
  const V3 = runtimeCamera.position.constructor;
  function world(name) {
    const b = bones.get(name);
    if (!b) throw new Error("guard framing: bone " + name + " missing");
    return b.getWorldPosition(new V3());
  }
  const head = world("head");
  const pelvis = bones.get("pelvis") ? world("pelvis") : world("spine03");
  const footBoneL = bones.get("toe1L") || bones.get("footL");
  const footBoneR = bones.get("toe1R") || bones.get("footR");
  const footL = footBoneL ? footBoneL.getWorldPosition(new V3()) : pelvis.clone();
  const footR = footBoneR ? footBoneR.getWorldPosition(new V3()) : pelvis.clone();
  const centre = head.clone().add(pelvis).add(footL).add(footR).multiplyScalar(0.25);
  centre.y += 0.05;
  const axis = head.clone().sub(footL);
  axis.y = 0;
  if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
  axis.normalize();
  const side = new V3().crossVectors(axis, new V3(0, 1, 0)).normalize();
  const dir = axis.clone().multiplyScalar(-0.55).addScaledVector(new V3(0, 1, 0), 0.85).addScaledVector(side, 0.45).normalize();
  const Camera = runtimeCamera.constructor;
  const hold = new Camera(runtimeCamera.fov, runtimeCamera.aspect, runtimeCamera.near, runtimeCamera.far);
  let distance = 2.2;
  let spanFraction = 0;
  const canvas = window.document.querySelector("canvas");
  const rect = (canvas && canvas.getBoundingClientRect()) || { width: window.innerWidth, height: window.innerHeight };
  for (let iter = 0; iter < 8; iter += 1) {
    hold.position.copy(centre).addScaledVector(dir, distance);
    hold.lookAt(centre);
    hold.updateProjectionMatrix();
    hold.updateMatrixWorld(true);
    const ys = [head, pelvis, footL, footR].map((p) => {
      const pr = p.clone().project(hold);
      return ((1 - pr.y) / 2) * rect.height;
    });
    spanFraction = (Math.max.apply(null, ys) - Math.min.apply(null, ys)) / rect.height;
    if (spanFraction > 0.55 && spanFraction < 0.8) break;
    distance *= spanFraction / 0.65;
    if (distance < 0.7) distance = 0.7;
    if (distance > 6) distance = 6;
  }
  window.__openClinXrDebugHoldCamera = hold;
  return { spanFraction: spanFraction, camera: hold.position.toArray(), centre: centre.toArray() };
})()
`;
}

type RegionCapture = {
  region: string;
  evidence: Record<string, unknown> | null;
  clipDurationSeconds: number | null;
  holdActionTime: number | null;
  holdOffsetMs: number | null;
  screen: { x: number; y: number } | null;
  attempts: number;
  elementAtPoint: string;
  pictures: { before: string; hold: string; after: string };
  blockers: string[];
  measurement: Record<string, unknown> | null;
  measurementFailures: string[];
};

function measureRegion(args: {
  region: string;
  clipName: string;
  samples: Sample[];
  bindLocals: Record<string, number[]>;
}): { measurement: Record<string, unknown>; failures: string[] } {
  const { region, clipName, samples, bindLocals } = args;
  const side = SIDE_FOR_REGION[region] ?? "R";
  const failures: string[] = [];
  const clean = samples.filter((s) => typeof s.tMs === "number" && s.actionTime !== null && s.actionName === clipName);
  const duration = clean[0]?.actionDuration ?? null;
  const planted = [...samples].reverse().find((s) => typeof s.tMs === "number" && s.actionTime === null && s.tMs < (clean[0]?.tMs ?? Infinity)) ?? null;
  const holdTime = duration !== null ? HOLD_FRACTION * (duration - REST_CLOSE_SECONDS) : null;
  const windowLo = duration !== null ? 0.4 * (duration - REST_CLOSE_SECONDS) : null;
  const windowHi = duration !== null ? 0.72 * (duration - REST_CLOSE_SECONDS) : null;
  let hold: Sample | null = null;
  if (holdTime !== null && windowLo !== null && windowHi !== null) {
    let bestErr = Infinity;
    for (const s of clean) {
      if (s.actionTime! < windowLo || s.actionTime! > windowHi) continue;
      const err = Math.abs(s.actionTime! - holdTime);
      if (err < bestErr) { bestErr = err; hold = s; }
    }
  }
  const after = samples.find((s) => typeof s.tMs === "number" && clean.length > 0 && s.tMs > clean[clean.length - 1]!.tMs + 300 && s.actionTime === null) ?? null;
  const maxWristSpeed = clean.reduce((m, s) => Math.max(m, s.wristSpeed[side] ?? 0), 0);
  const firstClip = clean[0] ?? null;
  const firstFrameJumpM = planted && firstClip ? dist(firstClip.palm[side]!, planted.palm[side]!) : null;
  const surfaceAt = (label: string, s: Sample | null) => (s ? (s.surface[label] as { unsigned: number; signed: number } | undefined) : undefined);
  const palmSurf = surfaceAt(`palm${side}`, hold);
  const tipSurfs = [2, 3, 4].map((f) => surfaceAt(`tip${f}${side}`, hold));
  const pressedHold = hold?.pressed?.[region] ?? null;
  const palmToPressedM = hold && pressedHold ? dist(hold.palm[side]!, pressedHold) : null;
  const chainSide = ["clavicle", "shoulder01", "upperarm01", "upperarm02", "lowerarm01", "lowerarm02", "wrist", "metacarpal1", "metacarpal2", "metacarpal3", "metacarpal4"].map((b) => `${b}${side}`);
  for (let f = 1; f <= 5; f += 1) for (let j = 1; j <= 3; j += 1) chainSide.push(`finger${f}-${j}${side}`);
  const angleOf = (s: Sample | null, bone: string, from: Record<string, number[]> | null): number | null => {
    const q = s?.locals?.[bone];
    const r = from?.[bone];
    return q && r ? quatAngleDeg(q, r) : null;
  };
  const boneTable = chainSide.map((bone) => ({
    bone,
    bind: bindLocals[bone] ?? null,
    planted: planted?.locals?.[bone] ?? null,
    hold: hold?.locals?.[bone] ?? null,
    plantedFromBindDeg: angleOf(planted, bone, bindLocals),
    holdFromBindDeg: angleOf(hold, bone, bindLocals),
    holdFromPlantedDeg: hold && planted?.locals?.[bone] && hold.locals[bone] ? quatAngleDeg(hold.locals[bone]!, planted.locals[bone]!) : null,
    afterFromPlantedDeg: after && planted?.locals?.[bone] && after.locals[bone] ? quatAngleDeg(after.locals[bone]!, planted.locals[bone]!) : null,
  }));
  const maxReturnDeg = Math.max(0, ...boneTable.map((b) => b.afterFromPlantedDeg ?? 0));
  if (!hold) failures.push("no_hold_sample_in_action_window");
  if (palmSurf) {
    if (palmSurf.unsigned > 0.03) failures.push(`palm_centre_surface_${palmSurf.unsigned.toFixed(4)}m_gt_0.03`);
    if (palmSurf.signed < -0.01) failures.push(`palm_centre_signed_${palmSurf.signed.toFixed(4)}m_lt_-0.01`);
  }
  tipSurfs.forEach((t, i) => {
    if (!t) { failures.push(`tip${i + 2}_no_surface`); return; }
    if (t.unsigned > 0.03) failures.push(`tip${i + 2}_surface_${t.unsigned.toFixed(4)}m_gt_0.03`);
    if (t.signed < -0.01) failures.push(`tip${i + 2}_signed_${t.signed.toFixed(4)}m_lt_-0.01`);
  });
  if (palmToPressedM !== null && palmToPressedM > PRESSED_POINT_LIMIT_M) failures.push(`palm_to_pressed_${palmToPressedM.toFixed(4)}m_gt_${PRESSED_POINT_LIMIT_M}`);
  if (maxWristSpeed > 3) failures.push(`wrist_speed_${maxWristSpeed.toFixed(2)}mps_gt_3`);
  if (firstClip && firstFrameJumpM !== null && firstClip.actionTime! < 0.02 && firstFrameJumpM > 0.02) failures.push(`first_frame_jump_${firstFrameJumpM.toFixed(3)}m`);
  if (maxReturnDeg > 0.5) failures.push(`return_to_lying_max_${maxReturnDeg.toFixed(2)}deg`);
  return {
    measurement: {
      region, side, clipName,
      clipDurationSeconds: duration,
      holdActionTime: hold?.actionTime ?? null,
      holdTimeTarget: holdTime,
      samplesInClip: clean.length,
      palmCentre: hold?.palm?.[side] ?? null,
      fingertips: hold?.tips?.[side] ?? null,
      palmSurface: palmSurf ?? null,
      tipSurfaces: tipSurfs,
      palmToPressedM,
      pressedPoint: pressedHold,
      maxWristSpeedMps: maxWristSpeed,
      firstFramePalmJumpM: firstFrameJumpM,
      firstSampleActionTime: firstClip?.actionTime ?? null,
      aboveDeckM: hold?.aboveDeck?.[side] ?? null,
      railClearanceM: hold?.railClearance?.[side] ?? null,
      chainRefAtHold: hold?.chainRef ?? null,
      plantedLocalsAll: planted?.localsAll ?? null,
      chainActionTimeAtHold: hold?.chainActionTime ?? null,
      surfaceSignMethod: "nearest sampled torso vertex; signed = dot(point-vertex, dominant-bone world-rotated bind normal)",
      boneTable,
      maxReturnDeg,
    },
    failures,
  };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const durations = await clipDurationsFromReport(opts.report);
  const bindLocals = await bindLocalsFromGlb(opts.bindGlb).catch(() => ({} as Record<string, number[]>));
  await mkdir(opts.outDir, { recursive: true });
  const pageErrors: string[] = [];
  const captures: RegionCapture[] = [];
  let regionsReady: unknown = null;
  let samplerMeta: unknown = null;
  let framingMeta: unknown = null;

  const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", readyTimeoutMs: 120_000 });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
    page.setDefaultTimeout(120_000);
    page.on("pageerror", (e) => {
      pageErrors.push(String(e));
      process.stderr.write(`[pageerror] ${String(e).slice(0, 500)}\n`);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.type() === "warning") {
        process.stderr.write(`[console.${msg.type()}] ${msg.text().slice(0, 500)}\n`);
      }
    });
    const url =
      `http://127.0.0.1:${server.port}/?openclinxrScenarioId=${SCENARIO_ID}` +
      `&openclinxrPortalStart=encounter&openclinxrAcceleratedExam=1` +
      `&_ts=${Date.now()}`;
    await page.goto(url, { waitUntil: "networkidle", timeout: 60_000 });

    try {
      await page.waitForFunction(
        () => {
          const r = (window as unknown as { __openClinXrClinicalTouchRegionsReady?: { count?: number } })
            .__openClinXrClinicalTouchRegionsReady;
          return Boolean(r && (r.count ?? 0) > 0);
        },
        undefined,
        { timeout: 120_000, polling: 250 },
      );
    } catch (err) {
      const globals = await page.evaluate(() =>
        Object.keys(window as unknown as Record<string, unknown>).filter((k) => k.includes("openClinXr") || k.includes("OpenClin")).slice(0, 40),
      ).catch(() => [] as string[]);
      await page.screenshot({ path: path.join(opts.outDir, "diagnostic-timeout.png") }).catch(() => undefined);
      throw new Error(
        `guard-touch-capture: touch regions never ready (${String(err)}); page globals=${globals.join(",")}; pageErrors=${pageErrors.slice(0, 5).join(" | ")}`,
      );
    }
    await page.waitForTimeout(20000);
    regionsReady = await page.evaluate(
      () =>
        (window as unknown as { __openClinXrClinicalTouchRegionsReady?: unknown })
          .__openClinXrClinicalTouchRegionsReady ?? null,
    );
    const actorId = (regionsReady as { actorId?: string } | null)?.actorId ?? "patient_robert_hayes_v1";
    samplerMeta = await page.evaluate(guardSamplerScript(actorId, REGION_CENTRES)).catch((e: unknown) => ({ error: String(e) }));
    framingMeta = await page.evaluate(guardFramingScript(actorId)).catch((e: unknown) => ({ error: String(e) }));
    await page.waitForTimeout(600);

    for (const region of opts.regions) {
      const blockers: string[] = [];
      const pictures = {
        before: path.join(opts.outDir, `${region}__before.png`),
        hold: path.join(opts.outDir, `${region}__hold.png`),
        after: path.join(opts.outDir, `${region}__after.png`),
      };
      await page.evaluate(() => {
        const s = (window as unknown as { __openClinXrGuardSampler?: { reset: () => void } }).__openClinXrGuardSampler;
        s?.reset();
      });
      await page.waitForTimeout(350);
      await page.screenshot({ path: pictures.before });

      const projectRegion = (): Promise<{ x: number; y: number } | null> =>
        page.evaluate((regionId) => {
          const project = (
            window as unknown as {
              __openClinXrProjectTouchRegionToScreen?: (id: string) => { x: number; y: number } | null;
            }
          ).__openClinXrProjectTouchRegionToScreen;
          return project ? project(regionId) : null;
        }, region);
      let screen = await projectRegion();
      if (!screen) {
        captures.push({ region, evidence: null, clipDurationSeconds: null, holdActionTime: null, holdOffsetMs: null, screen: null, attempts: 0, elementAtPoint: "", pictures, blockers: [`region_projection_unavailable:${region}`], measurement: null, measurementFailures: ["no_projection"] });
        continue;
      }
      const elementAtPoint = await page.evaluate((pt) => {
        const el = document.elementFromPoint(pt.x, pt.y);
        const canvas = document.querySelector("canvas");
        const rect = canvas?.getBoundingClientRect();
        return `${el?.tagName ?? "none"}#${el?.id ?? ""}.${el?.className ?? ""} canvasRect=${rect ? `${rect.left},${rect.top},${rect.width}x${rect.height}` : "none"}`;
      }, screen);
      let evidence: Record<string, unknown> | null = null;
      let attempts = 0;
      const OFFSETS: readonly [number, number][] = [
        [0, 0], [0, -20], [0, -40], [0, -60], [0, -80], [0, -100], [0, -120],
        [-16, -40], [16, -40], [-16, -80], [16, -80], [0, -140], [0, 20],
      ];
      const anyRegionEvidence: string[] = [];
      for (const [dx, dy] of OFFSETS) {
        if (evidence !== null) break;
        attempts += 1;
        await page.evaluate(() => {
          delete (window as unknown as { __openClinXrClinicalTouchEvidence?: unknown }).__openClinXrClinicalTouchEvidence;
        });
        const projected = await projectRegion();
        if (projected !== null) screen = projected;
        await page.evaluate((clipEnding) => {
          (window as unknown as { __openClinXrGuardSampler?: { arm: (ending: string) => void } }).__openClinXrGuardSampler?.arm(clipEnding);
        }, `_${region.replace("abdomen_", "").toLowerCase()}`);
        await page.mouse.click(screen.x + dx, screen.y + dy);
        try {
          await page.waitForFunction(
            (regionId) => {
              const ev = (
                window as unknown as { __openClinXrClinicalTouchEvidence?: { region?: string } }
              ).__openClinXrClinicalTouchEvidence;
              return Boolean(ev && ev.region === regionId);
            },
            region,
            { timeout: 2_500, polling: 100 },
          );
          evidence = await page.evaluate(
            () =>
              (window as unknown as { __openClinXrClinicalTouchEvidence?: Record<string, unknown> })
                .__openClinXrClinicalTouchEvidence ?? null,
          );
        } catch {
          evidence = null;
          const anyEvidence = await page.evaluate(
            () =>
              (window as unknown as { __openClinXrClinicalTouchEvidence?: { region?: string } })
                .__openClinXrClinicalTouchEvidence ?? null,
          );
          if (anyEvidence?.region === region) {
            evidence = anyEvidence as Record<string, unknown>;
          } else if (anyEvidence?.region) {
            anyRegionEvidence.push(`${anyEvidence.region}@${dx},${dy}`);
          }
        }
        if (evidence === null) {
          // A wrong-region hit starts another clip: let it finish, then start the sampler window again.
          await page.waitForFunction(
            () => {
              const s = (window as unknown as { __openClinXrGuardSampler?: { samples: Array<{ actionTime: number | null }> } }).__openClinXrGuardSampler;
              return s?.samples.at(-1)?.actionTime === null;
            },
            undefined,
            { timeout: 60_000, polling: 100 },
          ).catch(() => undefined);
          await page.evaluate(() => {
            (window as unknown as { __openClinXrGuardSampler?: { reset: () => void } }).__openClinXrGuardSampler?.reset();
          });
          await page.waitForTimeout(400);
        }
      }
      if (evidence === null) {
        blockers.push(`no_touch_evidence_after_click:${region}`);
        if (anyRegionEvidence.length > 0) blockers.push(`other_region_evidence_seen:${anyRegionEvidence.join(";")}`);
      }
      const clipName = typeof evidence?.["responseClip"] === "string" ? String(evidence["responseClip"]) : "";
      const duration = durations[clipName] ?? null;
      let holdActionTime: number | null = null;
      let holdOffsetMs: number | null = null;
      // Screenshot at the action's real hold: wait in-page until the sampler sees the
      // playing action's own clock reach the hold midpoint.
      const holdTarget = duration !== null ? HOLD_FRACTION * (duration - REST_CLOSE_SECONDS) : null;
      let holdShot = false;
      if (holdTarget !== null) {
        holdShot = await page.waitForFunction(
          (target) => {
            const s = (window as unknown as { __openClinXrGuardSampler?: { samples: Array<{ actionTime: number | null; actionName: string | null }> } }).__openClinXrGuardSampler;
            const withAction = (s?.samples ?? []).filter((x) => x.actionTime !== null);
            const last = withAction[withAction.length - 1];
            return Boolean(last && last.actionTime! >= target);
          },
          holdTarget,
          { timeout: 60_000, polling: 100 },
        ).then(() => true).catch(() => false);
        // Two more drawn frames, so the held pose is on the canvas.
        await page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done())); }));
        if (holdShot) {
          holdActionTime = await page.evaluate(() => {
            const s = (window as unknown as { __openClinXrGuardSampler?: { samples: Array<{ actionTime: number | null }> } }).__openClinXrGuardSampler;
            const withAction = (s?.samples ?? []).filter((x) => x.actionTime !== null);
            return withAction[withAction.length - 1]?.actionTime ?? null;
          }).catch(() => null);
          holdOffsetMs = holdActionTime !== null ? Math.round(holdActionTime * 1000) : null;
        }
      }
      if (!holdShot) blockers.push(`no_hold_sample_from_action:${clipName || region}`);
      await page.screenshot({ path: pictures.hold });
      await page.evaluate(() => {
        (window as unknown as { __openClinXrGuardSampler?: { resume: () => void } }).__openClinXrGuardSampler?.resume();
      });

      // Wait for the action to leave the owned chains, plus a settle, before the after picture.
      await page.waitForFunction(
        () => {
          const s = (window as unknown as { __openClinXrGuardSampler?: { samples: Array<{ actionTime: number | null }> } }).__openClinXrGuardSampler;
          const samples = s?.samples ?? [];
          return samples.length > 0 && samples[samples.length - 1]!.actionTime === null;
        },
        undefined,
        { timeout: 30000, polling: 150 },
      ).catch(() => undefined);
      await page.waitForTimeout(600);
      await page.screenshot({ path: pictures.after });

      const samples = await page.evaluate(() => {
        const s = (window as unknown as { __openClinXrGuardSampler?: { samples: unknown[] } }).__openClinXrGuardSampler;
        return (s?.samples ?? []) as Array<Record<string, unknown>>;
      }).catch(() => [] as Array<Record<string, unknown>>);
      const usable = samples.filter((s) => typeof s["tMs"] === "number") as unknown as Sample[];
      let measurement: Record<string, unknown> | null = null;
      let measurementFailures: string[] = [];
      if (clipName) {
        const measured = measureRegion({ region, clipName, samples: usable, bindLocals });
        measurement = measured.measurement;
        measurementFailures = measured.failures;
        if (holdActionTime === null) holdActionTime = (measurement["holdActionTime"] as number | null) ?? null;
      } else {
        measurementFailures = ["no_clip_name"];
      }
      captures.push({ region, evidence, clipDurationSeconds: duration, holdActionTime, holdOffsetMs, screen, attempts, elementAtPoint, pictures, blockers, measurement, measurementFailures });
    }
    await page.close();
  } finally {
    if (browser) await browser.close();
    await stopPortlessDevServer(server.proc);
  }

  const report = {
    schemaVersion: "openclinxr.guard-touch-capture.v2",
    scenarioId: SCENARIO_ID,
    comparator: null,
    patientCast: "default cast (Robert Hayes MPFB gown)",
    port: server.port,
    regionsReady,
    samplerMeta,
    framingMeta,
    pageErrors,
    captures,
  };
  await writeFile(path.join(opts.outDir, "capture-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  process.stdout.write(`wrote ${path.join(opts.outDir, "capture-report.json")}\n`);
  for (const c of captures) {
    const m = c.measurement as { palmSurface?: { unsigned?: number; signed?: number }; palmToPressedM?: number | null; maxWristSpeedMps?: number } | null;
    process.stdout.write(
      `region ${c.region}: clip=${String(c.evidence?.["responseClip"] ?? "none")} played=${String(c.evidence?.["clipPlayed"] ?? "none")} duration=${c.clipDurationSeconds} holdActionTime=${c.holdActionTime} palmUnsigned=${m?.palmSurface?.unsigned ?? "none"} palmSigned=${m?.palmSurface?.signed ?? "none"} palmToPressed=${m?.palmToPressedM ?? "none"} maxWristSpeed=${m?.maxWristSpeedMps ?? "none"} failures=${c.measurementFailures.join(";") || "none"} blockers=${c.blockers.join(";") || "none"}\n`,
    );
  }
  if (pageErrors.length > 0 || captures.some((c) => c.blockers.length > 0 || c.evidence?.["clipPlayed"] !== true || c.measurementFailures.length > 0)) {
    process.exitCode = 1;
  }
}

await main();
