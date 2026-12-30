/**
 * Asset-manifest readiness evaluation, extracted from
 * `@openclinxr/asset-registry` (RI24): the registry's production readiness
 * ladder and scenario-readiness calls consume `evaluateAssetManifest`
 * in production, and this part's own tests exercise the full result
 * (blockers, production blockers and warnings) through this public entry.
 * The input is the structural slice the evaluation reads, so an
 * `AssetManifest` from the owner package passes unchanged.
 */

export type AssetManifestReadinessInput = {
  assetId: string;
  provenance?: {
    generationMethod?: string | undefined;
    sourceRefs?: readonly string[] | undefined;
    licenseStatus?: string | undefined;
  } | undefined;
  geometryBudget?: unknown;
  questQaStatus?: {
    status: string;
    reviewedAt?: string | undefined;
    limitations?: readonly string[] | undefined;
  } | undefined;
  pipelineStages?: readonly { stage: string; notes: string }[] | undefined;
};

export type AssetManifestReadiness = {
  assetId: string;
  devReady: boolean;
  productionReady: boolean;
  blockers: string[];
  productionBlockers: string[];
  warnings: string[];
};

function isPlaceholderAsset(manifest: AssetManifestReadinessInput): boolean {
  return manifest.provenance?.generationMethod === "procedural_placeholder"
    || (manifest.provenance?.sourceRefs ?? []).some((sourceRef) => sourceRef.includes("placeholder"))
    || (manifest.pipelineStages ?? []).some((stage) => stage.notes.toLowerCase().includes("not production clinical realism"));
}

function hasProductionLimitingQuestQaStatus(
  status: AssetManifestReadinessInput["questQaStatus"],
): boolean {
  return status?.limitations?.some((limitation) => {
    const normalized = limitation.toLowerCase();
    return normalized.includes("local fixture")
      || normalized.includes("not a production")
      || normalized.includes("not production")
      || normalized.includes("simulation qa only");
  }) ?? false;
}

export function evaluateAssetManifest(manifest: AssetManifestReadinessInput): AssetManifestReadiness {
  const blockers: string[] = [];
  const productionBlockers: string[] = [];
  const warnings: string[] = [];
  const stages = new Set((manifest.pipelineStages ?? []).map((pipelineStage) => pipelineStage.stage));
  const licenseStatus = manifest.provenance?.licenseStatus;
  const placeholder = isPlaceholderAsset(manifest);

  if (!licenseStatus) {
    blockers.push("license_status_missing");
  }
  if (!manifest.geometryBudget) {
    blockers.push("optimization_target_missing");
  }
  if (!manifest.questQaStatus) {
    blockers.push("quest_qa_status_missing");
  }
  if (licenseStatus === "copyleft_blocked") {
    blockers.push("license_copyleft_blocked");
  }
  if (licenseStatus === "unknown") {
    blockers.push("license_unknown");
  }
  if (licenseStatus === "permissive_review_required") {
    blockers.push("license_review_required");
  }
  if (manifest.questQaStatus?.status === "not_reviewed") {
    blockers.push("quest_qa_not_reviewed");
  }
  if (manifest.questQaStatus?.status === "failed") {
    blockers.push("quest_qa_failed");
  }
  if (!stages.has("qa_ready")) {
    blockers.push("missing_qa_ready_stage");
  }
  if (!stages.has("optimized")) {
    warnings.push("missing_optimized_stage");
  }
  if (!placeholder && hasProductionLimitingQuestQaStatus(manifest.questQaStatus)) {
    productionBlockers.push("quest_qa_production_limitations_present");
  }
  if (placeholder) {
    if (manifest.questQaStatus?.status !== "placeholder_dev_ready" && manifest.questQaStatus?.status !== "sim_qa_ready") {
      blockers.push("placeholder_quest_qa_status_missing");
    }
    productionBlockers.push("placeholder_asset_not_clinical_release_ready");
  }

  return {
    assetId: manifest.assetId,
    devReady: blockers.length === 0,
    productionReady: blockers.length === 0 && productionBlockers.length === 0,
    blockers,
    productionBlockers,
    warnings,
  };
}
