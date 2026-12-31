/**
 * guard-clip-lying-pose.ts — the lying torso the guard clips are played on, measured with
 * the app's own pose code: load the patient, plant it supine on the ED stretcher at the
 * encounter framing scale and descriptor incline, hold one frame, and read back the spine
 * bone locals. The recipe solves the hand contact against this bent torso (the pose the
 * clip is played in), so the surface the hand rests on is the surface in bed, not the
 * standing bind surface.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ENVIRONMENT_SHELL_DESCRIPTORS } from "@openclinxr/asset-registry";
import { applyAndPlantSupineOnDeck, applySupinePoseHoldingIncline } from "@openclinxr/xr-pose";
import { buildPatientStretcher, STRETCHER_DECK_TOP_METERS } from "@openclinxr/xr-station";
import { Group } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Quat } from "./guard-clip-geometry.js";

/** Spine chain above the pelvis: the bones the supine plant bends relative to bind. */
const SPINE_BONES = ["spine05", "spine04", "spine03", "spine02", "spine01"] as const;

/** Encounter actor framing scale every app humanoid is placed at (xr-scene framing). */
const ACTOR_SLOT_SCALE = 0.82;

type GltfJson = {
  buffers?: Array<{ uri?: string; byteLength: number }>;
  materials?: Array<Record<string, unknown> & { pbrMetallicRoughness?: Record<string, unknown> }>;
  images?: unknown[];
  textures?: unknown[];
};

/** Load the shipped GLB without textures (skinning and the plant never read them). */
async function loadPatientScene(glbPath: string): Promise<Group> {
  const bytes = readFileSync(glbPath);
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString()) as GltfJson;
  const binLength = bytes.readUInt32LE(20 + jsonLength);
  const bin = bytes.subarray(28 + jsonLength, 28 + jsonLength + binLength);
  for (const buffer of json.buffers ?? []) {
    buffer.uri = `data:application/octet-stream;base64,${Buffer.from(bin).toString("base64")}`;
  }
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
  return gltf.scene as Group;
}

/**
 * Spine locals of the patient planted supine on the ED stretcher (descriptor incline),
 * at the encounter framing scale — the torso bend the guard clips are played on.
 */
export async function lyingSpineLocals(glbPath: string): Promise<Map<string, Quat>> {
  const scene = await loadPatientScene(glbPath);
  const parent = new Group();
  parent.scale.setScalar(ACTOR_SLOT_SCALE);
  parent.add(scene);
  // The app plants the humanoid with its LOD tier copies attached, and the articulated
  // descent's support gaps sample every tier's skin — attach the shipped tiers when
  // present so the descent landscape matches the app's.
  const stem = basename(glbPath).replace(/\.glb$/u, "");
  for (const tier of ["approach", "room"] as const) {
    const tierPath = join(dirname(glbPath), "lod", stem, "tiers", `${tier}.glb`);
    if (existsSync(tierPath)) parent.add(await loadPatientScene(tierPath));
  }
  const edSlot = ENVIRONMENT_SHELL_DESCRIPTORS["ed_exam_bay_v1"]?.fixtureSlots?.find((slot) => slot.slotId === "stretcher");
  if (!edSlot) throw new Error("guard-clip-lying-pose: ED exam bay descriptor carries no stretcher slot — refusing to guess the played pose");
  const bedPosition = { x: edSlot.position.x, z: edSlot.position.z };
  const bed = buildPatientStretcher({
    slotId: "patient",
    position: { x: bedPosition.x, y: 0, z: bedPosition.z },
    trimColor: 0,
    inclineDegrees: edSlot.inclineDegrees ?? 0,
  });
  const stage = new Group();
  stage.add(parent, bed);
  stage.updateMatrixWorld(true);
  applyAndPlantSupineOnDeck(scene, {
    stretcher: bed,
    deckTopWorldY: STRETCHER_DECK_TOP_METERS,
    deckCenter: bedPosition,
  });
  applySupinePoseHoldingIncline(scene);
  scene.updateMatrixWorld(true);
  const out = new Map<string, Quat>();
  for (const name of SPINE_BONES) {
    const bone = scene.getObjectByName(name);
    if (!bone) throw new Error(`guard-clip-lying-pose: planted rig carries no "${name}" bone — refusing to solve against a guessed torso`);
    out.set(name, { x: bone.quaternion.x, y: bone.quaternion.y, z: bone.quaternion.z, w: bone.quaternion.w });
  }
  return out;
}
