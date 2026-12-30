import { describe, expect, it } from "vitest";
import {
  evaluateAssetManifest,
  type AssetManifestReadinessInput,
} from "@asset-registry-lib/manifest-readiness";

const placeholderProvenance: NonNullable<AssetManifestReadinessInput["provenance"]> = {
  generationMethod: "procedural_placeholder",
  sourceRefs: ["placeholder-fixture"],
  licenseStatus: "approved",
};

function manifest(
  overrides: Partial<AssetManifestReadinessInput> = {},
): AssetManifestReadinessInput {
  return {
    assetId: "patient_mesh",
    provenance: placeholderProvenance,
    geometryBudget: { maxTriangles: 100, maxTextureMegabytes: 10, maxDrawCalls: 10 },
    pipelineStages: [
      { stage: "optimized", notes: "done" },
      { stage: "qa_ready", notes: "done" },
    ],
    questQaStatus: { status: "placeholder_dev_ready", reviewedAt: "2026-01-01", limitations: [] },
    ...overrides,
  };
}

describe("asset manifest readiness", () => {
  it("marks approved placeholder assets as dev ready but not production ready", () => {
    const readiness = evaluateAssetManifest(manifest());

    expect(readiness).toEqual({
      assetId: "patient_mesh",
      devReady: true,
      productionReady: false,
      blockers: [],
      productionBlockers: ["placeholder_asset_not_clinical_release_ready"],
      warnings: [],
    });
  });

  it("blocks assets with copyleft or unknown license posture", () => {
    const readiness = evaluateAssetManifest(manifest({
      assetId: "blocked_patient_mesh",
      provenance: { ...placeholderProvenance, licenseStatus: "copyleft_blocked", sourceRefs: ["agpl-character-generator"] },
    }));
    expect(readiness.productionReady).toBe(false);
    expect(readiness.blockers).toContain("license_copyleft_blocked");

    const unknownReadiness = evaluateAssetManifest(manifest({
      assetId: "unknown_patient_mesh",
      provenance: { ...placeholderProvenance, licenseStatus: "unknown", sourceRefs: ["unreviewed-character-source"] },
    }));
    expect(unknownReadiness.productionReady).toBe(false);
    expect(unknownReadiness.blockers).toContain("license_unknown");

    const permissiveReadiness = evaluateAssetManifest(manifest({
      provenance: { ...placeholderProvenance, licenseStatus: "permissive_review_required" },
    }));
    expect(permissiveReadiness.blockers).toContain("license_review_required");
    expect(permissiveReadiness.devReady).toBe(false);
  });

  it("requires license, optimization target, and explicit Quest QA status", () => {
    const missingLicenseReadiness = evaluateAssetManifest(manifest({
      provenance: {
        ...placeholderProvenance,
        licenseStatus: undefined as unknown as string,
      },
    }));
    expect(missingLicenseReadiness.blockers).toContain("license_status_missing");

    const missingProvenanceReadiness = evaluateAssetManifest(manifest({
      provenance: undefined as unknown as AssetManifestReadinessInput["provenance"],
    }));
    expect(missingProvenanceReadiness.blockers).toContain("license_status_missing");

    const missingOptimizationReadiness = evaluateAssetManifest(manifest({
      geometryBudget: undefined,
    }));
    expect(missingOptimizationReadiness.blockers).toContain("optimization_target_missing");

    const missingQuestQaReadiness = evaluateAssetManifest(manifest({
      questQaStatus: undefined,
    }));
    expect(missingQuestQaReadiness.blockers).toContain("quest_qa_status_missing");
    expect(missingQuestQaReadiness.blockers).toContain("placeholder_quest_qa_status_missing");
  });

  it("blocks unreviewed or failed Quest QA and missing pipeline stages", () => {
    const unreviewed = evaluateAssetManifest(manifest({
      questQaStatus: { status: "not_reviewed", reviewedAt: "2026-01-01", limitations: [] },
    }));
    expect(unreviewed.blockers).toContain("quest_qa_not_reviewed");

    const failed = evaluateAssetManifest(manifest({
      questQaStatus: { status: "failed", reviewedAt: "2026-01-01", limitations: [] },
    }));
    expect(failed.blockers).toContain("quest_qa_failed");

    const noStages = evaluateAssetManifest(manifest({ pipelineStages: [] }));
    expect(noStages.blockers).toContain("missing_qa_ready_stage");
    expect(noStages.warnings).toEqual(["missing_optimized_stage"]);

    const noOptimized = evaluateAssetManifest(manifest({
      pipelineStages: [{ stage: "qa_ready", notes: "done" }],
    }));
    expect(noOptimized.blockers).toEqual([]);
    expect(noOptimized.warnings).toEqual(["missing_optimized_stage"]);
  });

  it("production-blocks a real asset whose Quest QA carries production limitations", () => {
    const readiness = evaluateAssetManifest(manifest({
      provenance: {
        generationMethod: "anny",
        sourceRefs: ["reviewed-generation-source"],
        licenseStatus: "approved",
      },
      questQaStatus: {
        status: "sim_qa_ready",
        reviewedAt: "2026-01-01",
        limitations: ["Simulation QA only on the local fixture"],
      },
    }));

    expect(readiness).toEqual({
      assetId: "patient_mesh",
      devReady: true,
      productionReady: false,
      blockers: [],
      productionBlockers: ["quest_qa_production_limitations_present"],
      warnings: [],
    });
  });
});
