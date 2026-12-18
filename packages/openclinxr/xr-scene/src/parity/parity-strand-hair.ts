/**
 * r5a2 capture-only strand hair for the parity lab: attach the actor's
 * `.cxrhair` through the shipped `attachStrandHair` (the app's own code
 * path and shading; the index/bytes resolution mirrors `loadStrandHair`),
 * settle it in the parity bind pose with the deterministic-capture
 * protocol (200 x 50 ms `hair.update` steps — the r1d seams:
 * `?openclinxrDeterministicCapture=1` makes the motion sim run inline on
 * this thread, so a given step count gives a reproducible guide texture),
 * and export the settled guide texture for the Cycles port.
 *
 * Nothing here re-implements strand shading; this module only drives the
 * shipped attachment. Tiers without physics (dynamics 1) ignore the steps
 * and stay at rest — the readback's guide displacement says which happened.
 */

import {
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  type Camera,
  type Object3D,
  type Scene,
  type ShaderMaterial,
  type WebGLRenderer,
} from "three";
import { attachStrandHair, type StrandHairAttachment } from "../strand-hair/attach-strand-hair.js";
import { sha256Hex } from "../strand-hair/fibre-material.js";
import type { StrandHair } from "../strand-hair/strand-hair.js";
import type { StrandHairReadback } from "./parity-types.js";

export const PARITY_STRAND_SETTLE_STEPS = 200;
export const PARITY_STRAND_SETTLE_STEP_MS = 50;

const INDEX_URL = "/generated-humanoids/strand-hair.json";

export type ParityStrandAttachOptions = {
  shading?: "legacy" | "advanced" | undefined;
  advancedEnv?: import("../strand-hair/strand-hair.js").AdvancedEnvData | undefined;
  fibreMaterial?: import("../strand-hair/fibre-material.js").FibreMaterialRecord | undefined;
  selfShadow?: boolean | undefined;
  transmission?: boolean | undefined;
  physicalWidthOnly?: boolean | undefined;
  /** A28: resolved sampling passthrough (lab grading uses the SSAA pipeline; default off). */
  resolvedSampling?: boolean | undefined;
  resolvedScale?: number | undefined;
  clusterVisibility?: boolean | undefined;
  /** A31: shared transport mode passthrough. */
  transportMode?: import("../strand-hair/hair-multiple-scattering.js").TransportMode | undefined;
  transportOrders?: number | undefined;
  transportCellM?: number | undefined;
  transportOriginShiftM?: readonly [number, number, number] | undefined;
  transportReconstructionMode?: import("../strand-hair/hair-multiple-scattering.js").TransportReconstructionMode | undefined;
  transportPhaseAnchorShiftM?: readonly [number, number, number] | undefined;
  directExtinctionMode?: import("../strand-hair/hair-optical-depth.js").DirectExtinctionMode | undefined;
  /** A28: explicit body-capsule provider (clinic replay). */
  bodyCapsulesOverride?: import("../strand-hair/strand-hair-colliders.js").StrandHairCapsuleProvider | undefined;
};

/** Attach strands by the shipped loader's index resolution, returning the live handle. Throws on any miss. */
export async function attachParityStrandHair(
  root: Object3D,
  bodyGlb: string,
  options: ParityStrandAttachOptions = {},
): Promise<{ hair: StrandHair; object: Object3D }> {
  const indexRes = await fetch(INDEX_URL);
  if (!indexRes.ok) throw new Error(`parity strandHair: ${INDEX_URL} answered ${indexRes.status} — refusing`);
  const indexBytes = new Uint8Array(await indexRes.arrayBuffer());
  const index = JSON.parse(new TextDecoder().decode(indexBytes)) as Record<string, StrandHairAttachment>;
  // A motion variant is the same actor with other clips, so it wears the same hair.
  const actorFile = (bodyGlb.split("/").pop() ?? "").replace(".motion-bind.glb", ".glb");
  const attachment = index[actorFile];
  if (!attachment) {
    throw new Error(`parity strandHair: no strand-hair.json entry for ${actorFile} — refusing`);
  }
  const fileUrl = new URL(attachment.file, new URL(INDEX_URL, location.href)).href;
  const fileRes = await fetch(fileUrl);
  if (!fileRes.ok) throw new Error(`parity strandHair: ${fileUrl} answered ${fileRes.status} — refusing`);
  const bytes = await fileRes.arrayBuffer();
  // Shipped attachment: hides the card hair, parents strands on the head bone.
  // A27: advanced options pass through to the real createStrandHair (the app
  // branch under test in the lab); legacy colour material provenance uses the
  // served index sha256 exactly like loadStrandHair.
  const hair = attachStrandHair(root, bytes, attachment, {
    shading: options.shading,
    fibreMaterial: options.fibreMaterial,
    advancedEnv: options.advancedEnv,
    selfShadow: options.selfShadow,
    transmission: options.transmission,
    physicalWidthOnly: options.physicalWidthOnly,
    resolvedSampling: options.resolvedSampling,
    resolvedScale: options.resolvedScale,
    clusterVisibility: options.clusterVisibility,
    transportMode: options.transportMode,
    transportOrders: options.transportOrders,
    transportCellM: options.transportCellM,
    transportOriginShiftM: options.transportOriginShiftM,
    transportReconstructionMode: options.transportReconstructionMode,
    transportPhaseAnchorShiftM: options.transportPhaseAnchorShiftM,
    directExtinctionMode: options.directExtinctionMode,
    bodyCapsulesOverride: options.bodyCapsulesOverride,
    glbKey: actorFile,
    sourceAttachmentSha256: sha256Hex(indexBytes),
    sourceAttachmentPath: INDEX_URL,
  });
  return { hair, object: hair.object };
}

