/** Headless S1 ponytail/body-collision acceptance measurement.
 *
 * Loads the shipped MPFB nurse and the store pony groom without rendering or
 * modifying either asset. Usage:
 *   pnpm exec tsx tools/openclinxr/evidence/strand-hair-s1-body-measure.ts \
 *     --out "$OPENCLINXR_JOB_TMP/body.json"
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import {
  type Bone,
  Euler,
  type Material,
  Matrix4,
  Object3D,
  Quaternion,
  type SkinnedMesh,
  Vector3,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  createStrandHairCapsuleProvider,
  fitStrandHairBodyCapsules,
  STRAND_HAIR_CAPSULE_STRIDE,
} from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-colliders.js";
import {
  parseStrandHair,
  type StrandHairData,
  type StrandHairSkull,
} from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-file.js";
import { StrandHairSim } from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-sim.js";
import {
  STRAND_HAIR_SIM_TOPOLOGY,
  strandHairSimLod,
  strandHairSimTopology,
} from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-sim-lod.js";
import { runtimeChildPoint, sampledChildren2Percent } from "./strand-hair-s1-measure.js";

type Vec3 = [number, number, number];
type AttachmentIndex = Record<string, { headBone: string; headLocalToBone: number[] }>;

const ROOT = resolve(import.meta.dirname, "../../../../../..");
const GLB = resolve(ROOT, "apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.glb");
const INDEX = resolve(ROOT, "apps/ui-xr/public/generated-humanoids/strand-hair.json");
const PONY = "/Volumes/files/openclinxr-assets/store/hair-harvest-2026-12-15/p2/groom/pony-p2-final/hair.cxrhair";
const FPS = 60;
const MOTION_SECONDS = 8;
const REST_SECONDS = 2;
const HISTOGRAM_BIN_M = 0.0001;
const HISTOGRAM_BINS = 10_000;
const L1 = process.argv.includes("--l1");

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

function asArrayBuffer(bytes: Buffer): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Remove texture records so three's Node loader never enters browser image APIs. */
function stripTextures(glb: Buffer): ArrayBuffer {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString("utf8")) as Record<string, unknown>;
  delete json["images"];
  delete json["textures"];
  delete json["samplers"];
  const scrub = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) scrub(item);
    } else if (value !== null && typeof value === "object") {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        if (key.endsWith("Texture")) delete (value as Record<string, unknown>)[key];
        else scrub((value as Record<string, unknown>)[key]);
      }
    }
  };
  scrub(json);
  const jsonBytes = Buffer.from(JSON.stringify(json));
  const padding = (4 - jsonBytes.length % 4) % 4;
  const oldJsonPadded = (jsonLength + 3) & ~3;
  const binaryStart = 20 + oldJsonPadded;
  const binary = binaryStart + 8 <= glb.length ? glb.subarray(binaryStart) : null;
  const total = 20 + jsonBytes.length + padding + (binary?.length ?? 0);
  const output = Buffer.alloc(total);
  output.writeUInt32LE(0x46546c67, 0);
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(total, 8);
  output.writeUInt32LE(jsonBytes.length + padding, 12);
  output.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(output, 20);
  output.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + padding);
  if (binary) binary.copy(output, 20 + jsonBytes.length + padding);
  return asArrayBuffer(output);
}

function materialNames(mesh: SkinnedMesh): string {
  return (Array.isArray(mesh.material) ? mesh.material : [mesh.material])
    .map((material: Material) => material.name).join(" ");
}

class PenetrationAccumulator {
  readonly histogram = new Uint32Array(HISTOGRAM_BINS);
  observations = 0;
  inside = 0;
  maxM = 0;

  observe(depth: number): void {
    this.observations++;
    if (!(depth > 0)) return;
    this.inside++;
    if (depth > this.maxM) this.maxM = depth;
    const bin = Math.min(this.histogram.length - 1, Math.floor(depth / HISTOGRAM_BIN_M));
    this.histogram[bin] = (this.histogram[bin] as number) + 1;
  }

  summary(): { maxMm: number; p99Mm: number; shareInside: number; observations: number } {
    const target = Math.ceil(this.observations * 0.99);
    const outside = this.observations - this.inside;
    let p99 = 0;
    if (target > outside) {
      let seen = outside;
      for (let i = 0; i < this.histogram.length; i++) {
        seen += this.histogram[i] as number;
        if (seen >= target) { p99 = (i + 1) * HISTOGRAM_BIN_M; break; }
      }
    }
    return {
      maxMm: this.maxM * 1000,
      p99Mm: p99 * 1000,
      shareInside: this.observations > 0 ? this.inside / this.observations : 0,
      observations: this.observations,
    };
  }
}

