/**
 * GUARD3: a guard clip played on the patient lying in bed (real supine plant from
 * @openclinxr/xr-pose, real response overlay from xr-humanoid-animation) must rest the
 * hand on the clothed torso — palm centre and index/middle/ring fingertips within
 * 0.03 m of the posed gown+torso surface, none deeper than 0.01 m, palm within
 * 0.05 m of the pressed surface point — with no wrist jump at the first frame and an
 * exact return to the planted lying arm after the clip. The shipped GLB is loaded
 * with textures stripped (skinning never reads them) together with its LOD tiers,
 * mirroring the app plant whose descent samples every tier's skin.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { playManifestMotionClip } from "@openclinxr/xr-humanoid-animation/manifest-motion-clip-playback";
import {
  applyAndPlantSupineOnDeck,
  applySupinePoseHoldingIncline,
  holdSupinePlantFrame,
  reapplySupineHeadToStoredPillow,
} from "@openclinxr/xr-pose";
import { buildPatientStretcher, STRETCHER_DECK_TOP_METERS } from "@openclinxr/xr-station";
import { AnimationMixer, Group, LoopOnce, type Object3D, Vector3, type SkinnedMesh, type AnimationClip } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { describe, expect, it } from "vitest";

const GLB_PATH = fileURLToPath(new URL("../../public/generated-humanoids/mpfb-gown-ed-robert-hayes.glb", import.meta.url));
const STRETCHER_INCLINE_DEG = 30;
const ACTOR_SLOT_SCALE = 0.82;
const REGION_CENTRES: Record<string, { x: number; y: number; side: "R" | "L" }> = {
  chest_R: { x: -0.12, y: 1.28, side: "R" },
  abdomen_rlq: { x: -0.1, y: 0.92, side: "R" },
};
const CLIP_FOR_REGION: Record<string, string> = {
  chest_R: "openclinxr_role_patient_guard_withdraw_chest_r",
  abdomen_rlq: "openclinxr_role_patient_guard_withdraw_rlq",
};

type GltfJson = {
  buffers?: Array<{ uri?: string; byteLength: number }>;
  materials?: Array<Record<string, unknown> & { pbrMetallicRoughness?: Record<string, unknown> }>;
  images?: unknown[];
  textures?: unknown[];
};

async function loadGlb(path: string): Promise<{ scene: Group; clips: AnimationClip[] }> {
  const bytes = readFileSync(path);
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString()) as GltfJson;
  const binLength = bytes.readUInt32LE(20 + jsonLength);
  const bin = bytes.subarray(28 + jsonLength, 28 + jsonLength + binLength);
  for (const buffer of json.buffers ?? []) buffer.uri = `data:application/octet-stream;base64,${Buffer.from(bin).toString("base64")}`;
  for (const material of json.materials ?? []) {
    delete material["normalTexture"];
    delete material["occlusionTexture"];
    delete material["emissiveTexture"];
    if (material.pbrMetallicRoughness) {
      delete material.pbrMetallicRoughness["baseColorTexture"];
      delete material.pbrMetallicRoughness["metallicRoughnessTexture"];
    }
  }
  json.images = [];
  json.textures = [];
  const platform = globalThis as unknown as { ProgressEvent?: typeof Event };
  if (!platform.ProgressEvent) platform.ProgressEvent = class extends Event {};
  const gltf = await new GLTFLoader().parseAsync(JSON.stringify(json), "");
  return { scene: gltf.scene as Group, clips: gltf.animations };
}

type Tv = { x: number; y: number; z: number };

function closestOnTriangle(p: Tv, a: Tv, b: Tv, c: Tv): Tv {
  const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const ac = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
  const ap = { x: p.x - a.x, y: p.y - a.y, z: p.z - a.z };
  const d1 = ab.x * ap.x + ab.y * ap.y + ab.z * ap.z;
  const d2 = ac.x * ap.x + ac.y * ap.y + ac.z * ap.z;
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = { x: p.x - b.x, y: p.y - b.y, z: p.z - b.z };
  const d3 = ab.x * bp.x + ab.y * bp.y + ab.z * bp.z;
  const d4 = ac.x * bp.x + ac.y * bp.y + ac.z * bp.z;
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return { x: a.x + v * ab.x, y: a.y + v * ab.y, z: a.z + v * ab.z };
  }
  const cp = { x: p.x - c.x, y: p.y - c.y, z: p.z - c.z };
  const d5 = ab.x * cp.x + ab.y * cp.y + ab.z * cp.z;
  const d6 = ac.x * cp.x + ac.y * cp.y + ac.z * cp.z;
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return { x: a.x + w * ac.x, y: a.y + w * ac.y, z: a.z + w * ac.z };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return { x: b.x + w * (c.x - b.x), y: b.y + w * (c.y - b.y), z: b.z + w * (c.z - b.z) };
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return { x: a.x + ab.x * v + ac.x * w, y: a.y + ab.y * v + ac.y * w, z: a.z + ab.z * v + ac.z * w };
}

function armChainNames(side: "R" | "L"): string[] {
  const names = [`clavicle${side}`, `shoulder01${side}`, `upperarm01${side}`, `upperarm02${side}`, `lowerarm01${side}`, `lowerarm02${side}`, `wrist${side}`, `metacarpal1${side}`, `metacarpal2${side}`, `metacarpal3${side}`, `metacarpal4${side}`];
  for (let f = 1; f <= 5; f += 1) for (let j = 1; j <= 3; j += 1) names.push(`finger${f}-${j}${side}`);
  return names;
}

describe("supine guard clip rests the hand on the body in bed", () => {
  for (const region of ["chest_R", "abdomen_rlq"] as const) {
    it(`${region}: palm and fingertips rest on the clothed surface, then the lying arm returns`, async () => {
      const { scene: root, clips } = await loadGlb(GLB_PATH);
      root.userData.openClinXrActorPosture = "supine";
      const parent = new Group();
      parent.scale.setScalar(ACTOR_SLOT_SCALE);
      parent.add(root);
      const stem = GLB_PATH.split("/").pop()!.replace(/\.glb$/u, "");
      for (const tier of ["approach", "room"] as const) {
        const tierPath = join(dirname(GLB_PATH), "lod", stem, "tiers", `${tier}.glb`);
        if (existsSync(tierPath)) parent.add((await loadGlb(tierPath)).scene);
      }
      const bed = buildPatientStretcher({ slotId: "patient", position: { x: 0, y: 0, z: 0 }, trimColor: 0, inclineDegrees: STRETCHER_INCLINE_DEG });
      const stage = new Group();
      stage.add(parent, bed);
      stage.updateMatrixWorld(true);
      applyAndPlantSupineOnDeck(root, {
        stretcher: bed,
        deckTopWorldY: STRETCHER_DECK_TOP_METERS,
        deckCenter: { x: 0, z: 0 },
      });
      const base = { x: root.position.x, y: root.position.y, z: root.position.z, scaleX: root.scale.x, scaleY: root.scale.y, scaleZ: root.scale.z };
      const frame = (): void => {
        applySupinePoseHoldingIncline(root);
        holdSupinePlantFrame(root, base, 0);
        reapplySupineHeadToStoredPillow(root);
        root.updateMatrixWorld(true);
      };
      frame();

      const boneByName = (name: string): Object3D => {
        const o = root.getObjectByName(name);
        expect(o, `rig carries ${name}`).toBeDefined();
        return o!;
      };
      const worldOf = (name: string): Tv => {
        const v = boneByName(name).getWorldPosition(new Vector3());
        return { x: v.x, y: v.y, z: v.z };
      };
      const side = REGION_CENTRES[region]!.side;
      const plantedQuats = new Map(armChainNames(side).map((name) => [name, boneByName(name).quaternion.clone()] as const));
      const plantedWrist = worldOf(`wrist${side}`);

      // Torso surface: full-tier body + gown meshes, arm-weighted vertices excluded.
      const armBones = new Set<string>();
      for (const s of ["L", "R"]) boneByName(`shoulder01${s}`).traverse((o) => { if (o.name) armBones.add(o.name); });
      const torsoMeshes: SkinnedMesh[] = [];
      root.traverse((o) => {
        const m = o as SkinnedMesh;
        if (m.isSkinnedMesh && /mpfb.*body|reference_body|real_garment|hospital_gown/iu.test(m.name)) torsoMeshes.push(m);
      });
      expect(torsoMeshes.length).toBeGreaterThan(0);
      const lanes = ["getX", "getY", "getZ", "getW"] as const;
      const kept: { mesh: SkinnedMesh; index: number; bind: Tv }[] = [];
      const keptPosByMesh = new Map<SkinnedMesh, Map<number, number>>();
      for (const mesh of torsoMeshes) {
        keptPosByMesh.set(mesh, new Map());
        const pos = mesh.geometry.getAttribute("position");
        const idx = mesh.geometry.getAttribute("skinIndex");
        const wgt = mesh.geometry.getAttribute("skinWeight");
        const bonesArr = mesh.skeleton.bones;
        for (let i = 0; i < pos.count; i += 1) {
          let armW = 0;
          for (const lane of lanes) {
            const bn = bonesArr[Math.round(idx[lane](i))]?.name ?? "";
            if (armBones.has(bn)) armW += wgt[lane](i);
          }
          if (armW >= 0.3) continue;
          keptPosByMesh.get(mesh)!.set(i, kept.length);
          kept.push({ mesh, index: i, bind: { x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i) } });
        }
      }
      const axisPoint = (p: Tv): Tv => {
        const a = worldOf("spine05");
        const b = worldOf("spine01");
        const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
        const len2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z || 1;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y + (p.z - a.z) * ab.z) / len2));
        return { x: a.x + ab.x * t, y: a.y + ab.y * t, z: a.z + ab.z * t };
      };
      const signedDistance = (point: Tv): { unsigned: number; signed: number } => {
        root.updateMatrixWorld(true);
        for (const m of torsoMeshes) m.skeleton?.update();
        const posed = kept.map((v) => {
          const p = v.mesh.getVertexPosition(v.index, new Vector3()).applyMatrix4(v.mesh.matrixWorld);
          return { x: p.x, y: p.y, z: p.z };
        });
        let bestD2 = Infinity;
        let bestSigned = 0;
        const tmp = new Vector3();
        for (const mesh of torsoMeshes) {
          const indexAttr = mesh.geometry.index;
          if (!indexAttr) continue;
          const arr = indexAttr.array;
          const remap = keptPosByMesh.get(mesh)!;
          const posedOf = (vi: number): Tv | undefined => {
            const at = remap.get(vi);
            return at === undefined ? undefined : posed[at];
          };
          for (let t = 0; t + 2 < arr.length; t += 3) {
            const a = posedOf(arr[t]!);
            const b = posedOf(arr[t + 1]!);
            const c = posedOf(arr[t + 2]!);
            if (!a || !b || !c) continue;
            const cp = closestOnTriangle(point, a, b, c);
            const dx = point.x - cp.x; const dy = point.y - cp.y; const dz = point.z - cp.z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= bestD2) continue;
            let fnx = (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y);
            let fny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
            let fnz = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
            const fl = Math.hypot(fnx, fny, fnz) || 1;
            fnx /= fl; fny /= fl; fnz /= fl;
            const axis = axisPoint(cp);
            if (fnx * (cp.x - axis.x) + fny * (cp.y - axis.y) + fnz * (cp.z - axis.z) < 0) { fnx = -fnx; fny = -fny; fnz = -fnz; }
            bestD2 = d2;
            bestSigned = dx * fnx + dy * fny + dz * fnz;
          }
        }
        return { unsigned: Math.sqrt(bestD2), signed: bestSigned };
      };
      const pressedPosed = (): Tv => {
        const centre = REGION_CENTRES[region]!;
        let best = -1;
        let bestScore = Infinity;
        kept.forEach((v, vi) => {
          const dxy = Math.hypot(v.bind.x - centre.x, v.bind.y - centre.y);
          if (dxy > 0.06) return;
          const score = dxy - v.bind.z * 0.01;
          if (score < bestScore) { bestScore = score; best = vi; }
        });
        expect(best, "pressed torso vertex exists").toBeGreaterThanOrEqual(0);
        const vert = kept[best]!;
        const p = vert.mesh.getVertexPosition(vert.index, new Vector3()).applyMatrix4(vert.mesh.matrixWorld);
        return { x: p.x, y: p.y, z: p.z };
      };

      const responseClip = clips.find((c) => c.name === CLIP_FOR_REGION[region]);
      expect(responseClip, `${CLIP_FOR_REGION[region]} in shipped GLB`).toBeDefined();
      const mixer = new AnimationMixer(root);
      playManifestMotionClip({ mixer, manifestAddress: { clipId: responseClip!.name }, clips: [responseClip!], overlayRoot: root });
      const action = mixer.existingAction(responseClip!)!;
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;

      const holdTarget = 0.56 * (responseClip!.duration - 0.3);
      let holdMeasured = false;
      let firstFrameWrist: Tv | null = null;
      const stepSeconds = 1 / 60;
      for (let frameIndex = 0; frameIndex < 400 && action.time < responseClip!.duration + 0.6; frameIndex += 1) {
        mixer.update(stepSeconds);
        frame();
        if (frameIndex === 0) firstFrameWrist = worldOf(`wrist${side}`);
        if (!holdMeasured && action.time >= holdTarget) {
          holdMeasured = true;
          const wrist = worldOf(`wrist${side}`);
          const bases = [2, 3, 4].map((f) => worldOf(`finger${f}-1${side}`));
          const palmCentre: Tv = {
            x: (wrist.x + bases[0]!.x + bases[1]!.x + bases[2]!.x) / 4,
            y: (wrist.y + bases[0]!.y + bases[1]!.y + bases[2]!.y) / 4,
            z: (wrist.z + bases[0]!.z + bases[1]!.z + bases[2]!.z) / 4,
          };
          const palmDist = signedDistance(palmCentre);
          expect(palmDist.unsigned, "palm centre unsigned distance to clothed surface").toBeLessThanOrEqual(0.03);
          expect(palmDist.signed, "palm centre signed distance (negative = inside)").toBeGreaterThanOrEqual(-0.01);
          for (const f of [2, 3, 4]) {
            const tipDist = signedDistance(worldOf(`finger${f}-3${side}`));
            expect(tipDist.unsigned, `finger${f} fingertip unsigned distance`).toBeLessThanOrEqual(0.03);
            expect(tipDist.signed, `finger${f} fingertip signed distance`).toBeGreaterThanOrEqual(-0.01);
          }
          const pressed = pressedPosed();
          const palmToPressed = Math.hypot(palmCentre.x - pressed.x, palmCentre.y - pressed.y, palmCentre.z - pressed.z);
          expect(palmToPressed, "palm centre to pressed surface point").toBeLessThanOrEqual(0.05);
        }
        if (action.time >= responseClip!.duration) mixer.existingAction(responseClip!)?.fadeOut(0.12);
      }
      expect(holdMeasured, "an action-time hold sample was measured").toBe(true);
      expect(firstFrameWrist).not.toBeNull();
      const jump = Math.hypot(
        firstFrameWrist!.x - plantedWrist.x,
        firstFrameWrist!.y - plantedWrist.y,
        firstFrameWrist!.z - plantedWrist.z,
      );
      expect(jump, "first-frame wrist travel from the lying arm (3 m/s at 60 fps = 0.05 m)").toBeLessThanOrEqual(0.05);

      mixer.update(0.3);
      frame();
      frame();
      for (const [name, planted] of plantedQuats) {
        const angle = boneByName(name).quaternion.angleTo(planted);
        expect(angle, `${name} returns to the planted lying rotation`).toBeLessThan(0.01);
      }
    }, 180_000);
  }
});
