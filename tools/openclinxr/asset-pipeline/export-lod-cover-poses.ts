/**
 * Export the bone poses the runtime plays on every body-LOD cast stem, for the LOD station's cloth-cover pass.
 *
 *   pnpm lod:cover-poses
 *
 * Writes packages/openclinxr/stations/humanoid-lod/room/cast-poses.fixture.json: per stem, per pose, the local
 * rotation of every joint that differs from the GLB rest. Poses mirror the frame loop: each clip the GLB ships, sampled
 * at three times, with the clinical idle posture pass applied after the mixer; the seated posture; and the supine plant
 * on an inclined stretcher. The station skins the body and garments with these rotations, so a pose added to the
 * runtime is missed until this script is re-run.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyAndPlantSupineOnDeck,
  applyGeneratedHumanoidClinicalIdlePosture,
  applyPosturePose,
} from "@openclinxr/xr-pose";
import { buildPatientStretcher } from "@openclinxr/xr-station";
import { AnimationMixer, type Bone, Group, type Object3D, type SkinnedMesh } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const REPO = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const HUMANOIDS = join(REPO, "apps/ui-xr/public/generated-humanoids");
const OUT = join(REPO, "packages/openclinxr/stations/humanoid-lod/room/cast-poses.fixture.json");
const SAMPLES = 3;
const DIGITS = 5;

async function load(file: string): Promise<{ scene: Group; clips: import("three").AnimationClip[] }> {
  const bytes = readFileSync(file);
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString());
  const binLength = bytes.readUInt32LE(20 + jsonLength);
  json.buffers[0].uri = `data:application/octet-stream;base64,${bytes.subarray(28 + jsonLength, 28 + jsonLength + binLength).toString("base64")}`;
  for (const material of json.materials ?? []) {
    delete material.normalTexture; delete material.occlusionTexture; delete material.emissiveTexture;
    delete material.pbrMetallicRoughness?.baseColorTexture;
    delete material.pbrMetallicRoughness?.metallicRoughnessTexture;
  }
  json.images = []; json.textures = [];
  const platform = globalThis as unknown as { ProgressEvent?: typeof Event };
  if (!platform.ProgressEvent) platform.ProgressEvent = class extends Event {};
  const gltf = await new GLTFLoader().parseAsync(JSON.stringify(json), "");
  return { scene: gltf.scene, clips: gltf.animations };
}

function joints(root: Object3D): Bone[] {
  const out = new Set<Bone>();
  root.traverse((object) => {
    const skinned = object as SkinnedMesh;
    if (skinned.isSkinnedMesh) for (const bone of skinned.skeleton.bones) out.add(bone);
  });
  return [...out];
}

type Pose = Record<string, [number, number, number, number]>;

function snapshot(bones: Bone[], rest: Map<string, number[]>): Pose {
  const pose: Pose = {};
  for (const bone of bones) {
    const q = bone.quaternion.toArray() as [number, number, number, number];
    const base = rest.get(bone.name) ?? [0, 0, 0, 1];
    if (Math.abs(q.reduce((sum, v, i) => sum + v * (base[i] ?? 0), 0)) > 1 - 1e-9) continue;
    pose[bone.name] = q.map((v) => Number(v.toFixed(DIGITS))) as Pose[string];
  }
  return pose;
}

async function stemPoses(stem: string): Promise<Record<string, Pose>> {
  const file = join(HUMANOIDS, `${stem}.glb`);
  const poses: Record<string, Pose> = {};
  const fresh = async () => {
    const { scene, clips } = await load(file);
    const bones = joints(scene);
    const rest = new Map(bones.map((bone) => [bone.name, bone.quaternion.toArray()]));
    return { scene, clips, bones, rest };
  };
  const clipRig = await fresh();
  const restLocal = new Map(clipRig.bones.map((bone) => [bone, [bone.position.clone(), bone.quaternion.clone(), bone.scale.clone()] as const]));
  for (const clip of clipRig.clips) {
    for (let k = 0; k < SAMPLES; k++) {
      for (const [bone, [position, quaternion, scale]] of restLocal) {
        bone.position.copy(position); bone.quaternion.copy(quaternion); bone.scale.copy(scale);
      }
      const mixer = new AnimationMixer(clipRig.scene);
      mixer.clipAction(clip).play();
      mixer.setTime(clip.duration * k / (SAMPLES - 1));
      applyGeneratedHumanoidClinicalIdlePosture(clipRig.scene);
      poses[`${clip.name}@${k}`] = snapshot(clipRig.bones, clipRig.rest);
      mixer.stopAllAction(); mixer.uncacheRoot(clipRig.scene);
    }
  }
  {
    const { scene, bones, rest } = await fresh();
    applyPosturePose(scene, "seated");
    applyGeneratedHumanoidClinicalIdlePosture(scene);
    poses["seated"] = snapshot(bones, rest);
  }
  {
    const { scene, bones, rest } = await fresh();
    const bed = buildPatientStretcher({ slotId: "patient", position: { x: 0, y: 0, z: 0 }, trimColor: 0, inclineDegrees: 30 });
    const parent = new Group(); parent.add(bed, scene); parent.updateMatrixWorld(true);
    applyAndPlantSupineOnDeck(scene, { stretcher: bed, deckTopWorldY: 0.55, deckCenter: { x: 0, z: 0 } });
    poses["supine"] = snapshot(bones, rest);
  }
  return poses;
}

const stems: string[] = JSON.parse(readFileSync(join(HUMANOIDS, "lod/index.json"), "utf8")).stems;
const fixture: { generatedBy: string; stems: Record<string, Record<string, Pose>> } = {
  generatedBy: "pnpm lod:cover-poses",
  stems: {},
};
for (const stem of stems) {
  fixture.stems[stem] = await stemPoses(stem);
  console.log(`${stem}: ${Object.keys(fixture.stems[stem] ?? {}).join(", ")}`);
}
writeFileSync(OUT, `${JSON.stringify(fixture)}\n`);
console.log(`wrote ${OUT}`);