function shellAt(shell: NonNullable<StrandHairSkull["shell"]>, dx: number, dy: number, dz: number): number {
  const az = Math.atan2(dx, dz);
  const el = Math.asin(Math.min(Math.max(dy, -1), 1));
  const fa = ((az + Math.PI) / (2 * Math.PI)) * shell.nAz - 0.5;
  const fe = Math.min(Math.max(((el + Math.PI / 2) / Math.PI) * shell.nEl - 0.5, 0), shell.nEl - 1);
  const fa0 = Math.floor(fa);
  const wa = fa - fa0;
  const a0 = ((fa0 % shell.nAz) + shell.nAz) % shell.nAz;
  const a1 = (a0 + 1) % shell.nAz;
  const e0 = Math.min(Math.floor(fe), shell.nEl - 2);
  const we = fe - e0;
  const k00 = shell.k[e0 * shell.nAz + a0] as number;
  const k01 = shell.k[e0 * shell.nAz + a1] as number;
  const k10 = shell.k[(e0 + 1) * shell.nAz + a0] as number;
  const k11 = shell.k[(e0 + 1) * shell.nAz + a1] as number;
  return (k00 * (1 - wa) + k01 * wa) * (1 - we) + (k10 * (1 - wa) + k11 * wa) * we;
}

function headDepth(point: Vec3, skull: StrandHairSkull | null): number {
  if (!skull) return 0;
  const dx = point[0] - skull.centre[0];
  const dy = point[1] - skull.centre[1];
  const dz = point[2] - skull.centre[2];
  const ex = dx / skull.radii[0];
  const ey = dy / skull.radii[1];
  const ez = dz / skull.radii[2];
  const ellipticalRadius = Math.hypot(ex, ey, ez);
  if (ellipticalRadius <= 1e-9) return Math.min(...skull.radii);
  const k = skull.shell ? shellAt(skull.shell, ex / ellipticalRadius, ey / ellipticalRadius, ez / ellipticalRadius) : 1;
  return ellipticalRadius < k ? Math.hypot(dx, dy, dz) * (k / ellipticalRadius - 1) : 0;
}

function capsuleDepth(point: Vec3, capsules: Float32Array): number {
  let deepest = 0;
  for (let offset = 0; offset + 6 < capsules.length; offset += STRAND_HAIR_CAPSULE_STRIDE) {
    const ax = capsules[offset] as number;
    const ay = capsules[offset + 1] as number;
    const az = capsules[offset + 2] as number;
    const abx = (capsules[offset + 3] as number) - ax;
    const aby = (capsules[offset + 4] as number) - ay;
    const abz = (capsules[offset + 5] as number) - az;
    const radius = capsules[offset + 6] as number;
    if (point[0] < Math.min(ax, ax + abx) - radius || point[0] > Math.max(ax, ax + abx) + radius
      || point[1] < Math.min(ay, ay + aby) - radius || point[1] > Math.max(ay, ay + aby) + radius
      || point[2] < Math.min(az, az + abz) - radius || point[2] > Math.max(az, az + abz) + radius) continue;
    const ab2 = abx * abx + aby * aby + abz * abz;
    const t = ab2 > 1e-12
      ? Math.max(0, Math.min(1, ((point[0] - ax) * abx + (point[1] - ay) * aby + (point[2] - az) * abz) / ab2)) : 0;
    const distance = Math.hypot(
      point[0] - ax - abx * t,
      point[1] - ay - aby * t,
      point[2] - az - abz * t,
    );
    deepest = Math.max(deepest, radius - distance);
  }
  return Math.max(deepest, 0);
}

/** CPU equivalent of the shared render/depth shader's child capsule projection,
 * weighted by the guide free parameter (H7: pinned points do not move). */
