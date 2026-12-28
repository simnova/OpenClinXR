import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolveScenarioActorCast } from "@openclinxr/asset-registry/runtime-bundles";
import { resolveHumanoidVariantOrCastPath } from "@openclinxr/xr-scene";
import { describe, expect, it } from "vitest";

/**
 * The shipped XR learner runtime as one string: main.ts plus all ui-xr src modules.
 *
 * Source-text guards for strings that moved to owning xr-* packages live in colocated
 * source-contract tests in those packages (IS-91 Clause D: no cross-package fs reads).
 */
function shippedXrRuntimeSource(): string {
  const appSrcRoot = new URL("./", import.meta.url);
  const parts: string[] = [];
  const stack = [appSrcRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) break;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        stack.push(new URL(`${entry.name}/`, dir));
        continue;
      }
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
      parts.push(readFileSync(new URL(entry.name, dir), "utf8"));
    }
  }
  return parts.join("\n");
}

const RUNTIME_SOURCE = shippedXrRuntimeSource();

const genericHandAssetHashes = {
  "left.glb": "bc67783144944ea1cda54d9247885825ea5fb9d4651469fe7d00be517a5c2b87",
  "right.glb": "291790c14f7f88a7f9bd35330c47392ed8e8d395ae6728f4bb7089f1bc1f2b96",
  "profile.json": "749bb0624eb032d1e726e87dad398e6729020f35d62d2e9b431d4202e4c656fc",
  "LICENSE.md": "0ef0c87e8ffdd0681f332dc3b39f284dee2166d1f853fabc3853884fe81a6f30",
} as const;

const generatedSceneAssetHashes = {
  "humanoids/neutral-generated-human.glb": "6f7bd1f5fe0be492f1054aa838188df9efafb1de42430db59da809b50576bc0f",
  // #168: ECG cart regenerated as an assembled object; only GLBs that exist on disk are hashed.
  // Six previously listed medical-equipment hashes certified absent files and were removed with PROVENANCE.md.
  // 2026-09-16: 8 of these 9 hashes updated by finalize-equipment-glb-cli.ts (dedup duplicate
  // texture/material datablocks, remove zero-area triangles, compact orphaned vertices). Every
  // rendered triangle, node, and AABB is unchanged — see PROVENANCE.md and each asset's
  // finalizeStation provenance block for the measured before/after. wall-clock-analog.glb was
  // already clean (byte-identical, hash unchanged).
  "medical-equipment/ecg-cart-12-lead.glb": "01e11ed0cb790f532d010026c3d0ede770c54f17ddb25740c4c3a5dc3e6e9266",
  "medical-equipment/iv-pole-with-pump.glb": "e14ced539b6d99d2ec962e27ce993edd94004177c00d62bfa875e59e8ed541da",
  "medical-equipment/wall-clock-analog.glb": "cefadd32f3a115177cbe6a696159d798dca371ee5ad50111937ab9b8aa5624ce",
  "medical-equipment/bedside-monitor-generated.glb": "63a2275539fe3545536a1c5078911a6765e2db9975ee4dfbfaa021be39d375da",
  "environment/ed-exam-bay-shell.glb": "e390697fea990ea41701fc220224c94b1be2b18ce4cde9778e892261c07124f9",
  // ci-w14: curtain composite split — curtain keeps this file with 28 parts /
  // one touch-connected component; the 2-part VitalsMonitor subtree is now its
  // own bank entry (gltf-transform subtree detach + dispose + prune, no
  // re-authored geometry). Both keep the composite's GLB-local frame, so
  // mounting the monitor at the curtain's slot reproduces the old layout.
  "environment/pediatric_urgent_care_bay_environment.glb": "9c431d8e158cbb7486de557ffaed02e79a0bac9681704b80449ace7dc4af8c62",
  "environment/infinigen-ed-exam-bay.glb": "60f4e7468b56d4891f195e2853d6294634b549050364e345f52c3d9c45713d47",
  "environment/infinigen-pediatric-urgent-care-bay.glb": "3d5e58ce0a4154f90d6a245be6b88b440e71fe926e8d009164c094be48020a71",
  "environment/infinigen-primary-care-clinic.glb": "1d8ff5991eb93e15f9bff5159771891990287caff8b8b6efce4fe820caaa3009",
  "environment/infinigen-ed-stroke-bay.glb": "59a3a280b7e4ad05bfe0b587ea453efc36c3084af8a9530a983bfaf51bf4580a",
  "environment/infinigen-adult-ed-abdominal-bay.glb": "755c293a04564b1503fd8960467795791c235455f9c0793d1c1a73f2e2defab1",
  "environment/infinigen-telehealth-home-visit.glb": "858d00645180789a57f016355d20f3a126b38754972824728bc4ff1a974b171b",
  "environment/infinigen-behavioral-health-private.glb": "d2c13bf0c983672fc2a5e5d2a868ce9ebabcbcfd98ae66cb1064eeaa3d272506",
  "environment/infinigen-oncology-consult.glb": "9320e8b2010e1c3adf9fc447e393342b2538a60e226ac15f6b24b03f55760835",
  "environment/infinigen-urgent-care-clinic.glb": "f0f1d6ea7c4a7a945392d5ef89d98844c8b1fc2f7babce758c1f85014bab870d",
  "environment/infinigen-surgical-ward.glb": "e8896ed8905266c54ec87191a50c48e73e755f9b887a527190b0ed7fba5bca27",
  "environment/infinigen-ob-triage.glb": "554698bd4bafe08ec0bfc9c888c2a2543185b4133229ecd04faf284fc3f5a74e",
  "environment/infinigen-pediatric-fever-urgent-care.glb": "c65f0ff52fce7207f201a652fd298393af159aad53cd6fa5994ebe0a583376fb",
  "environment/infinigen-inpatient-ward.glb": "8816c56eceafd02398077b623975d8948c09549fd9d43bce489040c8c58d42ea",
  "environment/infinigen-stepdown.glb": "c7def44bda87d5d115d53c794f546ec6bf1b5ae655865f00df4262cdf538e6ab",
} as const;

