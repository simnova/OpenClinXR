/** K1 Node-only strand-simulation cost measurement for shipped grooms and the pony candidate. */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { type Material, Matrix4, Object3D, type SkinnedMesh } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  createStrandHairCapsuleProvider,
  fitStrandHairBodyCapsules,
} from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-colliders.js";
import {
  parseStrandHair,
  type StrandHairData,
} from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-file.js";
import { StrandHairSim } from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-sim.js";
import {
  STRAND_HAIR_SIM_TOPOLOGY,
  strandHairSimLod,
  strandHairSimTopology,
} from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-sim-lod.js";

type AttachmentIndex = Record<string, { headBone: string; headLocalToBone: number[] }>;
type Fixture = { head: Matrix4; capsules: Float32Array };
type Timing = { medianMsPerFrame: number; p95MsPerFrame: number };
type Continuity = { intoL1BeyondBaselineMm: number; backToL0BeyondBaselineMm: number; maxBeyondBaselineMm: number };

const ROOT = resolve(import.meta.dirname, "../../../../../..");
const HUMANOIDS = resolve(ROOT, "apps/ui-xr/public/generated-humanoids");
const NURSE_GLB = resolve(HUMANOIDS, "mpfb-clinical-nurse-adult.glb");
const ATTACHMENTS = resolve(HUMANOIDS, "strand-hair.json");
const PONY = "/Volumes/files/openclinxr-assets/store/hair-harvest-2026-12-15/p2/groom/pony-p2-final/hair.cxrhair";
const P3_B4 = "/Volumes/files/openclinxr-assets/store/hair-harvest-2026-12-15/p3/groom/p3-b4/hair.cxrhair";
const DISPLAY_HZ = [72, 90] as const;
const SAMPLES = 120;
const WARMUP = 20;

function arrayBuffer(bytes: Buffer): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Remove texture records so the Node GLTF loader never enters browser image APIs. */
function stripTextures(glb: Buffer): ArrayBuffer {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString("utf8")) as Record<string, unknown>;
  delete json["images"];
  delete json["textures"];
  delete json["samplers"];
  const scrub = (value: unknown): void => {
    if (Array.isArray(value)) for (const item of value) scrub(item);
    else if (value !== null && typeof value === "object") {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        if (key.endsWith("Texture")) delete (value as Record<string, unknown>)[key];
        else scrub((value as Record<string, unknown>)[key]);
      }
    }
  };
  scrub(json);
  const jsonBytes = Buffer.from(JSON.stringify(json));
  const padding = (4 - jsonBytes.length % 4) % 4;
  const binaryStart = 20 + ((jsonLength + 3) & ~3);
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
  return arrayBuffer(output);
}

function materialNames(mesh: SkinnedMesh): string {
  return (Array.isArray(mesh.material) ? mesh.material : [mesh.material])
    .map((material: Material) => material.name).join(" ");
}

async function nurseFixture(): Promise<Fixture> {
  const gltf = await new GLTFLoader().parseAsync(stripTextures(readFileSync(NURSE_GLB)), "");
  const actor = gltf.scene;
  actor.updateMatrixWorld(true);
  const meshes: SkinnedMesh[] = [];
  actor.traverse((object) => {
    if ((object as SkinnedMesh).isSkinnedMesh) meshes.push(object as SkinnedMesh);
  });
  const skin = meshes.filter((mesh) => /mpfb_skin/u.test(materialNames(mesh)));
  const bindings = fitStrandHairBodyCapsules(skin);
  const attachment = (JSON.parse(readFileSync(ATTACHMENTS, "utf8")) as AttachmentIndex)
    ["mpfb-clinical-nurse-adult.glb"];
  if (!attachment || bindings.length === 0) throw new Error("nurse capsule fixture unavailable");
  const headBone = skin[0]?.skeleton.bones.find((bone) => bone.name === attachment.headBone);
  if (!headBone) throw new Error(`nurse has no ${attachment.headBone} bone`);
  const hair = new Object3D();
  hair.matrixAutoUpdate = false;
  hair.matrix.copy(new Matrix4().fromArray(attachment.headLocalToBone).transpose());
  headBone.add(hair);
  actor.updateMatrixWorld(true);
  return { head: hair.matrixWorld.clone(), capsules: createStrandHairCapsuleProvider(bindings, hair)() };
}

function percentile(samples: number[], q: number): number {
  samples.sort((a, b) => a - b);
  return samples[Math.min(samples.length - 1, Math.floor(samples.length * q))] ?? 0;
}

function measure(
  data: StrandHairData,
  tierIndex: number,
  displayHz: number,
  fixture?: Fixture,
  presenting = false,
): Timing {
  const profile = strandHairSimLod(tierIndex, data, presenting);
  if (!profile || !data.lods[tierIndex]?.physics) return { medianMsPerFrame: 0, p95MsPerFrame: 0 };
  const sim = new StrandHairSim(data, {
    gravity: data.lods[tierIndex]?.gravity ?? true,
    wind: 0,
    preload: "root-preserving",
    ...strandHairSimTopology(data),
  });
  const output = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
  const head = fixture?.head ?? new Matrix4();
  const dt = profile.cadence / displayHz;
  const run = (index: number): number => {
    const start = performance.now();
    sim.step(head, dt, index * dt, fixture?.capsules, profile.substepHz);
    sim.writeHeadLocal(output);
    return (performance.now() - start) / profile.cadence;
  };
  for (let i = 0; i < WARMUP; i++) run(i);
  const samples = Array.from({ length: SAMPLES }, (_, i) => run(WARMUP + i));
  return { medianMsPerFrame: percentile([...samples], 0.5), p95MsPerFrame: percentile(samples, 0.95) };
}

