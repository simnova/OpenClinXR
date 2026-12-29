import { accessSync, constants, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildGnmHeadFromMeasuredFile,
  buildModelVettingStudioEvidence,
  measureGlbHead,
  optionalJsonFromResponse,
} from "./studio-state.js";

const DOCS_DIR = fileURLToPath(new URL("../../../../docs/openclinxr/", import.meta.url));

function docPath(fileName: string): string {
  return fileURLToPath(new URL(fileName, new URL("../../../../docs/openclinxr/", import.meta.url)));
}

function isReadable(absPath: string): boolean {
  try {
    accessSync(absPath, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

describe("model vetting studio state", () => {
  // Local-only Anny track fixtures are gitignored (docs/openclinxr/anny-skin-track-a-mit-pbr-*.json).
  const reportPath = docPath("anny-skin-track-a-mit-pbr-model-vetting-report-peds-asthma-parent-anxiety-2026-06-06.json");
  const captureManifestPath = docPath("anny-skin-track-a-mit-pbr-capture-manifest-peds-asthma-parent-anxiety-2026-06-06.json");
  const hasLocalAnnyFixtures = isReadable(reportPath) && isReadable(captureManifestPath);

  it.skipIf(!hasLocalAnnyFixtures)(
    "builds deterministic capture evidence from the current peds report without weakening gates",
    async () => {
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as unknown;
    const captureManifest = JSON.parse(readFileSync(captureManifestPath, "utf8")) as unknown;
    const evidence = buildModelVettingStudioEvidence(
      report,
      "docs/openclinxr/anny-skin-track-a-mit-pbr-model-vetting-report-peds-asthma-parent-anxiety-2026-06-06.json",
      null,
      undefined,
      captureManifest,
    );

    expect(evidence).toMatchObject({
      source: "window.__openClinXrModelVettingStudioEvidence",
      providerExecutionEnabled: false,
      scenePlacementEvidenceAllowed: false,
      runtimePromotionAllowed: false,
      productionManifestPromotionAllowed: false,
      candidateCount: 3,
      fixedCameraPresets: ["front", "side", "three_quarter"],
      videoCapturePresets: ["turntable", "viseme_timeline", "emotion_transition"],
      actorPlayerPreview: null,
    });
    const patientCandidate = evidence.candidates.find((candidate) => candidate.actorId === "patient_maya_johnson_v1");
    expect(patientCandidate).toMatchObject({
      sourceKind: "real_anny_candidate_unverified",
      usesRealAnnyForwardPass: true,
    });
    const nurseCandidate = evidence.candidates.find((candidate) => candidate.actorId === "nurse_kevin_lee_v1");
    expect(nurseCandidate).toMatchObject({
      sourceKind: "real_anny_candidate_unverified",
      usesRealAnnyForwardPass: true,
    });
    expect(nurseCandidate?.roleMaterialHandoff).toMatchObject({
      wardrobeRole: "pediatric_nurse_scrubs",
      roleVisualCue: "clinical_nurse",
      clothingStyle: "teal_clinical_scrubs_with_name_badge",
      objectNames: expect.arrayContaining(["openclinxr_role_clothing_nurse_name_badge"]),
      meshRegionMaterialMode: "bounds_based_role_clothing_material_assignment",
      topFaceCount: expect.any(Number),
      lowerFaceCount: expect.any(Number),
      claimScope: "small_procedural_role_marker_not_production_costume",
      notEvidenceFor: expect.arrayContaining(["production_asset_readiness"]),
    });
    expect(nurseCandidate?.roleAnimationHandoff).toMatchObject({
      roleSpecificClipNames: ["openclinxr_role_nurse_clinical_check_reassure"],
      claimScope: "deterministic_role_specific_procedural_gesture_not_mocap_or_speech2motion",
      notEvidenceFor: expect.arrayContaining(["production_asset_readiness"]),
    });
    expect(evidence.notEvidenceFor).toEqual(expect.arrayContaining([
      "b_plus_visual_realism_gate",
      "scene_placement_readiness",
      "quest_readiness",
      "production_asset_readiness",
      "learner_readiness",
      "clinical_validity",
      "scoring_validity",
    ]));
    for (const candidate of evidence.candidates) {
      expect(candidate.gateResult).toBe("blocked_before_scene");
      expect(candidate.captureSlots).toHaveLength(6);
      expect(candidate.captureSlots.filter((slot) => slot.status === "captured")).toHaveLength(3);
      expect(candidate.captureSlots.filter((slot) => slot.status === "missing")).toHaveLength(3);
      expect(candidate.captureSlots.every((slot) => slot.notEvidenceFor.includes("quest_readiness"))).toBe(true);
      expect(candidate.blockers).toEqual(expect.arrayContaining([
        "turntable_animation_video_missing",
        "morph_viseme_timeline_capture_missing",
        "emotion_transition_capture_missing",
      ]));
    }
  },
  );

  it("builds the report from the tracked Anny preflight file and shows the GNM checks", () => {
    const preflightPath = docPath("anny-candidate-preflight-peds-asthma-parent-anxiety-2026-06-07.json");
    const preflight = JSON.parse(readFileSync(preflightPath, "utf8")) as unknown;
    const evidence = buildModelVettingStudioEvidence(
      preflight,
      "docs/openclinxr/anny-candidate-preflight-peds-asthma-parent-anxiety-2026-06-07.json",
    );

    expect(evidence.reportSchemaVersion).toBe("openclinxr.model-vetting-report.v1");
    expect(evidence.candidateCount).toBe(3);
    expect(evidence.gnmExpressionMapCheck).not.toHaveProperty("candidateId");
    expect(evidence.gnmExpressionMapCheck.safetyOk).toBe(true);
    expect(evidence.gnmExpressionMapCheck.safetyIssues).toEqual([]);
    expect(evidence.gnmExpressionMapCheck.coverage).toEqual({ total: 14, covered: 8, notCovered: 6 });
    expect(evidence.gnmExpressionMapCheck.compact).toMatchObject({ morphCount: 16, morphCap: 16, ok: true });
    expect(evidence.gnmExpressionMapCheck.anxiousOpen.estimatedLipGapMm).toBeLessThanOrEqual(
      evidence.gnmExpressionMapCheck.anxiousOpen.lipGapLimitMm,
    );
    expect(evidence.gnmExpressionMapCheck.anxiousOpen.tongueClearanceMm).toBeGreaterThanOrEqual(
      evidence.gnmExpressionMapCheck.anxiousOpen.tongueClearanceMinimumMm,
    );
    expect(evidence.gnmHeadBenchmarkCheck.verdicts.length).toBeGreaterThan(0);
    expect(evidence.gnmHeadBenchmarkCheck.verdicts.every((verdict) => verdict.verdicts.length === 2)).toBe(true);
  });

  it("measures a chosen GLB and builds the GNM candidate from that file only", async () => {
    const json = JSON.stringify({
      asset: { version: "2.0" },
      accessors: [{ count: 12 }, { count: 40 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0 }, targets: [{}, {}] },
            { attributes: { POSITION: 1 } },
          ],
        },
      ],
      skins: [{ joints: [0, 1, 2, 3] }],
    });
    const jsonPadded = json.padEnd(Math.ceil(json.length / 4) * 4, " ");
    const total = 20 + jsonPadded.length;
    const bytes = new ArrayBuffer(total);
    const view = new DataView(bytes);
    const text = new TextEncoder();
    text.encodeInto("glTF", new Uint8Array(bytes, 0, 4));
    view.setUint32(4, 2, true);
    view.setUint32(8, total, true);
    view.setUint32(12, jsonPadded.length, true);
    text.encodeInto("JSON", new Uint8Array(bytes, 16, 4));
    text.encodeInto(jsonPadded, new Uint8Array(bytes, 20, jsonPadded.length));

    const measured = measureGlbHead({ bytes, fileName: "head.glb", lastModifiedMs: 0 });
    expect(measured).toMatchObject({ fileName: "head.glb", bytes: total, vertices: 52, joints: 4, blendShapes: 2 });

    const built = await buildGnmHeadFromMeasuredFile({
      name: "head.glb",
      size: total,
      lastModified: 0,
      arrayBuffer: async () => bytes,
    });
    expect(built.measured.vertices).toBe(52);
    expect(built.pipeline).toMatchObject({ candidateId: "model-vetting-studio/head", sizeBytes: total });
    expect(built.candidate.provenance.outputBytes).toBe(total);
    expect(built.candidate.provenance.outputSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(built.candidate.blockers).not.toContain("measured_output_artifact_not_supplied");
    expect(built.candidate.promotionAllowed).toBe(false);
    expect(built.validationErrors).toEqual([]);

    expect(() => measureGlbHead({ bytes: new ArrayBuffer(4), fileName: "x.glb", lastModifiedMs: 0 }))
      .toThrow(/glTF 2.0 binary/);
  });

  it("treats optional Vite HTML fallback sidecars as absent", async () => {
    const response = new Response("<!doctype html><title>fallback</title>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });

    await expect(optionalJsonFromResponse(response)).resolves.toBeNull();
  });
});