function projectBody(point: Vec3, capsules: Float32Array, free = 1): Vec3 {
  const orig: Vec3 = [point[0], point[1], point[2]];
  const p: Vec3 = [point[0], point[1], point[2]];
  for (let pass = 0; pass < 2; pass++) {
    for (let offset = 0; offset + 6 < capsules.length; offset += STRAND_HAIR_CAPSULE_STRIDE) {
      const ax = capsules[offset] as number, ay = capsules[offset + 1] as number, az = capsules[offset + 2] as number;
      const abx = (capsules[offset + 3] as number) - ax;
      const aby = (capsules[offset + 4] as number) - ay;
      const abz = (capsules[offset + 5] as number) - az;
      const radius = capsules[offset + 6] as number;
      const ab2 = abx * abx + aby * aby + abz * abz;
      const u = ab2 > 1e-12
        ? Math.max(0, Math.min(1, ((p[0] - ax) * abx + (p[1] - ay) * aby + (p[2] - az) * abz) / ab2)) : 0;
      const qx = ax + abx * u, qy = ay + aby * u, qz = az + abz * u;
      let dx = p[0] - qx, dy = p[1] - qy, dz = p[2] - qz;
      let dl = Math.hypot(dx, dy, dz);
      if (!(dl < radius)) continue;
      if (dl < 1e-8) {
        if (Math.abs(abx) < Math.abs(aby)) { dx = 0; dy = -abz; dz = aby; }
        else { dx = -abz; dy = 0; dz = abx; }
        dl = Math.hypot(dx, dy, dz) || 1;
      }
      const push = radius / dl;
      p[0] = qx + dx * push; p[1] = qy + dy * push; p[2] = qz + dz * push;
    }
  }
  let tw = Math.min(Math.max(free / 0.15, 0), 1);
  tw = tw * tw * (3 - 2 * tw);
  if (tw <= 0) return orig;
  if (tw < 1) return [0, 1, 2].map((a) => (orig[a] as number) + ((p[a] as number) - (orig[a] as number)) * tw) as Vec3;
  return p;
}

function guideFreeAt(points: Float32Array, data: StrandHairData, guide: number, s: number): number {
  const ppc = data.pointsPerGuide;
  const x = Math.min(Math.max(s, 0), 1) * (ppc - 1);
  const fi = Math.floor(x);
  const i0 = Math.min(fi, ppc - 2);
  const f = x - fi;
  const base = (guide * ppc + i0) * 4;
  return (points[base + 3] as number) * (1 - f) + (points[base + 7] as number) * f;
}

function guidePoint(points: Float32Array, index: number): Vec3 {
  const offset = index * 4;
  return [points[offset] as number, points[offset + 1] as number, points[offset + 2] as number];
}

function tailGuide(data: StrandHairData): number {
  let selected = 0;
  let lowest = Infinity;
  for (let guide = 0; guide < data.guideCount; guide++) {
    const y = data.guides[(guide * data.pointsPerGuide + data.pointsPerGuide - 1) * 4 + 1] as number;
    if (y < lowest) { lowest = y; selected = guide; }
  }
  return selected;
}

function percentile(values: number[], q: number): number {
  values.sort((a, b) => a - b);
  return values[Math.min(values.length - 1, Math.floor(values.length * q))] ?? 0;
}