function maxJump(a: Float32Array, b: Float32Array): number {
  let max = 0;
  for (let point = 0; point < a.length / 4; point++) {
    const offset = point * 4;
    max = Math.max(max, Math.hypot(
      (a[offset] as number) - (b[offset] as number),
      (a[offset + 1] as number) - (b[offset + 1] as number),
      (a[offset + 2] as number) - (b[offset + 2] as number),
    ));
  }
  return max;
}

/** Compare each L0/L1 switch publication with the identical walk-frame pair under uninterrupted L0. */
function measureContinuity(data: StrandHairData, fixture: Fixture): Continuity {
  const make = (): StrandHairSim => new StrandHairSim(data, {
    gravity: true,
    wind: 0,
    preload: "root-preserving",
    ...strandHairSimTopology(data),
  });
  const run = (tierAt: (frame: number) => number): Map<number, Float32Array> => {
    const sim = make();
    const out = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
    const publications = new Map<number, Float32Array>();
    let accumulated = 0;
    let cadenceFrame = 0;
    let priorTier = -1;
    for (let frame = 0; frame <= 116; frame++) {
      const seconds = frame / 90;
      const head = fixture.head.clone()
        .multiply(new Matrix4().makeTranslation(seconds * 0.7, 0.02 * Math.sin(seconds * Math.PI * 4), 0))
        .multiply(new Matrix4().makeRotationY(0.35 * Math.sin(seconds * Math.PI * 2)));
      const tier = tierAt(frame);
      const changed = tier !== priorTier;
      const priorProfile = priorTier >= 0
        ? strandHairSimLod(priorTier, data) as NonNullable<ReturnType<typeof strandHairSimLod>>
        : null;
      if (changed) cadenceFrame = 0;
      const profile = strandHairSimLod(tier, data) as NonNullable<ReturnType<typeof strandHairSimLod>>;
      accumulated += 1 / 90;
      if (changed || profile.cadence === 1 || ++cadenceFrame >= profile.cadence) {
        sim.step(head, accumulated, seconds, fixture.capsules,
          changed && priorProfile ? priorProfile.substepHz : profile.substepHz);
        accumulated = 0;
        cadenceFrame = 0;
        sim.writeHeadLocal(out);
        if ([59, 60, 109, 116].includes(frame)) publications.set(frame, new Float32Array(out));
      }
      priorTier = tier;
    }
    return publications;
  };
  const switched = run((frame) => frame < 60 || frame >= 116 ? 0 : 1);
  const intoControl = run(() => 0);
  const backControl = run((frame) => frame < 60 ? 0 : 1);
  const excess = (
    treatment: Map<number, Float32Array>,
    control: Map<number, Float32Array>,
    a: number,
    b: number,
  ): number => Math.max(0,
    maxJump(treatment.get(a) as Float32Array, treatment.get(b) as Float32Array)
      - maxJump(control.get(a) as Float32Array, control.get(b) as Float32Array),
  ) * 1000;
  const intoL1BeyondBaselineMm = excess(switched, intoControl, 59, 60);
  const backToL0BeyondBaselineMm = excess(switched, backControl, 109, 116);
  return {
    intoL1BeyondBaselineMm,
    backToL0BeyondBaselineMm,
    maxBeyondBaselineMm: Math.max(intoL1BeyondBaselineMm, backToL0BeyondBaselineMm),
  };
}

async function main(): Promise<void> {
  const fixture = await nurseFixture();
  const paths = readdirSync(HUMANOIDS)
    .filter((file) => file.endsWith(".cxrhair"))
    .map((file) => resolve(HUMANOIDS, file));
  paths.push(PONY);
  paths.push(P3_B4);
  const cache = new Map<string, Record<string, Timing>>();
  const rows: Array<Record<string, unknown>> = [];
  for (const path of paths.sort()) {
    const bytes = readFileSync(path);
    const data = parseStrandHair(arrayBuffer(bytes));
    const usesCapsules = path === PONY || path === P3_B4 || basename(path) === "mpfb-clinical-nurse-adult.cxrhair";
    const cacheKey = `${createHash("sha256").update(bytes).digest("hex")}:${usesCapsules}`;
    let timings = cache.get(cacheKey);
    if (!timings) {
      timings = {};
      for (let tier = 0; tier < data.lods.length; tier++) {
        for (const hz of DISPLAY_HZ) timings[`L${tier}@${hz}`] = measure(data, tier, hz, usesCapsules ? fixture : undefined);
      }
      // L1-presenting is the near tier inside a presenting XR session: cadence 2 (45 Hz at 90 Hz).
      for (const hz of DISPLAY_HZ) {
        timings[`L1-presenting@${hz}`] = measure(data, 1, hz, usesCapsules ? fixture : undefined, true);
      }
      cache.set(cacheKey, timings);
    }
    rows.push({
      groom: path === PONY ? "pony-p2-final" : path === P3_B4 ? "p3-b4" : basename(path, ".cxrhair"),
      path,
      guides: data.guideCount,
      points: data.pointsPerGuide,
      capsules: usesCapsules ? "s1 nurse body-measure fit" : "none",
      timings,
    });
  }
  const ponyBytes = readFileSync(PONY);
  const continuity = measureContinuity(parseStrandHair(arrayBuffer(ponyBytes)), fixture);
  process.stdout.write(`${JSON.stringify({
    protocol: {
      samplesPerRequest: SAMPLES,
      warmupRequests: WARMUP,
      displayHz: DISPLAY_HZ,
      includesWriteHeadLocal: true,
      perDisplayFrame: "request cost divided by tier cadence",
      denseTopology: STRAND_HAIR_SIM_TOPOLOGY,
    },
    continuity,
    rows,
  }, null, 2)}\n`);
}

void main();
