/**
 * Aisha-parity boot (lane aisha-parity, P2): the parity capture path, moved out of
 * isolated-subject-lab.ts so that file stays byte-identical to origin/main (the cornea
 * pin assertStrictLabSourceBinding accepts only the origin/main bytes). Moved verbatim
 * from the branch lab: shared behaviour stays in the modules the lab already imported
 * (isolated-subject-assembly, -debug-evidence, -focus, -material-variants, -product-rig,
 * camera-fit-to-bounds, parity/*) — nothing is copied here, only called.
 *
 * Entry: X/src/parity/parity-lab-entry.ts routes parity specs here and plain specs to
 * the restored lab. Every capture on this path carries the parity readback (a plain-lab
 * boot of a parity spec renders but records no readback).
 */

import {
  ACESFilmicToneMapping,
  AmbientLight,
  Color,
  DirectionalLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { Matrix4, type Object3D, Quaternion } from "three";
import { buildAdvancedEnvData } from "../strand-hair/advanced-env.js";
import { computeMeshBounds } from "../camera-fit-to-bounds.js";
import { buildSubjectRoot } from "../isolated-subject-assembly.js";
import {
  dumpSupineJointState,
  round3,
} from "../isolated-subject-debug-evidence.js";
import {
  applyMaterialOverrides,
  applySkinOverride,
  type MaterialOverrideApplied,
  type SkinOverrideApplied,
} from "../isolated-subject-material-variants.js";
import {
  applyRigOverride,
  type ProductLightingRigFns,
} from "../isolated-subject-rig-variants.js";
import { applyLabProductRig } from "../isolated-subject-product-rig.js";
import { recordPackFraming } from "../isolated-pack-framing.js";
import type { IsolatedSubjectSpec } from "../isolated-subject-lab.js";
import type {
  ParityRigOverride,
  ParitySpecExtension,
} from "./parity-types.js";
import {
  finalizeIsolatedSubjectCapture,
  frameLabCamera,
  type ParityCaptureEvidence,
} from "./parity-finalize.js";
import { installAdvancedHair } from "./parity-advanced-hair.js";
import { buildParityPipeline } from "./parity-pipeline.js";
import {
  attachParityStrandHair,
  installParitySwatchCard,
  settleParityStrandHair,
} from "./parity-strand-hair.js";
import {
  applyParityBeautyLevers,
  applyParityCameraOverride,
  applyParitySceneModes,
  assertParityProductRigRefusal,
  enforceHideHairOnly,
  resolveParityScene,
} from "./parity-scene.js";

/** Spec surface the parity boot reads: the lab spec plus the parity-only keys. */
export type ParityLabSpec = Omit<IsolatedSubjectSpec, "rigOverride"> &
  ParitySpecExtension & {
    rigOverride?: ParityRigOverride;
  };

// Capture-canvas constants mirrored from isolated-subject-lab.ts (that file stays
// byte-pinned to origin/main, so the parity boot carries its own copy).
const WIDTH_LEGACY = 1280;
const HEIGHT_LEGACY = 960;
/** Reference-pack captures are square, matching the #232 pack shape (1024×1024). */
const PACK_WIDTH = 1024;
const BG = "#18211d";

async function renderParitySubject(mount: HTMLElement, spec: ParityLabSpec): Promise<ParityCaptureEvidence> {
  mount.replaceChildren();
  const canvas = document.createElement("canvas");
  canvas.id = "isolated-subject-capture-canvas";
  mount.append(canvas);

  const wallT0 = Date.now();
  const { masksMode, calibMode, parityScene } = resolveParityScene(spec);
  assertParityProductRigRefusal({ masksMode, calibMode, parityScene, productEnvironmentId: spec.productEnvironmentId });

  const renderer = new WebGLRenderer({ antialias: !masksMode, canvas, preserveDrawingBuffer: true });
  // Product rig call order per apps/ui-xr/src/main.ts: ACES first, right after
  // renderer creation, so the rig exposure value takes effect.
  if (spec.productEnvironmentId) {
    const fns = (window as unknown as { __openClinXrProductLightingRigFns?: ProductLightingRigFns })
      .__openClinXrProductLightingRigFns;
    if (!fns) {
      throw new Error(
        "productEnvironmentId requested but the apps-side product-lighting bridge is absent — refusing rather than inventing a rig",
      );
    }
    fns.configureStationRendererToneMapping(renderer);
  }
  const square = spec.view != null;
  const packSize = spec.renderSize != null && Number.isFinite(spec.renderSize)
    ? Math.min(4096, Math.max(512, Math.round(spec.renderSize)))
    : PACK_WIDTH;
  // Aisha-parity: exact drawing buffer, pixelRatio 1, no auto framing.
  const width = spec.cameraOverride?.width ?? (square ? packSize : WIDTH_LEGACY);
  const height = spec.cameraOverride?.height ?? (square ? packSize : HEIGHT_LEGACY);
  renderer.setSize(width, height, false);
  renderer.setClearColor(new Color(masksMode ? "#000000" : BG));
  renderer.setPixelRatio(1);

  const scene = new Scene();
  scene.background = new Color(masksMode ? "#000000" : BG);
  // Variant evaluator: removeDefaultLights drops this exact default rig (identical otherwise).
  // A product rig or a studio rig also replaces the lab defaults. Parity HDRI /
  // calib / masks captures run lightless (HDRI env or unlit) — no lab defaults.
  if (spec.rigOverride?.removeDefaultLights !== true && !spec.productEnvironmentId && !spec.rigOverride?.studio && !spec.rigOverride?.hdri && !masksMode && !calibMode) {
    scene.add(new AmbientLight("#dceee6", 1.45));
    const key = new DirectionalLight("#ffffff", 2.2);
    key.position.set(3.2, 5.2, 4.1);
    scene.add(key);
    const fill = new DirectionalLight("#b6d8ca", 1.1);
    fill.position.set(-3.5, 2.8, -2.2);
    scene.add(fill);
  }

  // #265: subject-only mode skips the neutral ground plane entirely. The grounded
  // render is the #262 input defect — TRELLIS reconstructed the lit ground plane as
  // geometry, which is what every #262 metric read as "pole lost". One variable:
  // subject geometry only, flat background, nothing else changes.
  // Aisha-parity (P2): P1a has no ground — parity scenes are always groundless.
  if (spec.subjectOnly !== true && !parityScene) {
    const ground = new Mesh(
      new PlaneGeometry(6, 6),
      new MeshStandardMaterial({
        color: 0x24302b,
        roughness: 0.95,
        metalness: 0.02,
      }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0;
    ground.name = "isolated_neutral_ground";
    ground.userData["openClinXrNeutralGround"] = true;
    scene.add(ground);
  }

  const { root, meshCount, humanoid, hairHidden, hiddenHairMeshes } = await buildSubjectRoot(spec);
  // P2 cap39 hideHair: ONLY the scalp hair mesh; brows and lashes stay (enforced).
  enforceHideHairOnly(root, spec.hideHair === true, hiddenHairMeshes);
  scene.add(root);
  window.__openClinXrIsolatedSceneRoot = root;
  root.updateMatrixWorld(true);

  // Variant evaluator: skin maps/scalars post-load, never a GLB write.
  let skinOverrideApplied: SkinOverrideApplied | null = null;
  if (spec.skinOverride) {
    skinOverrideApplied = await applySkinOverride(root, spec.skinOverride);
    root.updateMatrixWorld(true);
  }

  // Variant evaluator: generic material overrides post-load, never a GLB write.
  let materialOverridesApplied: MaterialOverrideApplied[] | null = null;
  if (spec.materialOverrides) {
    materialOverridesApplied = await applyMaterialOverrides(root, spec.materialOverrides);
    root.updateMatrixWorld(true);
  }

  // r5a2: capture-only strand hair through the shipped attachment (parity spec
  // only — the restored lab never reads strandHair). Settles after the camera
  // is framed, below; attaching before the scene modes lets mask mode
  // flat-ID the ribbons. Kept outside the lab-copy pinned run.
  let strandAttachment: Awaited<ReturnType<typeof attachParityStrandHair>> | null = null;
  if (spec.strandHair === true) {
    if (spec.hideHair === true) {
      throw new Error("parity strandHair refuses hideHair — strands replace card hair, they do not hide with it");
    }
    if (spec.swatchCard != null) {
      throw new Error("parity strandHair refuses swatchCard — one capture mode at a time");
    }
    const bodyGlb = spec.bodyGlb ?? "generated-humanoids/mpfb-gown-adult-patient.glb";
    if (spec.appAdvancedHair != null) {
      const hdriUrl = spec.rigOverride?.hdri?.url ?? null;
      if (!hdriUrl) throw new Error("appAdvancedHair requires rigOverride.hdri.url — refusing");
      const appSpec = spec.appAdvancedHair;
      const advancedEnv = await buildAdvancedEnvData(hdriUrl, {
        envCount: appSpec.envSampleCount ?? 1024,
        lobeCount: appSpec.lobeSampleCount ?? 128,
        seed: appSpec.envScrambleSeed ?? 0,
      });
      if (appSpec.clinicReplay && appSpec.cameraRelative) {
        throw new Error("appAdvancedHair clinicReplay and cameraRelative are mutually exclusive — refusing");
      }
      const replayCapsules = appSpec.clinicReplay?.capsulesPacked;
      if (replayCapsules && replayCapsules.length % 7 !== 0) {
        throw new Error(`appAdvancedHair clinicReplay capsulesPacked length ${replayCapsules.length} is not a multiple of 7 — refusing`);
      }
      strandAttachment = await attachParityStrandHair(root, bodyGlb, {
        shading: "advanced",
        advancedEnv,
        selfShadow: appSpec.selfShadow,
        transmission: appSpec.transmission,
        clusterVisibility: appSpec.clusterVisibility,
        transportMode: appSpec.transportMode,
        transportOrders: appSpec.transportOrders,
        transportCellM: appSpec.transportCellM,
        transportOriginShiftM: appSpec.transportOriginShiftM,
        transportReconstructionMode: appSpec.transportReconstructionMode,
        transportPhaseAnchorShiftM: appSpec.transportPhaseAnchorShiftM,
        directExtinctionMode: appSpec.directExtinctionMode,
        physicalWidthOnly: true,
        bodyCapsulesOverride: replayCapsules
          ? () => new Float32Array(replayCapsules)
          : undefined,
      });
    } else {
      strandAttachment = await attachParityStrandHair(root, bodyGlb);
    }
    root.updateMatrixWorld(true);
  }

  // P2 test-harness modes: flat P1a-table masks, or calib spheres (needs HDRI + cameraOverride).
  const { maskReadback, calibReadback, hdriReadback } = await applyParitySceneModes(renderer, scene, root, spec, masksMode);
  if (spec.appAdvancedHair?.blackBackground === true) scene.background = new Color(0x000000);

  if (humanoid && (spec.subjectKind === "runtime_posture" || spec.subjectKind === "posture_on_furniture")) {
    window.__openClinXrSupineJointDump = dumpSupineJointState(
      humanoid,
      spec.bodyGlb ?? "generated-humanoids/mpfb-gown-adult-patient.glb",
      spec.subjectKind,
    );
  }

  // Measured from the SCENE, not the spec flag — the evidence records what was
  // actually rendered (#265 subject-only discriminator).
  let groundPlanePresent = false;
  scene.traverse((o) => {
    if (o.name === "isolated_neutral_ground") groundPlanePresent = true;
  });

  const bounds = computeMeshBounds(root);
  if (!Number.isFinite(bounds.min.x)) {
    throw new Error(`Subject ${spec.subjectId} produced empty mesh bounds`);
  }
  const size = bounds.getSize(new Vector3());

  // #495 ablation: the framed subject AABB for every kind (glb "standing" cell has
  // no supine dump, so the report reads this instead).
  window.__openClinXrSubjectAabb = {
    min: { x: round3(bounds.min.x), y: round3(bounds.min.y), z: round3(bounds.min.z) },
    max: { x: round3(bounds.max.x), y: round3(bounds.max.y), z: round3(bounds.max.z) },
  };

  const camera = new PerspectiveCamera(35, width / height, 0.01, 100);
  if (spec.cameraOverride) {
    // Aisha-parity: exactly the P1a camera — no auto framing.
    applyParityCameraOverride(camera, spec.cameraOverride);
  }
  if (spec.appAdvancedHair?.cameraRelative && strandAttachment) {
    // A27: transplant the frozen clinic camera into this bind-pose lab by
    // the head-bone-relative transform (same relative view of the groom).
    const bone = strandAttachment.object.parent;
    if (!bone) throw new Error("appAdvancedHair cameraRelative: strand object has no head-bone parent — refusing");
    bone.updateWorldMatrix(true, false);
    const rel = spec.appAdvancedHair.cameraRelative;
    const m = new Matrix4().copy(bone.matrixWorld)
      .multiply(new Matrix4().fromArray(rel.clinicBoneMatrix).invert())
      .multiply(new Matrix4().fromArray(rel.clinicCameraMatrix));
    const pos = new Vector3(); const quat = new Quaternion(); const scl = new Vector3();
    m.decompose(pos, quat, scl);
    camera.position.copy(pos);
    camera.quaternion.copy(quat);
    if (spec.cameraOverride) {
      camera.fov = spec.cameraOverride.vfovDeg;
      camera.aspect = spec.cameraOverride.width / spec.cameraOverride.height;
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  }
  const { focusRegion, frameBounds, frameSpanFraction, portrait } = frameLabCamera({
    camera, spec, root, bounds, renderer,
  });

  // Variant evaluator: rig lights resolve AFTER focus so relativeToHead offsets
  // anchor to the framed head centre (portable across humanoids); tone mapping
  // and environment apply here, before the first frame renders.
  if (spec.rigOverride) {
    applyRigOverride(scene, renderer, spec.rigOverride, frameBounds.getCenter(new Vector3()));
  }

  // r5a2: settle strands in the bind pose at this capture's camera (guides
  // exported for the Cycles port), and the colour-gate Lambert card.
  let strandHairReadback: Awaited<ReturnType<typeof settleParityStrandHair>> | null = null;
  let frozenSnapshotInstalled = false;
  if (strandAttachment && spec.appAdvancedHair?.clinicReplay) {
    // A28 clinic-frame replay, A29 atomic install: the exported frozen
    // clinic guides (sha-verified), recorded capsules/projection and the
    // recorded groom matrix are installed through the runtime's supported
    // frozen-snapshot operation, which rebuilds the advanced visibility
    // textures from exactly those bytes before anything draws. The A28
    // texture-only injection left densityRevision=0 behind stale optical
    // data. No lab settle: settling would replace the frozen snapshot.
    const replay = spec.appAdvancedHair.clinicReplay;
    const res = await fetch(replay.guidesUrl);
    if (!res.ok) throw new Error(`clinicReplay guides ${replay.guidesUrl} answered ${res.status} — refusing`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const digest = await crypto.subtle.digest("SHA-1", bytes as BufferSource);
    const sha1 = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
    if (sha1 !== replay.guidesSha1) {
      throw new Error(`clinicReplay guides sha1 ${sha1} != expected ${replay.guidesSha1} — refusing drifted freeze`);
    }
    const bone = strandAttachment.object.parent;
    if (!bone) throw new Error("clinicReplay: strand object has no head-bone parent — refusing");
    bone.updateWorldMatrix(true, false);
    if (bytes.byteLength % 4 !== 0) {
      throw new Error(`clinicReplay guides byteLength ${bytes.byteLength} is not a multiple of 4 — refusing`);
    }
    const installed = strandAttachment.hair.installFrozenGuides({
      guides: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4),
      expectedSha1: replay.guidesSha1,
      capsulesPacked: replay.capsulesPacked,
      groomMatrixWorld: replay.groomMatrixWorld,
      bodyProjection: replay.bodyProjection,
    });
    frozenSnapshotInstalled = true;
    (window as unknown as Record<string, unknown>)["__openClinXrFrozenInstall"] = installed;
    root.updateMatrixWorld(true);
  } else if (strandAttachment) {
    strandHairReadback = await settleParityStrandHair({
      hair: strandAttachment.hair,
      object: strandAttachment.object,
      camera,
      renderer,
    });
  }
  if (spec.appAdvancedHair != null && strandAttachment) {
    const appSpec = spec.appAdvancedHair;
    if (appSpec.hideBody === true) {
      root.traverse((o) => {
        const meshObj = o as Mesh;
        if (!(meshObj as { isMesh?: boolean }).isMesh) return;
        let inStrand = false;
        for (let n: Object3D | null = o; n; n = n.parent) if (n === strandAttachment.object) { inStrand = true; break; }
        if (!inStrand || o.name === "strand_hair_scalp") meshObj.visible = false;
      });
    }
    if (appSpec.freezeGuides === true) {
      if (!frozenSnapshotInstalled) {
        // A29: freeze through the runtime operation (guides + immediate
        // density rebake + provenance) instead of the A28 texture snapshot
        // that restored guide bytes per frame while density stayed stale.
        let guideTex: { image: { data: Float32Array }; needsUpdate: boolean } | null = null;
        strandAttachment.object.traverse((o) => {
          const mat = (o as Mesh).material as { uniforms?: Record<string, { value?: { image?: { data: Float32Array } } }> } | undefined;
          const tex = mat?.uniforms?.["uGuideTex"]?.value;
          if (!guideTex && tex?.image?.data instanceof Float32Array) guideTex = tex as unknown as typeof guideTex;
        });
        if (!guideTex) throw new Error("appAdvancedHair freezeGuides: no guide texture found — refusing");
        const settled = Float32Array.from((guideTex as { image: { data: Float32Array } }).image.data);
        const installed = strandAttachment.hair.installFrozenGuides({ guides: settled });
        frozenSnapshotInstalled = true;
        (window as unknown as Record<string, unknown>)["__openClinXrFrozenInstall"] = installed;
      }
      const prev = scene.onBeforeRender;
      const strandObj = strandAttachment.object;
      scene.onBeforeRender = function (this: Scene, r, s, c, ...rest) {
        const out = prev?.call(this, r, s, c, ...rest);
        // A28: draw-time state record (runs before this frame's objects draw).
        strandObj.updateWorldMatrix(true, false);
        let drawUniforms: Record<string, unknown> = {};
        strandObj.traverse((o) => {
          const mat = (o as Mesh).material as { uniforms?: Record<string, { value?: unknown }> } | undefined;
          const u = mat?.uniforms;
          if (u?.["uBodyCapsuleCount"] && Object.keys(drawUniforms).length === 0) {
            const capA = (u["uBodyCapsuleA"]?.value ?? []) as Array<{ toArray: () => number[] }>;
            const capB = (u["uBodyCapsuleB"]?.value ?? []) as Array<{ toArray: () => number[] }>;
            drawUniforms = {
              uBodyCapsuleCount: (u["uBodyCapsuleCount"] as { value: unknown }).value,
              uBodyProjection: (u["uBodyProjection"] as { value: unknown } | undefined)?.value ?? null,
              capsulesA: capA.map((v) => v.toArray()),
              capsulesB: capB.map((v) => v.toArray()),
              uPhysicalWidthOnly: (u["uPhysicalWidthOnly"] as { value: unknown } | undefined)?.value ?? null,
            };
          }
        });
        (window as unknown as Record<string, unknown>)["__openClinXrAppAdvancedHairDraw"] = {
          groomMatrixWorld: Array.from(strandObj.matrixWorld.elements),
          cameraMatrixWorld: c ? Array.from(c.matrixWorld.elements) : null,
          // A29: density provenance at draw time (drawn vs density-source hashes).
          strandDiagnostics: strandAttachment.hair.diagnostics(),
          ...drawUniforms,
        };
        return out;
      };
    }
    (window as unknown as Record<string, unknown>)["__openClinXrAppAdvancedHair"] = {
      diagnostics: strandAttachment.hair.diagnostics(),
      freezeGuides: appSpec.freezeGuides === true,
      hideBody: appSpec.hideBody === true,
      blackBackground: appSpec.blackBackground === true,
      cameraRelativeApplied: appSpec.cameraRelative != null,
      clinicReplay: appSpec.clinicReplay ? {
        guidesUrl: appSpec.clinicReplay.guidesUrl,
        guidesSha1: appSpec.clinicReplay.guidesSha1,
        groomMatrixWorld: appSpec.clinicReplay.groomMatrixWorld,
        capsulesPacked: appSpec.clinicReplay.capsulesPacked,
      } : null,
    };
  }
  // A22: capture-only advanced hair over frozen canonical children. The
  // shipped strand attachment (settled above) is hidden by the install.
  let advancedHairReadback: Awaited<ReturnType<typeof installAdvancedHair>>["readback"] | null = null;
  if (spec.advancedHair != null) {
    if (!strandAttachment) {
      throw new Error("parity advancedHair requires strandHair settle first — refusing");
    }
    if (!hdriReadback) {
      throw new Error("parity advancedHair requires rigOverride.hdri — refusing");
    }
    const installed = await installAdvancedHair({
      scene, root,
      strandObject: strandAttachment.object,
      bodyGlb: spec.bodyGlb ?? "generated-humanoids/mpfb-gown-adult-patient.glb",
      spec: spec.advancedHair,
      hdriUrl: spec.rigOverride?.hdri?.url ?? null,
      brightestDir: hdriReadback.brightestDir,
      renderer,
    });
    advancedHairReadback = installed.readback;
  }
  let swatchCardReadback: ReturnType<typeof installParitySwatchCard> | null = null;
  if (spec.swatchCard != null) {
    if (!spec.cameraOverride) {
      throw new Error("parity swatchCard requires cameraOverride (card sits at its target) — refusing");
    }
    root.visible = false;
    swatchCardReadback = installParitySwatchCard(
      scene,
      spec.cameraOverride.position,
      spec.cameraOverride.target,
      spec.swatchCard.sizeM,
      spec.swatchCard.color,
    );
  }

  // Aisha-parity levers (each OFF by default; beauty + calib only, never masks).
  const parityBeauty = !masksMode && !calibMode;
  const { shadowReadback, eyesReadback, clothReadback, browLashReadback, hairRimReadback, eyeShadeReadback, skinReadback } = applyParityBeautyLevers({
    scene, renderer, root, spec, masksMode, calibMode, parityBeauty,
    frameCentre: frameBounds.getCenter(new Vector3()), hdriReadback,
  });

  const pipeline = buildParityPipeline(
    renderer,
    scene,
    camera,
    parityBeauty ? spec.parity : undefined,
    width,
    height,
  );

  // Product rig through the PRODUCT functions (see
  // ./isolated-subject-product-rig.ts — split by the file-size budget).
  const { productRig, eyeRuntimeShading } = await applyLabProductRig(
    scene,
    renderer,
    spec,
    frameBounds.getCenter(new Vector3()),
  );

  // ACES guard (card tsk_e0afe706b7a5f071): the shaded eye is graded under
  // ACESFilmic (the bisect measured toneMapping=None as blowout, M2b +9.0).
  // Fails loudly — a non-ACES portrait with eye shading refuses.
  if (eyeRuntimeShading && renderer.toneMapping !== ACESFilmicToneMapping) {
    throw new Error(
      `eyeRuntimeShading requires ACESFilmic tone mapping (got ${renderer.toneMapping}) — refusing rather than grading a blowout eye`,
    );
  }

  const packFraming = recordPackFraming(camera, frameBounds, spec.view);

  // Boot/render/evidence split (size-freeze): finalization lives in parity-scene.
  return finalizeIsolatedSubjectCapture({
    pipeline, root, camera, renderer, scene, spec,
    meshCount, size, packFraming, frameSpanFraction, groundPlanePresent, focusRegion, portrait,
    hairHidden, hiddenHairMeshes, skinOverrideApplied, materialOverridesApplied, productRig,
    masksMode, calibMode, wallT0,
    readbacks: {
      hdri: hdriReadback, shadow: shadowReadback, mask: maskReadback, calib: calibReadback,
      strandHair: strandHairReadback, advancedHair: advancedHairReadback, swatchCard: swatchCardReadback,
      eyes: eyesReadback, cloth: clothReadback, browLash: browLashReadback, hairRim: hairRimReadback, eyeShade: eyeShadeReadback, skin: skinReadback,
    },
  });
}

/** Boot the parity capture into #app for an already-parsed parity spec. */
export function bootParityLab(spec: ParityLabSpec): void {
  const app = document.querySelector<HTMLDivElement>("#app");
  if (!app) throw new Error("Missing #app");
  void renderParitySubject(app, spec).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    app.textContent = `Isolated subject lab error: ${message}`;
    console.error(error);
  });
}