async function main(): Promise<void> {
  const ponyBytes = readFileSync(PONY);
  const data = parseStrandHair(asArrayBuffer(ponyBytes));
  const l1Profile = strandHairSimLod(1, data);
  const gltf = await new GLTFLoader().parseAsync(stripTextures(readFileSync(GLB)), "");
  const actor = gltf.scene;
  actor.updateMatrixWorld(true);
  const skinned: SkinnedMesh[] = [];
  actor.traverse((object) => { if ((object as SkinnedMesh).isSkinnedMesh) skinned.push(object as SkinnedMesh); });
  const skin = skinned.filter((mesh) => /mpfb_skin/u.test(materialNames(mesh)));
  const index = JSON.parse(readFileSync(INDEX, "utf8")) as AttachmentIndex;
  const attachment = index["mpfb-clinical-nurse-adult.glb"];
  if (!attachment) throw new Error("shipped nurse missing from strand-hair.json");
  const head = skin[0]?.skeleton.bones.find((bone) => bone.name === attachment.headBone);
  if (!head) throw new Error(`nurse has no ${attachment.headBone} bone`);
  const bindings = fitStrandHairBodyCapsules(skin);
  if (bindings.length === 0) throw new Error("nurse produced no skin-derived body capsules");
  if (process.argv.includes("--fit-only")) {
    const json = `${JSON.stringify({ capsules: bindings.map((binding) => ({ names: binding.names, radiusM: binding.radius })) }, null, 2)}\n`;
    const output = arg("--out");
    if (output) writeFileSync(output, json); else process.stdout.write(json);
    return;
  }
  const hairObject = new Object3D();
  hairObject.matrixAutoUpdate = false;
  hairObject.matrix.copy(new Matrix4().fromArray(attachment.headLocalToBone).transpose());
  head.add(hairObject);
  actor.updateMatrixWorld(true);
  const provideSurfaceCapsules = createStrandHairCapsuleProvider(bindings, hairObject);
  const childClearance = data.frizz * 2 * Math.sqrt(3) + data.baseWidth;
  const provideCollisionCapsules = createStrandHairCapsuleProvider(bindings, hairObject, childClearance);

  const bones = skin[0]?.skeleton.bones ?? [];
  const byName = (name: string): Bone | undefined => bones.find((bone) => bone.name === name);
  const chest = byName("spine05") ?? byName("spine04") ?? byName("spine03");
  const neck = byName("neck01");
  const baseActorPosition = actor.position.clone();
  const baseQuaternions = new Map<Bone, Quaternion>();
  for (const bone of [chest, neck, head]) if (bone) baseQuaternions.set(bone, bone.quaternion.clone());
  const delta = new Quaternion();
  const euler = new Euler();
  const setDelta = (bone: Bone | undefined, x: number, y: number): void => {
    if (!bone) return;
    delta.setFromEuler(euler.set(x, y, 0, "YXZ"));
    bone.quaternion.copy(baseQuaternions.get(bone) as Quaternion).multiply(delta);
  };
  const applyPose = (seconds: number): void => {
    const moving = seconds < MOTION_SECONDS;
    const motionTime = moving ? seconds : MOTION_SECONDS;
    actor.position.copy(baseActorPosition);
    actor.position.x += 1.3 * motionTime;
    if (moving) actor.position.y += 0.03 * Math.sin(2 * Math.PI * 2 * seconds);
    const phase = moving ? Math.sin(2 * Math.PI * seconds) : 0;
    setDelta(chest, 0, -phase * 6 * Math.PI / 180);
    setDelta(neck, 0, phase * 6 * Math.PI / 180);
    setDelta(head, moving ? Math.cos(2 * Math.PI * seconds) * 25 * Math.PI / 180 : 0,
      moving ? phase * 70 * Math.PI / 180 : 0);
    actor.updateMatrixWorld(true);
  };

  const childSample = sampledChildren2Percent(data);
  const selectedTail = tailGuide(data);
  let simulatedGuidePoints = 0;
  for (let i = 0; i < data.guideCount * data.pointsPerGuide; i++) {
    if ((data.guides[i * 4 + 3] as number) > 0) simulatedGuidePoints++;
  }
  const frameLimit = Math.max(1, Number(arg("--frames") ?? (MOTION_SECONDS + REST_SECONDS) * FPS));
  const timingSteps = Math.max(0, Number(arg("--timing-steps") ?? 600));
  const run = (bodyCollision: boolean) => {
    applyPose(0);
    const sim = new StrandHairSim(data, {
      gravity: true,
      wind: 0,
      preload: "root-preserving",
      ...(L1 ? strandHairSimTopology(data) : {}),
    });
    const points = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
    const combined = new PenetrationAccumulator();
    const body = new PenetrationAccumulator();
    const headMetric = new PenetrationAccumulator();
    const tailWorld = new Vector3();
    const tailSamples: Vector3[] = [];
    const tailLocalSamples: Vector3[] = [];
    let previousTail: Vector3 | null = null;
    let finalTailSpeed = Infinity;
    for (let frame = 0; frame < frameLimit; frame++) {
      const seconds = frame / FPS;
      applyPose(seconds);
      const capsules = provideSurfaceCapsules();
      const collisionCapsules = bodyCollision ? provideCollisionCapsules() : undefined;
      if (!L1 || (frame + 1) % (l1Profile?.cadence ?? 1) === 0) {
        const cadence = L1 ? (l1Profile?.cadence ?? 1) : 1;
        sim.step(
          hairObject.matrixWorld,
          cadence / FPS,
          seconds,
          collisionCapsules,
          L1 ? (l1Profile?.substepHz ?? 180) : 180,
        );
      }
      sim.writeHeadLocal(points);
      for (let i = 0; i < data.guideCount * data.pointsPerGuide; i++) {
        // w=0 anchors are fixed skin attachments, not simulated free points.
        if ((data.guides[i * 4 + 3] as number) <= 0) continue;
        const reconstructed = guidePoint(points, i);
        // The shared render/depth shader projects source guides as well as reconstructed children.
        const p = bodyCollision && collisionCapsules
          ? projectBody(reconstructed, collisionCapsules, points[i * 4 + 3] as number) : reconstructed;
        const bodyD = capsuleDepth(p, capsules);
        const headD = headDepth(p, data.skull);
        body.observe(bodyD);
        headMetric.observe(headD);
        combined.observe(Math.max(bodyD, headD));
      }
      for (const child of childSample) {
        // t=0 is the child interpolation of those same fixed roots.
        for (let segment = 1; segment <= 31; segment++) {
          const reconstructed = runtimeChildPoint(data, points, child, segment / 31);
          const cs = (segment / 31) * (data.childLengthScale[child] as number);
          const cw0 = data.childW0[child] as number, cw1 = data.childW1[child] as number;
          const childFree = cw0 * guideFreeAt(points, data, data.childG0[child] as number, cs)
            + cw1 * guideFreeAt(points, data, data.childG1[child] as number, cs)
            + (1 - cw0 - cw1) * guideFreeAt(points, data, data.childG2[child] as number, cs);
          const p = bodyCollision && collisionCapsules ? projectBody(reconstructed, collisionCapsules, childFree) : reconstructed;
          const bodyD = capsuleDepth(p, capsules);
          const headD = headDepth(p, data.skull);
          body.observe(bodyD);
          headMetric.observe(headD);
          combined.observe(Math.max(bodyD, headD));
        }
      }
      const tip = guidePoint(points, selectedTail * data.pointsPerGuide + data.pointsPerGuide - 1);
      tailWorld.set(tip[0], tip[1], tip[2]).applyMatrix4(hairObject.matrixWorld);
      if (seconds < MOTION_SECONDS) {
        tailSamples.push(tailWorld.clone());
        tailLocalSamples.push(new Vector3(tip[0], tip[1], tip[2]));
      }
      if (previousTail && frame === frameLimit - 1) {
        finalTailSpeed = tailWorld.distanceTo(previousTail) * FPS;
      }
      previousTail = tailWorld.clone();
    }
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const sample of tailSamples) { min.min(sample); max.max(sample); }
    const localMin = new Vector3(Infinity, Infinity, Infinity);
    const localMax = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const sample of tailLocalSamples) { localMin.min(sample); localMax.max(sample); }
    const stepTimes: number[] = [];
    for (let i = 0; i < timingSteps; i++) {
      const start = performance.now();
      const cadence = L1 ? (l1Profile?.cadence ?? 1) : 1;
      sim.step(hairObject.matrixWorld, cadence / FPS, (MOTION_SECONDS + REST_SECONDS) + i * cadence / FPS,
        bodyCollision ? provideCollisionCapsules() : undefined,
        L1 ? (l1Profile?.substepHz ?? 180) : 180);
      stepTimes.push((performance.now() - start) / cadence);
    }
    return {
      combined: combined.summary(),
      body: body.summary(),
      head: headMetric.summary(),
      tailTipWorldExcursionM: max.clone().sub(min).length(),
      tailTipExcursionM: localMax.clone().sub(localMin).length(),
      tailTipSpeedAfter2sMps: finalTailSpeed,
      medianStepMs600: percentile(stepTimes, 0.5),
    };
  };

  const baseline = run(false);
  const after = run(true);
  const result = {
    protocol: {
      fps: FPS,
      motionSeconds: MOTION_SECONDS,
      restSeconds: REST_SECONDS,
      walkMps: 1.3,
      bobM: 0.03,
      bobHz: 2,
      headYawDeg: 70,
      headPitchDeg: 25,
      counterRotationDeg: 6,
      totalGuidePointsPerFrame: data.guideCount * data.pointsPerGuide,
      simulatedGuidePointsPerFrame: simulatedGuidePoints,
      sampledChildren: childSample.length,
      childPointsPerFrame: childSample.length * 31,
      p99HistogramResolutionMm: HISTOGRAM_BIN_M * 1000,
      measuredFrames: frameLimit,
      timingSteps,
      l1: L1,
      l1Profile: L1 ? l1Profile : null,
      topology: L1 ? STRAND_HAIR_SIM_TOPOLOGY : null,
    },
    inputs: { pony: PONY, rig: GLB },
    capsules: bindings.map((binding) => ({ names: binding.names, radiusM: binding.radius })),
    baseline,
    after,
    medianStepMs600: { before: baseline.medianStepMs600, after: after.medianStepMs600 },
  };
  const json = `${JSON.stringify(result, null, 2)}\n`;
  const output = arg("--out");
  if (output) writeFileSync(output, json);
  else process.stdout.write(json);
}

void main();
