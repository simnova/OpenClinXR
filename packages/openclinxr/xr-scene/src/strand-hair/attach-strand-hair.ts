/** Replace an actor's card hair with strands on hosts that can draw them. */

import { type Camera, type Color, type Material, Matrix4, type Object3D, type Scene, type SkinnedMesh, Vector3, type WebGLRenderer } from "three";
import {
  resolveFibreMaterial,
  resolveFibreMaterialFromPigment,
  validateHairPigment,
  type FibreMaterialRecord,
  type HairPigmentRecord,
} from "./fibre-material.js";
import { createStrandHair, type AdvancedEnvData, type StrandHair, type StrandHairShading } from "./strand-hair.js";
import {
  createStrandHairCapsuleProvider,
  fitStrandHairBodyCapsules,
  type StrandHairCapsuleProvider,
} from "./strand-hair-colliders.js";
import { parseStrandHair } from "./strand-hair-file.js";
import { createStrandHairSkinBinding } from "./strand-hair-skin-binding.js";

/** One actor's entry in `generated-humanoids/strand-hair.json`, keyed by GLB file name. */
export type StrandHairAttachment = {
  /** File name of the `.cxrhair`, beside that index. */
  file: string;
  color: string;
  /** Eyebrow colour (sRGB hex) that goes with this hair; absent = the eyebrows keep the model's own. */
  browColor?: string;
  headBone: string;
  /** Row-major: groom space to head bone. */
  headLocalToBone: number[];
};

const materialNames = (mesh: SkinnedMesh): string =>
  (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((m: Material) => m.name).join(" ");

/** Give the actor's fitted eyebrows the colour that goes with the hair. */
function tintEyebrows(actor: Object3D, browColor: string): void {
  actor.traverse((o) => {
    const material = (o as SkinnedMesh).material as Material | Material[] | undefined;
    for (const m of material === undefined ? [] : [material].flat()) {
      if (m.name.startsWith("openclinxr_fitted_eyebrow_") && "color" in m) (m as Material & { color: Color }).color.set(browColor);
    }
  });
}

/** Skin triangles of the head in groom space, read through the skin's bind pose. */
function headTriangles(meshes: SkinnedMesh[], headBone: string, boneToGroom: Matrix4): Float32Array {
  const out: number[] = [];
  const v = new Vector3();
  for (const mesh of meshes) {
    const bone = mesh.skeleton.bones.findIndex((b) => b.name === headBone);
    const inverse = mesh.skeleton.boneInverses[bone];
    const position = mesh.geometry.getAttribute("position");
    const joints = mesh.geometry.getAttribute("skinIndex");
    const weights = mesh.geometry.getAttribute("skinWeight");
    const index = mesh.geometry.getIndex();
    if (!inverse || !index) continue;
    const toGroom = boneToGroom.clone().multiply(inverse).multiply(mesh.bindMatrix);
    const onHead = (i: number): boolean => {
      let sum = 0;
      for (let k = 0; k < 4; k++) if (joints.getComponent(i, k) === bone) sum += weights.getComponent(i, k);
      return sum > 0.5;
    };
    for (let t = 0; t < index.count; t += 3) {
      const tri = [index.getX(t), index.getX(t + 1), index.getX(t + 2)];
      if (!tri.every(onHead)) continue;
      for (const i of tri) {
        v.fromBufferAttribute(position, i).applyMatrix4(toGroom);
        out.push(v.x, v.y, v.z);
      }
    }
  }
  return new Float32Array(out);
}

export type AttachStrandHairOptions = {
  shading?: StrandHairShading | undefined;
  fibreMaterial?: FibreMaterialRecord | undefined;
  advancedEnv?: AdvancedEnvData | undefined;
  selfShadow?: boolean | undefined;
  transmission?: boolean | undefined;
  physicalWidthOnly?: boolean | undefined;
  /** A28: resolved subpixel sampling (advanced only; forces physical width). */
  resolvedSampling?: boolean | undefined;
  resolvedScale?: number | undefined;
  /** A28: matched env-mode cluster-direction OD. */
  clusterVisibility?: boolean | undefined;
  /** A31: shared transport mode (advanced only). */
  transportMode?: import("./hair-multiple-scattering.js").TransportMode | undefined;
  transportOrders?: number | undefined;
  /** A28: explicit body-capsule provider (clinic replay); replaces the fitted rig provider. */
  bodyCapsulesOverride?: StrandHairCapsuleProvider | undefined;
  actorId?: string | undefined;
  glbKey?: string | undefined;
  /** Raw case pigment (validated here); authoritative over attachment colour when present. */
  pigment?: unknown;
  /** sha256 of the served strand-hair.json bytes (legacy material record provenance). */
  sourceAttachmentSha256?: string | undefined;
  sourceAttachmentPath?: string | undefined;
};

/**
 * Hang strands on the actor's head bone and hide its card hair when it has any.
 * A body baked with no card hair (the supplied-person route, where the hair
 * station owns the hair) takes strands just the same: the anchor is the head
 * bone and headLocalToBone, never the cards. Throws before changing anything.
 */
export function attachStrandHair(
  actor: Object3D,
  bytes: ArrayBuffer,
  attachment: StrandHairAttachment,
  options: AttachStrandHairOptions = {},
): StrandHair {
  const skinned: SkinnedMesh[] = [];
  actor.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) skinned.push(o as SkinnedMesh);
  });
  const cards = skinned.filter((m) => /fitted_hair/.test(materialNames(m)));
  const skin = skinned.filter((m) => /mpfb_skin/.test(materialNames(m)));
  const bone = skin[0]?.skeleton.bones.find((b) => b.name === attachment.headBone);
  if (!bone) throw new Error(`strand hair: actor has no head bone "${attachment.headBone}"`);
  if (attachment.headLocalToBone.length !== 16) throw new Error("strand hair: headLocalToBone needs 16 numbers");
  if (attachment.browColor !== undefined && !/^#[0-9a-f]{6}$/iu.test(attachment.browColor)) {
    throw new Error(`strand hair: browColor "${attachment.browColor}" is not #rrggbb`);
  }
  const groomToBone = new Matrix4().fromArray(attachment.headLocalToBone).transpose();
  const capsuleBindings = fitStrandHairBodyCapsules(skin, groomToBone);
  let bodyCapsules: StrandHairCapsuleProvider = () => new Float32Array(0);
  const data = parseStrandHair(bytes);
  const deterministicCapture = typeof globalThis.location !== "undefined"
    && new URLSearchParams(globalThis.location.search).get("openclinxrDeterministicCapture") === "1";
  const shading: StrandHairShading = options.shading ?? "legacy";
  let fibreMaterial: FibreMaterialRecord | undefined = options.fibreMaterial;
  let pigment: HairPigmentRecord | undefined;
  if (options.pigment !== undefined) pigment = validateHairPigment(options.pigment);
  if (shading === "advanced" && !fibreMaterial) {
    if (pigment) {
      if (!options.actorId) throw new Error("strand hair: case pigment requires the case actor id — refusing");
      fibreMaterial = resolveFibreMaterialFromPigment({
        actorId: options.actorId,
        glbKey: options.glbKey ?? attachment.file,
        pigment,
        sourceAttachmentPath: options.sourceAttachmentPath ?? "/generated-humanoids/strand-hair.json",
        sourceAttachmentSha256: options.sourceAttachmentSha256,
      });
    } else {
      if (!options.sourceAttachmentSha256) {
        throw new Error("strand hair: advanced legacy-colour material requires the strand-hair.json sha256 — refusing");
      }
      fibreMaterial = resolveFibreMaterial({
        sourceAttachmentPath: options.sourceAttachmentPath ?? "/generated-humanoids/strand-hair.json",
        sourceAttachmentSha256: options.sourceAttachmentSha256,
        glbKey: options.glbKey ?? attachment.file,
        colorHex: attachment.color,
      });
    }
  }
  const hair = createStrandHair(data, {
    color: attachment.color,
    shading,
    fibreMaterial,
    advancedEnv: options.advancedEnv,
    selfShadow: options.selfShadow,
    transmission: options.transmission,
    physicalWidthOnly: options.physicalWidthOnly,
    resolvedSampling: options.resolvedSampling,
    resolvedScale: options.resolvedScale,
    clusterVisibility: options.clusterVisibility,
    transportMode: options.transportMode,
    transportOrders: options.transportOrders,
    actorId: options.actorId,
    headTriangles: headTriangles(skin, attachment.headBone, groomToBone.clone().invert()),
    bodyCapsules: () => bodyCapsules(),
    // A13: sparse skin attachment, created only for scalp-bound short hair
    // (the renderer gates the factory) and only when the skin surface binds.
    createSkinBinding: (groomObject) => createStrandHairSkinBinding({
      data,
      meshes: skin,
      headBoneName: attachment.headBone,
      boneToGroom: groomToBone.clone().invert(),
      groomObject,
    }),
    deterministicCapture,
  });
  hair.object.name = "strand_hair";
  hair.object.matrixAutoUpdate = false;
  hair.object.matrix.copy(groomToBone);
  bone.add(hair.object);
  const childClearance = data.frizz * 2 * Math.sqrt(3) + data.baseWidth;
  bodyCapsules = options.bodyCapsulesOverride
    ?? createStrandHairCapsuleProvider(capsuleBindings, hair.object, childClearance);
  for (const mesh of cards) mesh.visible = false;
  if (attachment.browColor !== undefined) tintEyebrows(actor, attachment.browColor);
  driveFromScene(hair, bone);
  return hair;
}