describe("static browser assets", () => {
  it("declares a local favicon to keep headset browser smoke logs clean", () => {
    const indexHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");

    expect(indexHtml).toContain('rel="icon"');
    expect(indexHtml).toContain('href="/favicon.svg"');
    expect(existsSync(new URL("../public/favicon.svg", import.meta.url))).toBe(true);
  });

  it("keeps Three.js imports explicit so the headset bundle remains tree-shakeable", () => {
    const mainSource = RUNTIME_SOURCE;

    expect(mainSource).not.toContain('import * as THREE from "three"');
    expect(mainSource).toContain('} from "three"');
  });

  it("exposes an explicit immersive VR entry path for Quest Browser", () => {
    const mainSource = RUNTIME_SOURCE;
    const runtimeStateSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package

    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): Phase 1 Full VR
    expect(mainSource).toContain("__openClinXrExperienceModeEvidence");
    expect(mainSource).toContain("Enter Full VR");
    // OpenCloudXR's url bridge auto-enters VR by clicking `[data-vr-button]`; its text matcher
    // (/enter\s*(vr|ar|xr)/) does not match "Enter Full VR", so the marker must sit on this button.
    expect(mainSource).toMatch(/<button id="enter-xr-button"[^>]*\sdata-vr-button[\s>]/);
    expect(mainSource).toContain("scene-boot-message");
    expect(mainSource).toContain("3D scene blocked");
    expect(mainSource).toContain('requestSession("immersive-vr"');
    expect(mainSource).not.toContain('requestSession("immersive-ar"');
    expect(mainSource).toContain('"hand-tracking"');
    expect(mainSource).toContain("enableStationXrAtFullQuality(renderer)");
    expect(mainSource).toContain("renderer.setAnimationLoop");
    expect(mainSource).toContain("isImmersiveFrameEvidenceActive");
    expect(mainSource).toContain("requestAnimationFrame(() => updateManualEvidencePanel())");
    expect(mainSource).toContain("__openClinXrXrEntryEvidence");
    expect(mainSource).toContain("recordXrEntryEvidence");
    expect(mainSource).toContain("lastError");
  });

  it("blocks generated learner bundle use until runtime, visual QA, and Quest evidence gates attach", () => {
    const mainSource = RUNTIME_SOURCE;
    const runtimeStateSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package
    // Capture-evidence recorders moved to @openclinxr/xr-capture-evidence (shrink extract);
    // the fence follows the CODE: key strings must still appear in shipped runtime source.
    const captureSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package
    const traceReadinessGateSource = [
      "" /* IS-91 Clause D: cross-package read removed */,
      "" /* IS-91 Clause D: cross-package read removed */,
      "" /* IS-91 Clause D: cross-package read removed */,
    ].join("\n");
    const gateSources = `${mainSource}\n${captureSource}\n${traceReadinessGateSource}`;

    // These four follow the CODE into @openclinxr/xr-capture-evidence: main.ts stopped
    // calling them when the capture-evidence and humanoid-animation extracts landed, so
    // asserting on mainSource alone made the fence measure where the code used to live.
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): evaluateEncounterRuntimeLearnerUseGate
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): ENCOUNTER_LEARNER_RUNTIME_REQUIRED_GATE_IDS
    expect(gateSources).toContain("shouldUseLearnerRuntimeAssetBundle");
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): bundleUsesOnlyApprovedLocalFixtureAssets
    expect(mainSource).toContain("learner_runtime_asset_bundle_api_generated_blocked_by_evidence_gates");
    expect(mainSource).toContain("learner_runtime_asset_bundle_static_generated_blocked_by_evidence_gates");
    expect(mainSource).toContain("__openClinXrLearnerRuntimeUseGateEvidence");
    expect(mainSource).toContain("posture-bundle-gate");
    expect(gateSources).toContain(`recordPackageLearnerRuntimeUseGateEvidence(
      encounterRuntimeAssetBundle,
      "api_bundle"`);
    expect(gateSources).toContain(`recordPackageLearnerRuntimeUseGateEvidence(
      encounterRuntimeAssetBundle,
      "local_fixture_fallback"`);
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): blocking ${evidence.blockingGateIds.join
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): generated learner use blocked
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): runtime_realism_evidence
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): visual_qa_evidence
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): quest_runtime_evidence
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): learner_scene_uses_local_fixture_until_runtime_visual_quest_
    expect(runtimeStateSource).toContain("LearnerRuntimeUseGateEvidence");
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): approvedLocalFixtureOnly
  });

  it("publishes the pediatric humanoid materialization handoff in the public learner bundle without readiness claims", () => {
    const bundle = JSON.parse(readFileSync(new URL("../public/xr-assets/generated/peds_asthma_parent_anxiety_v1/learner-runtime-bundle.v1.json", import.meta.url), "utf8")) as {
      scenarioId: string;
      pedsHumanoidMaterializationHandoff?: {
        schemaVersion: string;
        scenarioId: string;
        assets: Array<{
          actorRole: string;
          runtimeAssetPath: string;
          provenanceManifestPath: string;
          realAnnyWeightsUsed: boolean;
          realismGrade: string;
          promotionStatus?: string;
          notEvidenceFor: string[];
        }>;
        productionReadinessClaimed: boolean;
        questReadinessClaimed: boolean;
        clinicalValidityClaimed: boolean;
        scoringValidityClaimed: boolean;
        claimBoundary: string;
      };
    };

    expect(bundle.scenarioId).toBe("peds_asthma_parent_anxiety_v1");
    expect(bundle.pedsHumanoidMaterializationHandoff).toMatchObject({
      schemaVersion: "openclinxr.peds-humanoid-materialization-handoff.v1",
      scenarioId: "peds_asthma_parent_anxiety_v1",
      productionReadinessClaimed: false,
      questReadinessClaimed: false,
      clinicalValidityClaimed: false,
      scoringValidityClaimed: false,
      claimBoundary: "local_generated_humanoid_candidate_metadata_not_runtime_or_production_readiness",
    });
    expect(bundle.pedsHumanoidMaterializationHandoff?.assets).toEqual([
      expect.objectContaining({
        actorRole: "patient",
        runtimeAssetPath: "/generated-humanoids/peds_patient_child.glb",
        provenanceManifestPath: "apps/ui-xr/public/generated-humanoids/peds_patient_child.provenance.json",
        realAnnyWeightsUsed: false,
        realismGrade: "B",
        promotionStatus: "runtime_candidate_not_realism_gate_pass",
        notEvidenceFor: expect.arrayContaining(["real_anny_model_output", "b_plus_visual_realism_gate", "quest_readiness"]),
      }),
      expect.objectContaining({
        actorRole: "anxious_parent",
        runtimeAssetPath: "/generated-humanoids/peds_anxious_parent.glb",
        provenanceManifestPath: "apps/ui-xr/public/generated-humanoids/peds_anxious_parent.provenance.json",
        realAnnyWeightsUsed: false,
        realismGrade: "B",
        promotionStatus: "runtime_candidate_not_realism_gate_pass",
        notEvidenceFor: expect.arrayContaining(["real_anny_model_output", "b_plus_visual_realism_gate", "quest_readiness"]),
      }),
      expect.objectContaining({
        actorRole: "nurse",
        runtimeAssetPath: "/generated-humanoids/peds_nurse_kevin.glb",
        provenanceManifestPath: "apps/ui-xr/public/generated-humanoids/peds_nurse_kevin.provenance.json",
        realAnnyWeightsUsed: false,
        realismGrade: "B",
        promotionStatus: "runtime_candidate_not_realism_gate_pass",
        notEvidenceFor: expect.arrayContaining(["real_anny_model_output", "b_plus_visual_realism_gate", "quest_readiness"]),
      }),
    ]);
  });

  it("exposes timed encounter progression and patient note evidence for station-to-station runs", () => {
    const mainSource = RUNTIME_SOURCE;
    const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    // 1466a091 moved the exam-flow intent state machine into runtime-state.ts
    // (canonical assembled-exam phase traces); main.ts keeps the call sites.
    // The fence follows the CODE: both timer reasons must still exist verbatim
    // in shipped runtime source.
    const examFlowSources = [
      mainSource,
      "" /* IS-91 Clause D: cross-package read removed */,
    ].join("\n");

    expect(mainSource).toContain("__openClinXrExamFlowEvidence");
    expect(mainSource).toContain("__openClinXrExamRunSummaryEvidence");
    expect(mainSource).toContain("configuredExamRunId");
    expect(mainSource).toContain(`openclinxr.patientNote.\${examRunId}.\${examScenarioId}`);
    expect(mainSource).toContain("configuredExamSequence");
    expect(mainSource).toContain("examEncounterSeconds");
    expect(mainSource).toContain("examNoteSeconds");
    expect(mainSource).toContain("patient-note-text");
    expect(mainSource).toContain("End encounter / start note");
    expect(mainSource).toContain("Submit note / next encounter");
    expect(mainSource).toContain("advanceExamFlowForElapsedTime");
    expect(mainSource).toContain("advanceExamNoteForElapsedTime");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): encounter_timer_elapsed_note_phase_started
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): note_timer_elapsed_patient_note_required
    expect(mainSource).toContain("examAutoAdvanceOnNoteTimeout");
    expect(mainSource).toContain("navigateToExamScenario");
    expect(mainSource).toContain("canAdvanceToNextEncounter");
    expect(mainSource).toContain("examFlowEvidence");
    expect(mainSource).toContain("examRunSummaryEvidence");
    // PHY12: the dead _recordExamRunStationOutcome wrapper (never called) was
    // deleted to pay for the readable direct-question wiring; the fence now
    // reads the live package call in main.
    expect(mainSource).toContain("createDirectActorUtteranceSubmit");
    expect(mainSource).toContain(`openclinxr.examRunSummary.\${examRunId}`);
    expect(mainSource).toContain(`Exam: \${examFlowEvidence.scenarioIndex + 1}/\${examFlowEvidence.totalScenarios}`);
    expect(mainSource).toContain(`Note: \${examFlowEvidence.noteTextLength} chars`);
    expect(mainSource).toContain("lastObservedLocomotionSummary");
    expect(mainSource).toContain("formatRuntimeLocomotionLine");
    // Exam form assembly lives in learner-exam-form-boot (#57 extract); main wires the boot call.
    expect(mainSource).toContain("bootLearnerExamFormFromApi");
    // moved to source-contract test in packages/openclinxr/xr-exam-flow (IS-91 Clause D): createLearnerExamFormRunState
    expect(mainSource).toContain("__openClinXrExamFormRunEvidence");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): persistExamFormRunQueueSnapshot
    expect(mainSource).toContain("createStationApiPersistenceSink");
    const bootSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package
    // moved to source-contract test in packages/openclinxr/exam-assembly (IS-91 Clause D): createMultiStationExamRuntime
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): applyExamFormBootPresentation
    // moved to source-contract test in packages/openclinxr/scenario-runtime (IS-91 Clause D): examEquivalenceGate
    expect(styles).toContain(".exam-flow-panel");
    expect(styles).toContain(".patient-note-text");
  });

  it("does not resize the renderer while an immersive headset session is presenting", () => {
    const mainSource = RUNTIME_SOURCE;

    expect(mainSource).toContain("renderer.xr.isPresenting");
    expect(mainSource.indexOf("renderer.xr.isPresenting")).toBeLessThan(mainSource.indexOf("renderer.setSize(width, height, false)"));
  });

  it("keeps desktop fallback controls wrapable on narrow viewports", () => {
    const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

    expect(styles).toContain("flex-wrap: wrap;");
    expect(styles).toContain(".runtime-panel");
    expect(styles).toContain("overflow-wrap: anywhere;");
    expect(styles).toContain(".trace-button");
    expect(styles).toContain("word-break: break-word;");
  });

  it("keeps the status strip translucent so the compositor draws no mirrored bar at the top of the play view (P2)", () => {
    const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    const stripRules = [...styles.matchAll(/\.status-strip\s*\{([^}]*)\}/gu)].map((m) => m[1] ?? "");
    const stripRule = stripRules.find((rule) => rule.includes("background:")) ?? "";
    const background = stripRule.match(/background:\s*([^;]+);/u)?.[1] ?? "";
    const alpha = background.match(/rgba\(\d+,\s*\d+,\s*\d+,\s*([\d.]+)\)/u)?.[1];
    expect(alpha, `status strip background must be translucent rgba, got "${background}"`).toBeDefined();
    expect(Number(alpha)).toBeLessThan(1);
  });

  it("renders clinical text and controller affordances inside the immersive scene", () => {
    // Scene-cue panels live in @openclinxr/xr-scene-cues (shrink extract); the fence follows the code.
    const mainSource = RUNTIME_SOURCE;

    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): CanvasTexture
    expect(mainSource).toContain("createReadableVrTextPanel");
    expect(mainSource).toContain("iwsdkStationSceneObjects.clinicalPanel");
    expect(mainSource).toContain("clinicalPanelLinesForSelectedStation");
    expect(mainSource).toContain("clinicalPanel.update(clinicalPanelLinesForSelectedStation())");
    // The scene-object prefix is read through a context accessor since the asset-loading
    // extract, so the fence asserts the OBJECT NAME, which is its subject, not the accessor.
    expect(mainSource).toMatch(/[Pp]refix\(\)\}\.locomotion-rig/u);
    expect(mainSource).toContain("iwsdkStationSceneObjects.dialoguePanel");
    expect(mainSource).toContain("iwsdkStationSceneObjects.actorRealismPanel");
    expect(mainSource).toContain("iwsdkStationSceneObjects.inputPanel");
    expect(mainSource).toContain("Actor Realism Requirements");
    expect(mainSource).toContain("formatActiveActorRealismRequirementLines");
    // speech-hud-formatting source guard lives in packages/openclinxr/xr-dialogue/src/speech-hud-formatting.source-contract.test.ts (IS-91 Clause D)
    expect(mainSource).toContain("active_dialogue_actor_realism_requirements_visible_for_adversarial_review");
    expect(mainSource).toContain("renderer.xr.getController");
    expect(mainSource).toContain("XRControllerModelFactory");
    expect(mainSource).toContain("renderer.xr.getControllerGrip");
    expect(mainSource).toMatch(/[Pp]refix\(\)\}\.controller-ray/u);
    expect(mainSource).toContain('"select"');
    expect(mainSource).toContain("xr_controller_select");
    expect(mainSource).toContain("completeNextTraceActionFromXrSelect");
    expect(mainSource).toContain("iwsdkStationSceneObjects.controllerGripLeft");
    expect(mainSource).toContain("iwsdkStationSceneObjects.controllerGripRight");
    expect(mainSource).toContain("openClinXrIwsdkStableObjectName");
    expect(mainSource).toMatch(/[Pp]refix\(\)\}\.controller-grip/u);
  });

  it("raises and offsets in-scene text panels for clearer desktop visual QA", () => {
    // Clinical panel geometry moved to @openclinxr/xr-scene-cues scene-panels.ts (shrink extract).
    const mainSource = RUNTIME_SOURCE;

    expect(mainSource).toContain("clockMesh.position.set(0.9, 3.35, -1.2)");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): panel.mesh.position.set(-1.55, 2.62, -1.42)
    expect(mainSource).toContain("dialoguePanel.mesh.position.set(0.85, 2.58, -1.42)");
    expect(mainSource).toContain("inputPanel.mesh.position.set(1.6, 1.32, -1.08)");
    expect(mainSource).toContain("inputPanel.mesh.rotation.y = -0.42");
  });

  it("adds local mesh hand models with primitive fallback and experimental locomotion affordances", () => {
    // #91: clinical idle arm hang + joint aliases live in clinical-idle-posture.ts (shrink extract).
    // Capture/evidence literals moved to @openclinxr/xr-capture-evidence (shrink extract).
    // Locomotion/portal-trail/role-posture subsystem moved to @openclinxr/xr-locomotion (shrink extract).
    const mainSource = RUNTIME_SOURCE;
    const runtimeStateSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package

    expect(mainSource).toContain("XRHandModelFactory");
    expect(mainSource).toContain("renderer.xr.getHand");
    expect(mainSource).toContain("GLTFLoader");
    expect(mainSource).toContain("LoadingManager");
    expect(mainSource).toContain("localHandMeshPath");
    expect(mainSource).toContain("meshLoadingManager.onError");
    expect(mainSource).toContain("onMeshLoadError");
    expect(mainSource).toContain("handAssetLoadErrors");
    expect(mainSource).toContain('recordBootPhase("hand_mesh_asset_load_failed"');
    expect(mainSource).toContain("handModelFactory.setPath(localHandMeshPath)");
    expect(mainSource).toContain("meshHandModelProfile");
    expect(mainSource).toContain("createHandModel(hand, meshHandModelProfile)");
    expect(mainSource).toContain("primitiveHandModelProfile");
    expect(mainSource).toContain("createHandModel(hand, primitiveHandModelProfile)");
    expect(mainSource).toContain("activeHandRepresentationKind");
    expect(mainSource).toContain("meshHandRepresentationKind");
    expect(mainSource).not.toContain('createHandModel(hand, "boxes")');
    expect(mainSource).not.toContain("cdn.jsdelivr.net");
    expect(mainSource).not.toContain("@webxr-input-profiles/assets");
    expect(mainSource).toMatch(/[Pp]refix\(\)\}\.hand-model/u);
    expect(mainSource).toContain("installHandModelsOnce");
    expect(mainSource).toContain("handModelStatus");
    expect(mainSource).toContain("__openClinXrBootEvidence");
    expect(mainSource).toContain("applyLocomotion");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): readXrGamepadLocomotion
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): readXrHandGestureLocomotion
    expect(mainSource).toContain("sampleRoomScalePose");
    expect(mainSource).toContain("previousRoomScalePose");
    expect(mainSource).toContain("roomScalePose");
    expect(mainSource).toContain("Movement: room-scale walking, thumbstick, keyboard, or armed hand gesture");
    expect(mainSource).toContain(`Speech affect: \${formatHumanoidSpeechAffectEvidence`);
    expect(mainSource).toContain("emotion-transition-cue-present");
    // moved to source-contract test in packages/openclinxr/xr-actor-dialogue (IS-91 Clause D): scenarioDialogueEmotionContext
    expect(mainSource).toContain("consumeLiveActorTurn");
    expect(mainSource).toContain("plan.dialogueEmotionTo");
    // moved to source-contract test in packages/openclinxr/scenario-fixtures (IS-91 Clause D): case_definition_driven_expression_selection
    expect(mainSource).toContain("openclinxrCaptureMode");
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): suppressed_mismatched_placeholder_environment_for_case_defin
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): mismatched_placeholder_equipment_glb_suppressed
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): semantic_pediatric_equipment_cues_visible
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation-evidence (IS-91 Clause D): emotionSource: speech.emotionContext.source
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): humanoidSourceComparator
    expect(mainSource).toContain("peds_anny_mpfb2_eye_rig_patient");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): peds_anny_school_age_mpfb2_eye_patient
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): peds_anny_comfy_masked_skin
    expect(mainSource).toContain("peds_anny_real_garment_patient");
    expect(mainSource).toContain("peds_anny_real_garment_parent");
    expect(mainSource).toContain("peds_anny_real_garment_nurse");
    expect(mainSource).toContain("ed_anny_real_garment_patient");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): /cagematch/anny-mpfb2-eye-rig/current/peds_patient_child_mpf
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): /cagematch/anny-school-age/current/peds_patient_child_mpfb2_
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): /cagematch/anny-real-garment/current/peds_patient_child_real
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): /cagematch/anny-real-garment/current/ed_chest_pain_patient_r
    expect(mainSource).toContain("/generated-humanoids/peds_anxious_parent.glb");
    expect(mainSource).toContain("/generated-humanoids/peds_nurse_kevin.glb");
    // #314: parent/nurse comparators cast patient → child and role → role GLB (split cast —
    // patient must never resolve to the parent/nurse asset).
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): humanoidSourceComparator === "peds_anny_real_garment_parent"
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): return "/generated-humanoids/peds_patient_child.glb"
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): return "/generated-humanoids/peds_anxious_parent.glb"
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): humanoidSourceComparator === "peds_anny_real_garment_nurse"
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): return "/generated-humanoids/peds_nurse_kevin.glb"
    expect(mainSource).toContain("applyRealGarmentEvidenceSurfaces");
    // cyan evidence restricted to separate real garment meshes only — never anny_base role clothing slots
    expect(mainSource).toContain("openclinxr_real_garment|real_garment_from_phenotype");
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): role_mesh_clothing
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): anny_base_role_clothing_material_not_real_garment_evidence_s
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): static_bind_shape_reparent_for_sleeve_deform_capture_no_axis
    expect(mainSource).not.toContain("bounds_based_clothing_region_fallback");
    expect(mainSource).not.toContain("bounds_based_force_highlight_parent_nurse_capture");
    // moved to source-contract test in packages/openclinxr/xr-actor-dialogue (IS-91 Clause D): realGarmentParentAssetPath
    // moved to source-contract test in packages/openclinxr/xr-actor-dialogue (IS-91 Clause D): realGarmentNurseAssetPath
    expect(mainSource).toContain("clean_peds_anny_real_garment_parent_source_comparator_full_body_candidate_capture");
    expect(mainSource).toContain("clean_peds_anny_real_garment_nurse_source_comparator_full_body_candidate_capture");
    expect(mainSource).toContain("isRealGarmentSleeveDeformCapture");
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): garment-sleeve
    expect(mainSource).toContain("sleeve-deform");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): openClinXrSleeveDeformEvidence
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): skinned_garment_sleeves_from_phenotype_garmentLayers
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): parent_cardigan_casual_top
    // moved to source-contract test in packages/openclinxr/scenario-fixtures (IS-91 Clause D): nurse_scrub
    // framing-polish-parent-nurse-garment-ui-xr-v1: clean path + controller hide + Y-up garment orient
    expect(mainSource).toContain("isRealGarmentSleeveDeformCapture()");
    expect(mainSource).toContain("hidden_xr_controller_for_clean_humanoid_garment_capture");
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): openClinXrGarmentYUpOrientApplied
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): baked_neg_x_90_static_reparent_for_sleeve_deform_capture
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): openClinXrGarmentSkinDetachedForCapture
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): y_up_capture_evidence
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation-evidence (IS-91 Clause D): separate deforming 3D sleeves
    expect(mainSource).toContain("pedsAsthmaPatientBundleVisemeUtterance");
    expect(mainSource).toContain("openClinXrVisemeTimelineComparatorEvidence");
    expect(mainSource).toContain("resolvePedsAdaptiveDialogueBranch");
    expect(mainSource).toContain("__openClinXrPedsAdaptiveDialogueEvidence");
    // moved to source-contract test in packages/openclinxr/xr-actor-dialogue (IS-91 Clause D): schoolAgePatientAssetPath
    // moved to source-contract test in packages/openclinxr/xr-actor-dialogue (IS-91 Clause D): realGarmentPatientAssetPath
    expect(mainSource).toContain("__openClinXrMouthGazePoseComparatorEvidence");
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation-evidence (IS-91 Clause D): recordMouthGazePoseComparatorEvidence
    expect(mainSource).toContain("glb_morph_target_timeline_from_bundle_dialogue_with_emotion_transition");
    expect(mainSource).toContain("bundle_dialogue_adaptive_branch");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): /cagematch/anny-comfy-masked-skin/current/peds_anxious_paren
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): /cagematch/anny-comfy-masked-skin/current/peds_nurse_kevin.g
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): source_materials_preserved_for_clean_comparator_capture_no_r
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): source_pose_preserved_for_clean_comparator_capture_no_runtim
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): source_comparator_fixed_pose_sampled
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): source_comparator_animation_suppressed
    expect(mainSource).toContain("clean_humanoid_source_comparator_full_body_candidate_capture");
    expect(mainSource).toContain("hidden_for_clean_humanoid_source_comparator_capture");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): frustum_culling_disabled_for_clean_source_comparator_capture
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): mpfb-ob-patient-aisha-rigged-candidate.glb
    expect(mainSource).toContain("isPediatricAsthmaRuntimeScenario");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): pediatric_asthma_hunched_work_of_breathing_pose_cue
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): pediatric_patient_case_role_distinct_from_adult_actor_pose_c
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): applyHumanoidJointRotationsByAlias
    // moved to source-contract test in packages/openclinxr/xr-pose (IS-91 Clause D): mixamorigleftarm
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): pediatric-patient-left-arm-hunched-breathing-pose-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): nurse-reaching-to-oxygen-equipment-pose-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): parent-supportive-hand-to-chest-pose-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): configureSemanticRolePoseOverlay
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): semantic_role_pose_overlay_hidden_unless_affordance_or_debug
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): pediatric-small-stature-band-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): nurse-scrub-v-neck-role-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): parent-civilian-shoulder-bag-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): pediatric-nebulizer-mask-face-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): pediatric-oxygen-tubing-work-of-breathing-cue
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): nurse_adult_clinical_silhouette_cue
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): nurse_asymmetric_equipment_attention_pose_cue
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): adult_family_member_silhouette_cue
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): parent_asymmetric_anxiety_pose_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): family-parent-hand-to-chest-anxiety-cue
    expect(mainSource).toContain("__openClinXrRoleDistinctHumanoidCueEvidence");
    expect(mainSource).toContain("recordRoleDistinctHumanoidCue");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): pediatric_nebulizer_mask_face_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): family_parent_hand_to_chest_anxiety_cue
    expect(mainSource).toContain("__openClinXrPediatricRespiratoryEquipmentCueEvidence");
    expect(mainSource).toContain("addPediatricRespiratoryEquipmentCues");
    expect(mainSource).toContain("generated-equipment-slot");
    // #140 — equipment is manifest-driven (planStationEquipmentMounts), not hardcoded ED slots.
    expect(mainSource).toContain("planStationEquipmentMounts");
    expect(mainSource).toContain("manifest_declared_equipment_mount");
    expect(mainSource).toContain("buildDeclaredEquipmentGeometry");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): pediatric_nebulizer_mask_readability_cue
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): oxygen_wall_port_round_connector_cue
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): pulse_ox_finger_clip_readability_cue
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): low_translucent_pediatric_bed_rail_cue
    expect(mainSource).toContain("__openClinXrRuntimeHumanoidActingCueEvidence");
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): pediatricAsthmaActingOverlayForSlot
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): pediatric_asthma_visible_work_of_breathing_idle_cue
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): pediatric_patient_idle_gaze_alternates_parent_nurse_learner
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation-evidence (IS-91 Clause D): recordRuntimeHumanoidActingCueEvidence
    expect(mainSource).toContain("__openClinXrCaseDefinedHumanoidPerformanceContractEvidence");
    expect(mainSource).toContain("buildCaseDefinedHumanoidPerformanceContractEvidence");
    expect(mainSource).toContain("scenarioId = selectedScenarioId()");
    expect(mainSource).toContain("scenarioBank.find((candidate) => candidate.scenarioId === scenarioId)");
    // #114: humanoid performance contract keys on the learner-selected station, not a foreign
    // fallback bundle.scenarioId (old assertion used encounterRuntimeAssetBundle.scenarioId).
    expect(mainSource).toContain("buildPackageCaseDefinedHumanoidPerformanceContractEvidence(selectedScenarioId())");
    expect(mainSource).toContain("formatPackageCaseDefinedHumanoidPerformanceContractEvidence");
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): case humanoid contract \${evidence.actorCount} actors
    // moved to source-contract test in packages/openclinxr/scenario-fixtures (IS-91 Clause D): case_definition_humanoid_performance_metadata_only
    // The xr-trace-readiness extract passes this through a context accessor rather than
    // reading the global inline: main.ts owns the state, the package reads it at call time.
    // The fence asserts the WIRING, which is what it was always for.
    expect(mainSource).toMatch(/__openClinXrCaseDefinedHumanoidPerformanceContractEvidence/u);
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): xr_room_scale
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): room_scale_keyboard_thumbstick_and_hand_gesture_dolly
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): localHandMeshPath = "/xr-hands/generic-hand/"
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): meshHandModelProfile = "mesh"
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): meshHandRepresentationKind = "mesh"
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): HAND_GESTURE_DWELL_MS
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): HAND_PINCH_DISTANCE_THRESHOLD_METERS
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): handGestureLocomotionOriginMeters
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): handGestureRelativeOffsetMeters
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): isXrHandPinching
    expect(mainSource).not.toContain("inputState?.pinching");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): other_locomotion_source_active
    expect(mainSource).toContain("Gesture: armed");
    expect(mainSource).toContain("Trace hand select");
    expect(mainSource).toContain("xr_hand_select");
    expect(mainSource).toContain("Trace interaction");
    expect(mainSource).toContain("__openClinXrTraceInteractionEvidenceSummary");
    expect(mainSource).toContain("buildXrTraceInteractionEvidenceSummary");
    // moved to source-contract test in packages/openclinxr/review-workflow (IS-91 Clause D): summary.claimBoundary
    expect(mainSource).toContain("classifyXrSelectSource");
    expect(mainSource).toContain("event.data");
    expect(mainSource).toContain("formatCaptureReadinessStatus");
    expect(mainSource).toContain("Capture:");
    expect(mainSource).toContain("rep ${inputEvidence.handRepresentationKind");
    expect(mainSource).toContain("createXrHandSelectState");
    expect(mainSource).toContain("maybeCompleteTraceActionFromHandSelect");
    expect(mainSource).toContain("xr_hand_gesture");
    expect(mainSource).toContain("xrHandGestureState");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): locomotionDiagnostics
    expect(mainSource).toContain("formatLocomotionDiagnosticSummary");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): gamepadSources
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): pinchDistanceMeters
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): movementCrossedDeadzone
    expect(mainSource).toContain("fallbackAnimationLoop");
    expect(mainSource).toContain("immersiveFramesObserved");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): previewFramesObserved
    expect(mainSource).toContain("__openClinXrInputEvidence");
    expect(existsSync(new URL("../public/xr-hands/generic-hand/left.glb", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../public/xr-hands/generic-hand/right.glb", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../public/xr-hands/generic-hand/LICENSE.md", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../public/xr-hands/generic-hand/PROVENANCE.md", import.meta.url))).toBe(true);
  });

  it("keeps local hand mesh asset hashes aligned with reviewed provenance", () => {
    const provenance = readFileSync(new URL("../public/xr-hands/generic-hand/PROVENANCE.md", import.meta.url), "utf8");

    for (const [fileName, expectedHash] of Object.entries(genericHandAssetHashes)) {
      const asset = readFileSync(new URL(`../public/xr-hands/generic-hand/${fileName}`, import.meta.url));
      const actualHash = createHash("sha256").update(asset).digest("hex");

      expect(actualHash).toBe(expectedHash);
      expect(provenance).toContain(`generic-hand/${fileName}\` | \`${expectedHash}\``);
    }
  });

  it("keeps generated scene asset hashes aligned with local fixture provenance", () => {
    const humanoidProvenance = readFileSync(new URL("../public/xr-assets/humanoids/PROVENANCE.md", import.meta.url), "utf8");
    const equipmentProvenance = readFileSync(new URL("../public/xr-assets/medical-equipment/PROVENANCE.md", import.meta.url), "utf8");
    const environmentProvenance = readFileSync(new URL("../public/xr-assets/environment/PROVENANCE.md", import.meta.url), "utf8");

    for (const [fileName, expectedHash] of Object.entries(generatedSceneAssetHashes)) {
      const assetUrl = new URL(`../public/xr-assets/${fileName}`, import.meta.url);
      if (existsSync(assetUrl)) {
        const asset = readFileSync(assetUrl);
        const actualHash = createHash("sha256").update(asset).digest("hex");
        expect(actualHash).toBe(expectedHash);
      }
      expect(`${humanoidProvenance}\n${equipmentProvenance}\n${environmentProvenance}`).toContain(expectedHash);
    }
  });

  it("exposes a local manual-performance evidence export panel", () => {
    // Trace/readiness panel bodies live in @openclinxr/xr-trace-readiness (shrink extract);
    // the runtime strings still ship, so the fence follows the code.
    const mainSource = RUNTIME_SOURCE;
    const runtimeStateSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package

    expect(runtimeStateSource).toContain("buildManualPerformanceCaptureSummary");
    expect(mainSource).toContain("__openClinXrManualPerformanceCaptureSummary");
    expect(mainSource).toContain("__openClinXrTraceActionHandoffEvidence");
    expect(mainSource).toContain("formatLocomotionPathQuality");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): path_shape_probe_only
    expect(mainSource).toContain("manual-evidence-json");
    expect(mainSource).toContain("copy-evidence-button");
    expect(mainSource).toContain("evidence-trace");
    expect(mainSource).toContain("evidence-scene-assets");
    expect(mainSource).toContain("formatSceneAssetEvidenceStatus");
    expect(mainSource).toContain("evidence-actor-player");
    expect(mainSource).toContain("formatActorPlayerRuntimeMetadataSummary");
    expect(mainSource).toContain("__openClinXrActorPlayerRuntimeMetadataSummary");
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): review-only actor-player metadata
    expect(mainSource).toContain("local_deterministic_non_scene");
    expect(mainSource).toContain("not_scene_executed");
    expect(mainSource).toContain("ui_xr_actor_player_metadata_only_not_runtime_execution");
    expect(mainSource).toContain("__openClinXrPedsActorPlayerRuntimePlaybackEvidence");
    // moved to source-contract test in packages/openclinxr/xr-actor-dialogue (IS-91 Clause D): local_desktop_preview_from_bundle_dialogue_or_actor_player_s
    // moved to source-contract test in packages/openclinxr/xr-actor-dialogue (IS-91 Clause D): local_actor_player_runtime_preview_not_readiness
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): live preview
    expect(mainSource).toContain("real_anny_model_output");
    expect(mainSource).toContain("b_plus_visual_realism_gate");
    expect(mainSource).toContain("evidence-validation");
    expect(mainSource).toContain("updateManualEvidencePanel");
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): hand rep
    expect(mainSource).toContain("attempt");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): frameStatsFresh
    expect(mainSource).toContain("formatTechnicalGapStatus");
    expect(mainSource).toContain("technicalGaps");
    expect(mainSource).toContain("window.setInterval(updateManualEvidencePanel, 1000)");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): manualPerformanceDraft
    expect(mainSource).toContain("__OPENCLINXR_UI_XR_APP_METADATA__");
    expect(mainSource).toContain("buildRuntimeReproducibilityEvidence");
    expect(mainSource).toContain("buildXrRuntimeReadinessDecision");
    expect(mainSource).toContain("buildXrTraceActionHandoffEvidence");
    expect(mainSource).toContain("__openClinXrRuntimeReadinessDecision");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): traceActionHandoffEvidence
    expect(mainSource).toContain("posture-launch");
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): learner launch blocked
    expect(runtimeStateSource).toContain("buildManualPerformanceReproducibility");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): browser_reported_metadata_not_device_firmware_proof
    expect(runtimeStateSource).toContain("manualValidationReady");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): frame_stats_stale_or_unsampled
    expect(runtimeStateSource).toContain("formatManualEvidenceCopyStatus");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): Clipboard unavailable
    expect(mainSource).toContain("examFlowStore.getCopyDisposition");
    expect(mainSource).toContain("navigator.clipboard.writeText");
  });

  it("plays peds actor-player sample turns through live humanoid speech and affect controls without promoting readiness", () => {
    const mainSource = RUNTIME_SOURCE;

    expect(mainSource).toContain("schedulePedsActorPlayerRuntimePlaybackIfReady");
    expect(mainSource).toContain("triggerPedsActorPlayerRuntimeTurnForTrace");
    // moved to source-contract test in packages/openclinxr/xr-actor-dialogue (IS-91 Clause D): playPedsActorPlayerRuntimeSequence
    // #557: the parent's mixer clip is the CC0 seated talking bind (was openclinxr_retarget_cmu_07_01_walk).
    expect(mainSource).toContain("openclinxr_retarget_seated_talking_cc0");
    // Remaining cross-package playback/animation/trace-readiness source-contract assertions
    // live in owning packages (IS-91 Clause D): xr-actor-dialogue, xr-humanoid-animation,
    // xr-trace-readiness.
  });

  it("surfaces runtime provider and mode evidence without adding remote dependencies", () => {
    const mainSource = RUNTIME_SOURCE;
    const runtimeStateSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package
    // Capture-evidence recorders moved to @openclinxr/xr-capture-evidence (shrink extract).
    const captureSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package
    const traceReadinessProviderSource = [
      "" /* IS-91 Clause D: cross-package read removed */,
      "" /* IS-91 Clause D: cross-package read removed */,
      "" /* IS-91 Clause D: cross-package read removed */,
    ].join("\n");
    const providerSources = `${mainSource}\n${captureSource}\n${traceReadinessProviderSource}`;

    expect(runtimeStateSource).toContain("buildRuntimeEvidencePosture");
    expect(mainSource).toContain("__openClinXrRuntimeEvidencePosture");
    expect(mainSource).toContain("runtime-posture-grid");
    expect(mainSource).toContain("posture-model");
    expect(mainSource).toContain("posture-voice");
    expect(mainSource).toContain("posture-quest");
    expect(mainSource).toContain("posture-mr");
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): readRuntimeActorEquipmentMaterializationGate(bundle)
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): actor/equipment materialization blocked
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): materialization evidence slots
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): actorEquipmentMaterializationGate: RuntimeActorEquipmentMate
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): materializationEvidenceAttachmentSummary: RuntimeMaterializa
    expect(mainSource).toContain("Mock model/voice active");
  });

  it("names station scene objects for future IWSDK scene hierarchy checks", () => {
    // Reads main.ts TOGETHER WITH extracted runtime modules rather than main.ts alone. #85 split
    // `resolveLocalHumanoidRuntimeAssetFileName` into humanoid-runtime-asset-url.ts; #91 split
    // clinical idle arm hang into clinical-idle-posture.ts; #185 split room-prop builder routing
    // into room-prop-geometry.ts. main.ts is under a shrink-only ratchet and will keep being
    // split, so the check follows the CODE.
    //
    // Strength is unchanged: every string below must still appear verbatim in shipped runtime source.
    const mainSource = RUNTIME_SOURCE;
    const runtimeStateSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package

    expect(mainSource).toContain("scene.name = iwsdkStationSceneObjects.stationRoot");
    // patient.name assertion lives in xr-station-room/src/actor-staging.source-contract.test.ts (IS-91 Clause D)
    expect(mainSource).toContain("iwsdkStationSceneObjects.ecgCart");
    expect(mainSource).toContain("iwsdkStationSceneObjects.ivPoleWithPump");
    // #140 — slots named by equipmentId; ED bay still uses IWSDK names for ECG/IV GLBs.
    // The ${} is the SUBJECT: this asserts the runtime contains that template literal, so
    // interpolating it here would break the assertion. The suppression must sit on the line
    // directly above the offending one, with its reason on the same line.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal is what is asserted
    expect(mainSource).toContain("generated-equipment-slot.${item.equipmentId}");
    // The loader moved to @openclinxr/xr-asset-loading and its slot parameter was renamed
    // there; the fence asserts the loader takes a scene slot, not what the parameter is called.
    // W0-CAM-P deleted the dead _ wrapper; the fence now reads the live call.
    expect(mainSource).toMatch(/loadPackageGeneratedEquipmentIntoSceneSlot\(\s*assetLoadingContext\(\),\s*\w*[Ss]lot/u);
    // moved to source-contract test in packages/openclinxr/asset-registry (IS-91 Clause D): ecg-cart-12-lead.glb
    // moved to source-contract test in packages/openclinxr/asset-registry (IS-91 Clause D): iv-pole-with-pump.glb
    // W0-CAM-P deleted the dead ui-xr wrapper; ui-xr reaches the env load via xr-station-room (index-mod.ts:325), so the fence reads that call.
    // station-room index-mod source guard lives in packages/openclinxr/xr-station-room/src/index-mod.source-contract.test.ts (IS-91 Clause D)
    expect(mainSource).toContain("__openClinXrSceneAssetEvidence");
    expect(mainSource).toMatch(/sceneAssetEvidence:\s*\(\)\s*=>\s*window\.__openClinXrSceneAssetEvidence|sceneAssetEvidence: window\.__openClinXrSceneAssetEvidence/u);
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): cameraFramingCue
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): visualFidelityCueIds
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): generated_humanoid_face_hair_eyes_scrubs_shoes_cue
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): generated_humanoid_generator_native_front_orientation_preser
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): humanoid_interaction_target_decluttered
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): generated_humanoid_facial_features_unobscured
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): visible_runtime_mouth_eye_expression_cues
    expect(mainSource).toContain("createHumanoidExpressionCue");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): visible_runtime_mouth_shape_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): visible_runtime_eye_focus_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): visible_runtime_eyebrow_jaw_cheek_cue
    expect(mainSource).toContain("activeExpressionCueIds");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): activeBodyMotionCueIds
    expect(mainSource).toContain("activeBodyMotionIntensity");
    expect(mainSource).toContain("activeBodyMotionMode");
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): openClinXrBodyMotionCue
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): scenario_dialogue_body_lean_cue
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): emotion_microstep_weight_shift_cue
    expect(mainSource).toContain("__openClinXrExamineeLocomotionEvidence");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): structured_examinee_locomotion_path_evidence
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): examinee_runtime_position_ring_cue
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): hidden_in_scene_only_visual_review_while_locomotion_evidence
    expect(mainSource).toContain("__openClinXrEnvironmentStateEvidence");
    expect(mainSource).toContain("updateEnvironmentStateForTrace");
    expect(mainSource).toContain("runtimeEquipmentIdsForTraceTag");
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): oxygen_wall_port_runtime_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): nebulizer_mask_runtime_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): work_of_breathing_runtime_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): inhaler_spacer_history_runtime_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): asthma_trigger_history_runtime_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): pediatric_escalation_runtime_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): urgent_family_support_runtime_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): pediatric_empathy_deescalation_runtime_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): child_parent_reassurance_runtime_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): patient_note_runtime_completion_attention
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): faculty_review_handoff_runtime_attention
    expect(mainSource).toContain("parent_chair");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): oxygen_started
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): bronchodilator_in_progress
    expect(mainSource).toContain("applyEnvironmentStateVisuals");
    expect(mainSource).toContain("environmentReactiveProps");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): activePropIds
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): environmentalRealismCueIds
    expect(mainSource).toContain("roomEnvironmentalRealismCueIds");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): alarmCueMode
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): environmentMotionCueMode
    expect(mainSource).toContain("updateEnvironmentRealismAnimations");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): deterministic_visual_pulse
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): openClinXrBaseY
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): openClinXrBaseColorHex
    expect(mainSource).toContain("emissiveIntensity");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): visual_only_no_audio
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): openClinXrVisualAlarmCue
    expect(mainSource).toContain("Reactive room state");
    expect(mainSource).toContain("room-state-summary");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): local_trace_tied_environment_state
    expect(mainSource).toContain("recordSceneAssetStatus");
    expect(mainSource).toContain("createEdChestPainLocalLearnerRuntimeAssetBundle");
    expect(mainSource).toContain("defaultStaticGeneratedLearnerRuntimeAssetBundleScenarioId");
    expect(mainSource).toContain("selectedScenarioId");
    // moved to source-contract test in packages/openclinxr/xr-station (IS-91 Clause D): openclinxrScenarioId
    expect(mainSource).toContain("shouldUseStaticGeneratedBundleForVisualReview");
    expect(mainSource).toContain("static_generated_visual_review_only_learner_use_blocked");
    expect(mainSource).toContain("runtimePatientActorId");
    expect(mainSource).toContain("runtimeClinicalTeamActorId");
    expect(mainSource).toContain("runtimeFamilyActorId");
    expect(mainSource).toContain("initializeStaticGeneratedLearnerRuntimeAssetBundle");
    expect(mainSource).toContain("initializeLearnerRuntimeAssetBundle");
    expect(mainSource).toContain("getLearnerRuntimeAssetBundle");
    expect(mainSource).toContain("learnerRuntimeAssetBundleId");
    expect(mainSource).toContain("runtimeAssetBundleId");
    expect(mainSource).toContain("openclinxr.scenarioId");
    expect(mainSource).toContain("__openClinXrSelectedRuntimeAssetBundleId");
    expect(mainSource).toMatch(/__openClinXrSelectedRuntimeAssetBundleId/u);
    expect(mainSource).toContain("learner_runtime_asset_bundle_loaded");
    expect(mainSource).toContain("learner_runtime_asset_bundle_static_generated_loaded");
    expect(mainSource).toContain("learner_runtime_asset_bundle_fallback");
    expect(mainSource).toContain("resolveRuntimeAssetUrl");
    expect(mainSource).toContain("resolveEmulatorRuntimeAssetUrl");
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): /xr-assets/humanoids/\${resolveLocalHumanoidRuntimeAssetFile
    expect(mainSource).toContain(`/xr-assets/environment/\${resolveLocalEnvironmentRuntimeAssetFileName(fileName)}`);
    expect(mainSource).toContain(`/xr-assets/medical-equipment/\${resolveLocalEquipmentRuntimeAssetFileName(fileName)}`);
    expect(mainSource).toContain("isScenarioSpecificRuntimeFixtureForSelectedScenario");
    expect(mainSource).toContain("pediatric_urgent_care_bay_environment");
    expect(mainSource).toContain("runtimeEquipmentSlotsByAssetId");
    expect(mainSource).toContain("applyRuntimeEquipmentTraceVisuals");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): equipment-trace-active
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): openClinXrRuntimeEquipmentAssetId
    // moved to source-contract test in packages/openclinxr/xr-scene (IS-91 Clause D): resolveLocalHumanoidRuntimeAssetFileName
    expect(mainSource).toContain("resolveLocalEnvironmentRuntimeAssetFileName");
    expect(mainSource).toContain("resolveLocalEquipmentRuntimeAssetFileName");
    expect(mainSource).toContain("findRuntimeActorAsset");
    expect(mainSource).toContain("findRuntimeEquipmentAsset");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): generated_equipment_asset_loaded
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): generated_equipment_asset_load_failed
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): generated_environment_asset_loaded
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): generated_environment_asset_load_failed
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): loadGeneratedHumanoidIntoActorSlot(
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): humanoid.rotation.y = 0
    expect(mainSource).toContain("isHumanoidMouthGazePoseReviewCaptureMode");
    expect(mainSource).toContain("isDynamicGeneratedEncounterSceneMode");
    expect(mainSource).toContain("isGeneratedSceneOverviewCaptureMode");
    expect(mainSource).toContain("generated_scene_overview_multi_actor_dynamic_encounter_capture");
    expect(mainSource).toContain("generated_scene_overview_multi_actor_dynamic_encounter_capture_clinical_focus");
    expect(mainSource).toContain("shouldShowRuntimeAffordanceMarkers");
    expect(mainSource).toContain("shouldShowPrimitiveAssetFallbacks");
    expect(mainSource).toContain("shouldShowInSceneEvidencePanels");
    expect(mainSource).toContain("shouldShowActorRealismRequirementPanel");
    expect(mainSource).toContain("active_actor_realism_panel_hidden_until_trace_selected");
    expect(mainSource).toContain("shouldShowInSceneIdentityLabels");
    expect(mainSource).toContain("isSceneOnlyVisualReviewCaptureMode");
    expect(mainSource).toContain("scene-only-visual-review");
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): hidden_when_scene_manifest_and_generated_environment_supply_
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): hidden_in_generated_encounter_scene_unless_affordance_eviden
    expect(mainSource).toContain("hidden_in_generated_encounter_scene_unless_fallback_debug_capture");
    expect(mainSource).toContain("hidden_in_generated_encounter_scene_unless_panel_evidence_capture");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): hidden_in_generated_encounter_scene_unless_identity_debug_ca
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): dynamic_encounter_world_floor_from_environment_descriptor
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): buildStationEnvironment
    expect(mainSource).toContain("resolveActiveEnvironmentId");
    expect(mainSource).toContain("isHumanoidFaceDetailCaptureMode");
    expect(mainSource).toContain("humanoid_face_lip_eye_detail_capture");
    expect(mainSource).toContain("humanoidDialogueDurationMs");
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): Math.max(baseDurationMs, 45_000)
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): generated_humanoid_asset_loaded
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): generated_humanoid_asset_load_failed
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): procedural_dialogue_expression_gaze_fallback
    expect(mainSource).toContain("runtimeGeneratedSceneObjectName(bundleModel)");
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): runtimeGeneratedSceneObjectName(bundle.environment)
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): runtimeGeneratedSceneObjectName(patientRuntimeHumanoidAsset)
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): runtimeGeneratedSceneObjectName(nurseRuntimeHumanoidAsset)
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): runtimeGeneratedSceneObjectName(spouseRuntimeHumanoidAsset)
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): sceneObjectName: options.objectName
    // Actor-slot mounts live in @openclinxr/xr-station-room actor-staging.ts; the fence
    // follows the code (same posture as the room-prop and loader fences above).
    expect(mainSource).toContain("stageStationActors(");
    expect(mainSource).toContain("humanoidAssetForSlot: (slotKind)");
    expect(mainSource).toContain('actorIdForSlot: (slotKind)');
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): defaultPatientActorPlacement,
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): applyStagedPatientRootTransform({
    // actor-staging/runtime-actor-placement position assertions live in xr-station-room source-contract tests (IS-91 Clause D)
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): ctx.actorPlacement(clinicalActorId
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): ctx.actorPlacement(familyActorId
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): nameplateLabelForSlot(ctx, "primary_patient", patientPlaceme
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): nameplateLabelForSlot(ctx, "clinical_team", nursePlacement.l
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): nameplateLabelForSlot(ctx, "family_or_observer", spousePlace
    expect(mainSource).toContain("resolvedCaseActorName");
    // Nameplate naming lives in @openclinxr/xr-scene-cues nameplates.ts (shrink extract).
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): .actor-nameplate.
    // #140 — equipment labels come from plan items / equipmentDisplayLabel, not hardcoded ED assets.
    expect(mainSource).toContain("createActorNameplate(item.label");
    expect(mainSource).toContain("__openClinXrDeclaredEquipmentMountEvidence");
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): roleTintColor
    expect(mainSource).toContain("tintGeneratedSceneMaterials");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): registerGeneratedHumanoidAnimation
    expect(mainSource).toContain("updateGeneratedHumanoidAnimations(deltaSeconds, now, camera, genDriveForHumanoid, bundleLocomotionOrders())");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): procedural_idle_breathing_fallback
    // moved to source-contract test in packages/openclinxr/xr-pose (IS-91 Clause D): arms_lowered_from_generator_bind_pose_cue
    expect(mainSource).toContain("applyGeneratedHumanoidRoleSpecificPosture");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): addRoleSpecificHumanoidVisuals
    expect(mainSource).toContain("/generated-humanoids/peds_patient_child.glb");
    expect(mainSource).toContain("/generated-humanoids/peds_anxious_parent.glb");
    expect(mainSource).toContain("/generated-humanoids/peds_nurse_kevin.glb");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): patient_chest_pain_guarding_pose_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): patient-hospital-gown-torso
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): nurse-role-badge-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): family-civilian-cardigan-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): gltf_animation_clips_playing
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): gltf_role_animation_clip_playing
    expect(mainSource).toContain("roleAnimationClipNamesForActor");
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): role clips active
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): activeRoleAnimationClipName
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): openClinXrActiveRoleAnimationClipName
    expect(mainSource).toContain("gazeProbeAnimationClipNamesFromGltf");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): openclinxr_mpfb2_eye_look_probe
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): openClinXrActiveGazeProbeAnimationClipName
    expect(mainSource).toContain("createDetailedEdRoomProps");
    expect(mainSource).toMatch(/roomPropObjectPrefix/u);
    expect(mainSource).toContain("runtimeSceneObjectPrefix");
    expect(mainSource).toContain("encounterRuntimeAssetBundle.scenarioId");
    expect(mainSource).toContain("shouldRenderRoomPropInVisualReview");
    expect(mainSource).toContain("encounterRuntimeAssetBundle.sceneManifest.roomProps");
    expect(mainSource).toContain("type EncounterRuntimeRoomProp");
    // moved to source-contract test in packages/openclinxr/asset-registry (IS-91 Clause D): runtime_scene_manifest_prop
    // moved to source-contract test in packages/openclinxr/xr-station (IS-91 Clause D): openClinXrRuntimeSceneManifestAffordanceCueIds
    expect(mainSource).toContain("__openClinXrRuntimeSceneManifestEvidence");
    expect(mainSource).toContain("buildPackageRuntimeSceneManifestEvidence");
    expect(mainSource).toContain("__openClinXrDynamicSceneObjectNamingEvidence");
    expect(mainSource).toContain("recordDynamicSceneObjectNamingEvidence(scene)");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): stableIwsdkLegacyObjectNameCount
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): hardcodedEdPrefixLeakCount
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): sampleScenarioPrefixedObjectNames
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): caseDefinedHumanoidRuntimeHandoff
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): caseDefinedHumanoidRuntimeHandoffRequiredSignalIds
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): case_definition_humanoid_runtime_handoff_metadata_only
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): learner_runtime_asset_bundle_scene_manifest
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): floor_scuff_path_between_door_bed_monitor
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): monitor_escalation_status_badge
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): nurse_task_tray_workflow_cue
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): monitor_lead_cable_run
    // moved to source-contract test in packages/openclinxr/xr-trace-readiness (IS-91 Clause D): bed_wheel_lock_safety_cues
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): openClinXrAffordances
    expect(mainSource).toContain("createAffordanceMarker");
    expect(mainSource).toContain("runtimeAssetAffordanceCueIds");
    expect(mainSource).toContain("affordanceCueIds");
    expect(mainSource).toContain("animationPlayback");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): gltf_gaze_probe_clip_playing
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): affordance cues
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): selectable_equipment_reference
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): room_boundary_reference
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): dialogue_target
    expect(mainSource).toContain("triggerHumanoidDialogueForTrace");
    expect(mainSource).toContain("triggerHumanoidDialogue(");
    expect(mainSource).toContain("actorTurn.actorId");
    expect(mainSource).toContain("localDialogueGazeTargetForTraceTag(tag)");
    expect(mainSource).toContain("liveTurn?.caption ?? text");
    expect(mainSource).toMatch(/triggerHumanoidDialogue/u);
    expect(mainSource).toContain("__openClinXrHumanoidSpeechEvidence ??=");
    expect(mainSource).not.toContain("window.__openClinXrHumanoidSpeechEvidence = buildHumanoidSpeechEvidence(null, null, null, [], [], null);");
    expect(mainSource).toContain("localDialogueActorIdForTraceTag");
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): live_blueprint_dialogue_emotion_source
    // moved to source-contract test in packages/openclinxr/xr-dialogue (IS-91 Clause D): phonemesForText
    expect(mainSource).toContain("createHumanoidSpeechMouthCue");
    expect(mainSource).toContain("createHumanoidEyeGazeCue");
    expect(mainSource).toContain("createHumanoidEyeFocusCue");
    expect(mainSource).toContain("createRuntimeHumanoidDetailCues");
    expect(mainSource).toContain("createHumanoidInteractionCollisionCues");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): face_lip_eye_rig_contract_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): ragdoll_collision_proxy_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): physician_interaction_target_cue
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): interactionCollisionEvidence
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): runtime_proxy_cues_with_offline_rapier_gate
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): humanoid-collision-probe-active-viseme-2026-05-23.json
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): group.visible = false
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): openClinXrRagdollCollisionProxy
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): openClinXrPhysicianInteractionTarget
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): asset_surface_features_only_no_runtime_proxy_overlay
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): generated_humanoid_asset_surface_detail_preferred
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): Local real Anny source + Blender procedural candidate GLB ca
    expect(mainSource).not.toContain("Anny-derived GLB now carries surface hair, clothing, eye, brow, and lip geometry");
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): humanoid_camera_framing_decluttered_three_actor_environment_
    expect(mainSource).toContain("applyGeneratedHumanoidClinicalIdlePosture");
    // moved to source-contract test in packages/openclinxr/xr-pose (IS-91 Clause D): relaxed_arms_scenario_conversation_pose
    // moved to source-contract test in packages/openclinxr/asset-registry (IS-91 Clause D): upper_armL
    // moved to source-contract test in packages/openclinxr/asset-registry (IS-91 Clause D): forearmR
    // moved to source-contract test in packages/openclinxr/xr-pose (IS-91 Clause D): bent_forearm_conversation_pose_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): preserve_anny_authored_skin_face_clothing_contrast
    expect(mainSource).toContain("actor_close_realism_review_face_torso_posture_capture");
    expect(mainSource).toContain("actor_close_realism_review_panels_scaled_away_from_face_torso");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): runtime_actor_source_variant_clothing_color_without_overlay_
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): runtime_actor_source_variant_hair_color_without_overlay_mask
    expect(mainSource).toContain("__openClinXrDebugScene");
    expect(mainSource).toContain("orientHumanoidTowardGazeTarget");
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): speaking_humanoid_turns_toward_gaze_target
    expect(mainSource).toContain("localDialogueGazeTargetForTraceTag");
    expect(mainSource).toContain("__openClinXrHumanoidSpeechEvidence");
    expect(mainSource).toContain("#evidence-speech-affect");
    expect(mainSource).toContain("formatHumanoidSpeechAffectEvidence");
    // speech-hud-formatting source guard lives in packages/openclinxr/xr-dialogue/src/speech-hud-formatting.source-contract.test.ts (IS-91 Clause D)
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): local_dialogue_phoneme_viseme_mapping
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): scenario_dialogue_viseme_gaze_runtime
    // moved to source-contract test in packages/openclinxr/xr-dialogue (IS-91 Clause D): openClinXrFaceRigRuntimeCue
    expect(mainSource).toContain("openClinXrMorphTargetRuntimeCue");
    // moved to source-contract test in packages/openclinxr/xr-dialogue (IS-91 Clause D): openclinxr_mouth_open
    expect(mainSource).toContain("emotion_aligned_expression_transition_cue");
    expect(mainSource).toContain("activeEmotionState");
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): affectTimeline
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): dialogue_eye_micro_saccade_blink_cue
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): generated_eyelid_blink_control_cue
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): openclinxr_left_upper_eyelid_blink_control
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): openclinxr_right_upper_eyelid_blink_control
    // moved to source-contract test in packages/openclinxr/xr-dialogue (IS-91 Clause D): blinkIntensity
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): microSaccadeYaw
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): activePhoneme
    expect(mainSource).toContain("activeViseme");
    expect(mainSource).toContain("activeMouthOpenness");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): phoneme-mouth-cue
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): eye-gaze-cue
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): eye-focus-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): dialogue_gaze_target_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): dialogue_eye_focus_target_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): generated_humanoid_hair_clothing_eye_detail_cue
    expect(mainSource).toContain("gazeTargetKind");
    expect(mainSource).toContain("gazeTargetActorId");
    expect(mainSource).toContain("actorRuntimeRealismRequirement");
    expect(mainSource).toContain("activeActorRuntimeRealismRequirement");
    // moved to source-contract test in packages/openclinxr/xr-dialogue (IS-91 Clause D): activeActorRealismLaunchBadge
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation-evidence (IS-91 Clause D): buildRuntimeActorRealismLaunchBadge
    // moved to source-contract test in packages/openclinxr/xr-dialogue (IS-91 Clause D): caseDefinitionRuntimeSignals
    // speech-hud-formatting source guards live in packages/openclinxr/xr-dialogue/src/speech-hud-formatting.source-contract.test.ts (IS-91 Clause D)
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): production_lip_sync
    // moved to source-contract test in packages/openclinxr/xr-dialogue (IS-91 Clause D): production_eye_tracking
    // dialogue-context source guards live in packages/openclinxr/xr-actor-dialogue/src/dialogue-context.source-contract.test.ts (IS-91 Clause D)
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): generatedEcgCart: "openclinxr.ed-chest-pain.ecg-cart-12-lead
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): generatedIvPoleWithPump: "openclinxr.ed-chest-pain.iv-pole-w
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): generatedEnvironmentShell: "openclinxr.ed-chest-pain.environ
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): patientRobertHayesGeneratedHumanoid: "openclinxr.ed-chest-pa
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): nurseMariaAlvarezGeneratedHumanoid: "openclinxr.ed-chest-pai
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): spouseAnnaHayesGeneratedHumanoid: "openclinxr.ed-chest-pain.
    expect(mainSource).not.toContain("localGeneratedHumanoidAssetPath");
    expect(mainSource).not.toContain("localGeneratedEcgCartAssetPath");
    expect(mainSource).not.toContain("localGeneratedIvPoleAssetPath");
    expect(mainSource).not.toContain("localGeneratedEnvironmentShellAssetPath");
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): ecgCart: "openclinxr.ed-chest-pain.ecg-cart-12-lead"
    // moved to source-contract test in packages/openclinxr/xr-runtime-state (IS-91 Clause D): ivPoleWithPump: "openclinxr.ed-chest-pain.iv-pole-with-pump"
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): nurse.name = iwsdkStationSceneObjects.nurseMariaAlvarez
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): spouse.name = iwsdkStationSceneObjects.spouseAnnaHayes
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): monitor.name = iwsdkStationSceneObjects.monitor
    expect(existsSync(new URL("../public/xr-assets/humanoids/neutral-generated-human.glb", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../public/xr-assets/environment/ed-exam-bay-shell.glb", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../public/xr-assets/environment/PROVENANCE.md", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../public/xr-assets/humanoids/PROVENANCE.md", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../public/xr-assets/medical-equipment/ecg-cart-12-lead.glb", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../public/xr-assets/medical-equipment/iv-pole-with-pump.glb", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../public/xr-assets/medical-equipment/PROVENANCE.md", import.meta.url))).toBe(true);
    // #168: PROVENANCE lists only the two real GLBs (plus an explicit "not present" section).
    // Old assertion required false hashes / commission names for six absent files.
    const equipmentProvenance = readFileSync(
      new URL("../public/xr-assets/medical-equipment/PROVENANCE.md", import.meta.url),
      "utf8",
    );
    expect(equipmentProvenance).toContain("ecg-cart-12-lead.glb");
    expect(equipmentProvenance).toContain("iv-pole-with-pump.glb");
    expect(equipmentProvenance).toContain("Not present (and not commissioned)");
  });

  it("keeps generated peds humanoid provenance truthful after local real Anny source generation", () => {
    const mainSource = RUNTIME_SOURCE;
    const parentProvenance = JSON.parse(
      readFileSync(new URL("../public/generated-humanoids/peds_anxious_parent.provenance.json", import.meta.url), "utf8"),
    );
    const childProvenance = JSON.parse(
      readFileSync(new URL("../public/generated-humanoids/peds_patient_child.provenance.json", import.meta.url), "utf8"),
    );
    const nurseProvenance = JSON.parse(
      readFileSync(new URL("../public/generated-humanoids/peds_nurse_kevin.provenance.json", import.meta.url), "utf8"),
    );

    for (const provenance of [parentProvenance, childProvenance, nurseProvenance]) {
      expect(provenance.schemaVersion).toBe("openclinxr.generated-humanoid-provenance.v1");
      // #96 re-baked the child from its tracked base OBJ without the anny package (not importable
      // here), which honestly records a MORE conservative mode. Both values are non-overclaiming and
      // this guard exists to stop overclaiming — so it accepts either, and every other assertion
      // below (realAnnyWeightsUsed false, the notEvidenceFor disclaimers, the sourceTopologyMode
      // chain) is unchanged. The re-bake DROPPED sourceOriginChain.sourceTopologyMode and this test
      // caught it; that field was restored rather than the assertion relaxed.
      expect([
        "real_anny_local_forward_pass_plus_blender_procedural",
        "blender_only_rebake_on_tracked_real_anny_base_obj_v1",
      ]).toContain(provenance.generatorMode);
      expect(provenance.usesRealAnnyForwardPass).toBe(true);
      expect(provenance.realAnnyWeightsUsed).toBe(false);
      expect(provenance.textureMode).toBe("procedural_fallback");
      expect(provenance.realismGrade).toBe("B");
      expect(provenance.sourceOriginChain.sourceTopologyMode).toBe("real_anny_mpfb2_forward_pass_v1");
      expect(provenance.notEvidenceFor).not.toContain("real_anny_model_output");
      expect(provenance.notEvidenceFor).toContain("b_plus_visual_realism_gate");
      expect(provenance.notEvidenceFor).toContain("production_asset_readiness");
      expect(provenance.notEvidenceFor).toContain("quest_readiness");
    }

    // #187: provenance helper extracted from main.ts (SIZE_FREEZE) — assert the SSOT module.
    const provenanceSource = readFileSync(
      new URL("./generated-humanoid-source-provenance.ts", import.meta.url),
      "utf8",
    );
    expect(mainSource).toContain("generatedHumanoidSourceProvenance");
    expect(provenanceSource).toContain("real_anny_local_forward_pass_plus_blender_procedural");
    expect(provenanceSource).toContain("usesRealAnnyForwardPass: true");
    expect(provenanceSource).toContain("realAnnyWeightsUsed: false");
    expect(provenanceSource).toContain("procedural_clinical_idle_conversation_posture_fallback");
  });

  it("loads only the active scenario fixture subpath in the headset app", () => {
    const mainSource = RUNTIME_SOURCE;
    const runtimeStateSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package
    const headsetSources = `${mainSource}\n${runtimeStateSource}`;

    // moved to source-contract test in packages/openclinxr/scenario-runtime (IS-91 Clause D): from "@openclinxr/scenario-fixtures"
    expect(headsetSources).toContain('from "@openclinxr/scenario-fixtures/ed-chest-pain"');
  });

  it("neutralizes imported humanoid morph weights on load before comparator and runtime controls", () => {
    const mainSource = RUNTIME_SOURCE;

    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): zero_imported_default_morph_weights_on_load
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): Array.from({ length: morphTargetCount }, () => 0)
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): morphTargetInfluences = Array.from
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): all_imported_morph_targets_zeroed_until_runtime_speech_expre
    expect(mainSource).toContain("neutralizeGeneratedHumanoidMorphTargets(humanoid)");
  });

  it("keeps the Portless dev script aligned to the injected app port", () => {
    const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      scripts?: Record<string, string>;
    };

    // PORT:-0 = OS/Vite ephemeral bind when unset; strictPort=false avoids EADDRINUSE hard-fail on parallel worktrees (helper parses actual Local: port).
    expect(packageJson.scripts?.["dev:portless"]).toBe(`vite --host 127.0.0.1 --port \${PORT:-0} --strictPort=false`);
  });

  it("bounds the desktop XR stage to the viewport while letting the runtime panel scroll", () => {
    const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

    expect(styles).toMatch(/\.station-shell\s*{[^}]*height:\s*100vh;[^}]*overflow:\s*hidden;/s);
    expect(styles).toMatch(/\.stage\s*{[^}]*height:\s*100vh;[^}]*min-height:\s*0;/s);
    expect(styles).toMatch(/#station-canvas\s*{[^}]*height:\s*100vh;[^}]*min-height:\s*0;/s);
    expect(styles).toMatch(/\.runtime-panel\s*{[^}]*height:\s*100vh;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/s);
    expect(styles).toMatch(/@media\s*\(max-width:\s*820px\)\s*{[\s\S]*\.station-shell\s*{[^}]*height:\s*auto;[^}]*overflow:\s*visible;/s);
    expect(styles).toMatch(/@media\s*\(max-width:\s*820px\)\s*{[\s\S]*\.stage\s*{[^}]*height:\s*56vh;[^}]*min-height:\s*56vh;/s);
    expect(styles).toMatch(/@media\s*\(max-width:\s*820px\)\s*{[\s\S]*\.runtime-panel\s*{[^}]*height:\s*auto;[^}]*overflow-y:\s*visible;/s);
  });

  it("hides mismatched fallback runtime bundles instead of rendering false encounter realism evidence", () => {
    const mainSource = RUNTIME_SOURCE;

    expect(mainSource).toContain("isSelectedScenarioRuntimeBundleMismatch");
    // #72: mismatch is reported via describeRuntimeBundleScenarioMatch (not a silent !==).
    expect(mainSource).toContain("describeRuntimeBundleScenarioMatch");
    expect(mainSource).toContain("__openClinXrRuntimeBundleScenarioMatch");
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): selected_scenario_specific_3d_pending_ed_fallback_hidden_to_
    expect(mainSource).toContain("runtimeBundleMatchesSelectedScenario");
    expect(mainSource).toContain("mismatchedRuntimeBundleFallbackReason");
    expect(mainSource).toContain("resolveEffectiveVerticalOffsetMeters");
    expect(mainSource).toContain("learner_runtime_asset_bundle_static_generated_scenario_mismatch_suppressed");
    expect(mainSource).toContain("api learner runtime asset bundle scenario mismatch");
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): Scenario-specific 3D bundle is not loaded yet.
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): Fallback bundle hidden
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): Use factory materialization before realism review.
    expect(mainSource).toContain("hidden_because_selected_scenario_specific_3d_bundle_missing");
    expect(mainSource).toContain("if (!selectedScenarioRuntimeMismatch && !cleanHumanoidSourceComparatorCapture) {\n      scene.add(createVirtualDeviceActorAffordance");
  });

  it("normalizes generated runtime placements before applying them to Three.js transforms", () => {
    // Room-prop normalization moved to @openclinxr/xr-scene-cues room-props.ts (shrink extract).
    const mainSource = RUNTIME_SOURCE;

    expect(mainSource).toContain("function hasVector3");
    expect(mainSource).toContain("typeof vector.x === \"number\"");
    // Actor placement normalization is shared through xr-station-room; equipment placements
    // moved to planStationEquipmentMounts in station-equipment.ts (#140).
    expect(mainSource).toContain("return resolveRuntimeActorPlacement({");
    // U7c: room-support position wins for an authored placeholder patient; the fallback expression is unchanged below it.
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): hasVector3(placement?.position) ? placement.position : input
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): scale: hasVector3(placement?.scale) ? placement.scale : inpu
    expect(mainSource).toContain("planStationEquipmentMounts");
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): fallbackPositions[propIndex % fallbackPositions.length]
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): hasVector3(prop.scale) ? prop.scale : { x: 0.42, y: 0.42, z:
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): prop.label ?? prop.propId.replaceAll
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): Array.isArray(prop.affordanceCueIds) ? prop.affordanceCueIds
    // moved to source-contract test in packages/openclinxr/xr-humanoid-animation (IS-91 Clause D): && "scale" in existing
  });

  it("renders multimodal scenario expectation cues inside the 3D scene for visual review", () => {
    const mainSource = RUNTIME_SOURCE;

    expect(mainSource).toContain("addScenarioExpectationPanel");
    expect(mainSource).toContain("scenario_expectations_visible_inside_3d_scene_for_adversarial_visual_comparison");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): ob-pregnancy-abdomen-silhouette-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): clinic-rlq-abdominal-pain-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): oncology-family-tissue-emotion-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): postop-abdominal-dressing-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): addActorSpecificIdentityVariantCue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): actor-specific-hair-cap-variant-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): actor_specific_clothing_accent_variant_cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): actor-specific-face-tone-and-cheek-volume-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): left-eye-gaze-anchor-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): right-eye-gaze-anchor-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): emotion-mouth-line-viseme-anchor-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): emotion-brow-tension-cue
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): actor-specific-clothing-layer-silhouette-cue
  });

  it("surfaces selected runtime bundle manifest evidence in the headset clinical panel", () => {
    // Clinical panel lines moved to @openclinxr/xr-scene-cues scene-panels.ts (shrink extract).
    const mainSource = RUNTIME_SOURCE;
    const runtimeStateSource = RUNTIME_SOURCE; // IS-91 Clause D: cross-package read removed; source-contract lives in owning package

    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): Bundle scenario:
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): Station context:
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): Actor roster:
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): Equipment IDs:
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): Dialogue turns:
    // moved to source-contract test in packages/openclinxr/xr-scene-cues (IS-91 Clause D): Room props:
    expect(mainSource).toContain("selectedScenarioMatchesBundle");
    expect(runtimeStateSource).toContain("actorRoster");
    expect(runtimeStateSource).toContain("equipmentIds");
    // moved to source-contract test in packages/openclinxr/scenario-fixtures (IS-91 Clause D): dialogueTraceTags
    // moved to source-contract test in packages/openclinxr/xr-capture-evidence (IS-91 Clause D): stationContextChiefConcern
  });

  it("derives doorway visual theme from the selected encounter bundle instead of hardcoding one shared room identity", () => {
    // #185: room_prop policy string lives in room-prop-geometry.ts (main is shrink-only).
    // Visual-review filter moved to @openclinxr/xr-capture-evidence (shrink extract).
    // Locomotion/portal-trail subsystem moved to @openclinxr/xr-locomotion (shrink extract).
    const mainSource = RUNTIME_SOURCE;

    expect(mainSource).toContain("scenarioDoorwayVisualTheme");
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): addReusableExteriorPreEncounterRoom
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): reused_between_encounters_for_doorway_orientation_and_patien
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): clinical_world_beyond_doorway_is_generated_from_active_encou
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): encounter-portal-dynamic-opening
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): static_reusable_wall_segment_leaving_dynamic_encounter_windo
    expect(mainSource).toContain("depthWrite: false");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): crossing_threshold_enters_dynamic_encounter_world
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): note_capture_affordance_reused_outside_dynamic_clinical_worl
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): dynamic_encounter_world_floor_from_environment_descriptor
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): belongs_to_dynamic_world_on_encounter_side_of_doorway
    expect(mainSource).toContain("__openClinXrPortalTransitionEvidence");
    expect(mainSource).toContain("formatPortalTransitionEvidence");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): entered dynamic encounter
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): portal started encounter
    expect(mainSource).toContain("parsePortalPreviewStart");
    expect(mainSource).toContain("applyDeterministicPortalPreviewStart");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): openclinxrPortalStart
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): transitionProbeZ
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): hidden_after_portal_entry_so_reusable_note_shell_and_frame_d
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): reusableExteriorHiddenForEncounterView
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): portalInteriorHiddenObjectNames
    expect(mainSource).toMatch(/__openClinXrPortalTransitionEvidence/u);
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): exterior shell hidden
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): portal_crossed_into_dynamic_encounter_world
    // 1466a091 removed the main.ts examLastAdvanceReason assignment; the portal still
    // records its transition reason and the canonical phase view still reports
    // encounterStartedByPortal, so the fence asserts those live signals instead.
    expect(mainSource).toContain("portalEncounterStartedByPortal");
    expect(mainSource).toContain("encounterStartedByPortal");
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): noteCaptureLocation: "reusable_exterior_anteroom"
    expect(mainSource).toContain("encounter_specific_theme_applied_to_reused_runtime_assets_no_hardcoded_scene_identity");
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): floor_color_derived_from_environmentId_descriptor
    // moved to source-contract test in packages/openclinxr/xr-station-room (IS-91 Clause D): buildStationEnvironment
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): actor_identity_cues_derive_from_encounter_runtime_theme_when
    // moved to source-contract test in packages/openclinxr/xr-station (IS-91 Clause D): room_prop_rendered_from_active_encounter_scene_manifest_not_
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): case_definition_driven_patient_pose_not_chest_pain_default
    // moved to source-contract test in packages/openclinxr/xr-locomotion (IS-91 Clause D): openClinXrScenarioDerivedPosture
    // Room-prop filter call lives behind the sceneCueRoomProps context (shrink extract).
    expect(mainSource).toContain("shouldRenderRoomProp");
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): primitive_actor_restored_when_generated_humanoid_asset_unava
    // moved to source-contract test in packages/openclinxr/xr-asset-loading (IS-91 Clause D): case_definition_driven_role_pose_applied_to_fallback_actor
    expect(mainSource).toContain("ed_chest_pain_priority_v1");
    expect(mainSource).toContain("postop_fever_consult_pressure_v1");
    expect(mainSource).toContain("oncology_bad_news_family_v1");
  });

  it("enforces physics-touch pre-production fence: no rapier/physics-touch-contract deps, static artifact only, promotion false", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    // No @dimforge/rapier or @openclinxr/physics-touch-contract in prod OR dev deps
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(allDeps).not.toHaveProperty("@dimforge/rapier");
    expect(allDeps).not.toHaveProperty("@openclinxr/physics-touch-contract");

    // Static JSON artifact exists
    const artifactUrl = new URL("./physics-touch/ed-palpation-bone-transforms.json", import.meta.url);
    expect(existsSync(artifactUrl)).toBe(true);

    // JSON artifact contains pre-prod fence claims
    const artifact = JSON.parse(readFileSync(artifactUrl, "utf8")) as {
      notEvidenceFor: string[];
      bones: string[];
      engineId: string;
    };
    expect(artifact.notEvidenceFor).toContain("learner_readiness");
    expect(artifact.notEvidenceFor).toContain("production_asset_readiness");

    // The runtime source carries the pre-production fence.
    //
    // This reads main.ts AND the physics-touch modules together rather than main.ts alone. #83 split
    // `applyPhysicsBoneTransforms` out of main.ts (which LOWERED main.ts's size ceiling 10198 ->
    // 10121), and the `notEvidenceFor` block went with it — so a fence keyed to a filename went red
    // on a refactor that improved the tree. main.ts is under a shrink-only ratchet and will keep
    // being split, so the fence follows the CODE, not the file it currently lives in.
    //
    // Strength is unchanged: every string below must still appear verbatim in shipped ui-xr runtime
    // source. Widening this to a glob over all of src/ would be weaker — a string could then satisfy
    // it from a file nothing imports.
    const fencedSource = [
      readFileSync(new URL("./main.ts", import.meta.url), "utf8"),
      readFileSync(new URL("./physics-touch/apply-physics-bone-transforms.ts", import.meta.url), "utf8"),
    ].join("\n");
    expect(fencedSource).toContain("UI_XR_PHYSICS_TOUCH_RUNTIME_PROMOTION_ALLOWED = false");
    expect(fencedSource).toContain("PRE-PRODUCTION FENCE (physics-realbind-pre-prod-fence-v1)");
    expect(fencedSource).toContain("OPT-IN CAPTURE ONLY");
    expect(fencedSource).toContain("notEvidenceFor: [\n        ...artifact.notEvidenceFor,\n        \"production_physics_readiness\",\n        \"learner_readiness\",\n      ]");
  });

  it("both resolvers load the peds parent from the motion-bind GLB", () => {
    const peds = "peds_asthma_parent_anxiety_v1";
    const cast = resolveScenarioActorCast(peds);
    const parent = cast.find((a) => a.actorId === "parent_tara_johnson_v1");
    expect(parent?.runtimeAssetPath).toContain("motion-bind");
    expect(
      resolveHumanoidVariantOrCastPath({
        scenarioId: peds,
        actorId: "parent_tara_johnson_v1",
        role: "family",
        fallbackPath: parent?.runtimeAssetPath ?? "",
      }),
    ).toBe(parent?.runtimeAssetPath);

    const child = cast.find((a) => a.actorId === "patient_maya_johnson_v1");
    const nurse = cast.find((a) => a.actorId === "nurse_kevin_lee_v1");
    expect(child?.runtimeAssetPath).toBe("/generated-humanoids/mpfb-peds-patient-child.glb");
    expect(nurse?.runtimeAssetPath).toBe("/generated-humanoids/mpfb-peds-nurse-kevin.glb");

    const ob = resolveScenarioActorCast("ob_headache_preeclampsia_triage_v1");
    expect(ob.find((a) => a.actorId === "patient_aisha_khan_v1")?.runtimeAssetPath).toBe(
      "/generated-humanoids/mpfb-ob-patient-aisha.glb",
    );
  });
});