type GuideTextureImage = { width: number; height: number; data: Float32Array };

function strandLodMeshes(object: Object3D): { mesh: Mesh; material: ShaderMaterial; guide: GuideTextureImage }[] {
  const out: { mesh: Mesh; material: ShaderMaterial; guide: GuideTextureImage }[] = [];
  object.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const material = o.material as ShaderMaterial;
    const guide = (material?.uniforms?.["uGuideTex"]?.value?.image ?? null) as GuideTextureImage | null;
    if (guide && guide.data instanceof Float32Array) out.push({ mesh: o, material, guide });
  });
  return out;
}

async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", bytes as BufferSource);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function guideBytes(data: Float32Array): Uint8Array {
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/** Settle the attachment with fixed dt steps, then export the guide texture to the window + readback. */
export async function settleParityStrandHair(args: {
  hair: StrandHair;
  object: Object3D;
  camera: Camera;
  renderer: WebGLRenderer;
  steps?: number;
  stepMs?: number;
}): Promise<StrandHairReadback> {
  const steps = args.steps ?? PARITY_STRAND_SETTLE_STEPS;
  const stepMs = args.stepMs ?? PARITY_STRAND_SETTLE_STEP_MS;
  const lodsBefore = strandLodMeshes(args.object);
  if (lodsBefore.length === 0) throw new Error("parity strandHair: no LOD mesh carries uGuideTex — refusing");
  const guideBefore = new Float32Array((lodsBefore[0] as (typeof lodsBefore)[number]).guide.data);
  const shaBefore = await sha1Hex(guideBytes(guideBefore));
  for (let i = 0; i < steps; i += 1) {
    args.hair.update(args.camera, args.renderer, stepMs / 1000, (i * stepMs) / 1000);
  }
  const lods = strandLodMeshes(args.object);
  const first = lods[0] as (typeof lods)[number];
  const guideAfter = first.guide.data;
  let dispSum = 0;
  let dispMax = 0;
  let dispCount = 0;
  for (let i = 0; i < guideAfter.length; i += 4) {
    const dx = (guideAfter[i] as number) - (guideBefore[i] as number);
    const dy = (guideAfter[i + 1] as number) - (guideBefore[i + 1] as number);
    const dz = (guideAfter[i + 2] as number) - (guideBefore[i + 2] as number);
    const d = Math.hypot(dx, dy, dz);
    dispSum += d;
    if (d > dispMax) dispMax = d;
    dispCount += 1;
  }
  const shaAfter = await sha1Hex(guideBytes(guideAfter));
  const bytes = guideBytes(guideAfter);
  // A22: chunk on a multiple of 3 bytes so the concatenated stream is one
  // correctly encoded b64 stream (32768 % 3 = 2 padded mid-stream chunks
  // that decoders silently dropped, corrupting the tail).
  let b64 = "";
  const B64_CHUNK = 32766;
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    b64 += btoa(String.fromCharCode(...bytes.subarray(i, i + B64_CHUNK)));
  }
  const lodMeshes = lods.map((lod, index) => ({
    index,
    instanceCount: (lod.mesh.geometry as { instanceCount?: number }).instanceCount ?? -1,
    visible: lod.mesh.visible,
  }));
  const shownLod = lodMeshes.findIndex((l) => l.visible);
  (window as unknown as Record<string, unknown>)["__openClinXrStrandGuideExport"] = {
    sha1: shaAfter,
    width: first.guide.width,
    height: first.guide.height,
    byteLength: bytes.byteLength,
    b64,
    shownLod,
    settleSteps: steps,
    settleStepMs: stepMs,
  };
  return {
    attached: true,
    settleSteps: steps,
    settleStepMs: stepMs,
    lodMeshes,
    shownLod,
    guideTexture: {
      width: first.guide.width,
      height: first.guide.height,
      byteLength: bytes.byteLength,
    },
    guideSha1BeforeSettle: shaBefore,
    guideSha1AfterSettle: shaAfter,
    guideMeanDispM: Math.round((dispSum / Math.max(dispCount, 1)) * 1e6) / 1e6,
    guideMaxDispM: Math.round(dispMax * 1e6) / 1e6,
  };
}

/** r5a2 colour-gate reference card: a flat Lambert patch at the camera target, facing the camera. */
export function installParitySwatchCard(
  scene: Scene,
  cameraPosition: [number, number, number],
  target: [number, number, number],
  sizeM: number,
  color: string,
): { sizeM: number; color: string; position: [number, number, number] } {
  if (!(sizeM > 0)) throw new Error(`parity swatchCard refuses sizeM=${sizeM} — refusing`);
  const mesh = new Mesh(
    new PlaneGeometry(sizeM, sizeM),
    new MeshStandardMaterial({ color, roughness: 1, metalness: 0 }),
  );
  mesh.name = "parity_swatch_card";
  mesh.position.set(target[0], target[1], target[2]);
  scene.add(mesh);
  mesh.lookAt(cameraPosition[0], cameraPosition[1], cameraPosition[2]);
  mesh.updateMatrixWorld(true);
  return { sizeM, color, position: [target[0], target[1], target[2]] };
}