/**
 * Frame dt for the strand sim. Normal rendering: the raw wall dt clamped to
 * 0.1 s. Deterministic capture: quantised to whole 1/60 units (capped at
 * 6 units = 0.1 s) — the sim substep count is a rounding of dt, so float
 * dust in the accumulated virtual clock must not flip it.
 */
export function strandHairDtSeconds(elapsedMs: number, deterministicCapture: boolean): number {
  let dt = Math.min(elapsedMs / 1000, 0.1);
  if (deterministicCapture) {
    const units = Math.round(elapsedMs * 60 / 1000);
    dt = Math.min(Math.max(units, 0), 6) / 60;
  }
  return dt;
}

/** Step the strands once per frame from the scene's own render hook. */
function driveFromScene(hair: StrandHair, bone: Object3D): void {
  const start = (): void => {
    let root: Object3D = bone;
    while (root.parent) root = root.parent;
    if (!(root as Scene).isScene) {
      requestAnimationFrame(start);
      return;
    }
    const scene = root as Scene;
    const previous = scene.onBeforeRender;
    const deterministicCapture = typeof globalThis.location !== "undefined"
      && new URLSearchParams(globalThis.location.search).get("openclinxrDeterministicCapture") === "1";
    let last = performance.now();
    scene.onBeforeRender = function strandHairFrame(renderer, s, camera, ...rest) {
      const now = performance.now();
      const dt = strandHairDtSeconds(now - last, deterministicCapture);
      hair.update(camera as Camera, renderer as WebGLRenderer, dt, now / 1000);
      last = now;
      previous.call(this, renderer, s, camera, ...rest);
    };
  };
  start();
}
