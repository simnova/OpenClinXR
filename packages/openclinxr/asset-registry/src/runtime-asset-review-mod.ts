export type RuntimeAssetReviewRole = "asset_pipeline" | "clinical_simulation" | "xr_performance" | "security_privacy";

export type RuntimeAssetReviewDecision = {
  assetId: string;
  reviewerRole: RuntimeAssetReviewRole;
  reviewerId: string;
  decision: "approved_for_local_runtime" | "changes_requested";
  comments: string;
  evidenceRefs: string[];
  reviewedAt: string;
};

export {
  type EncounterBundleFactoryMember,
  type EncounterBundleFactoryMemberKind,
  type EncounterBundleMemberContentIdentity,
  encounterBundleFactoryMemberKinds,
  immutableEncounterBundleClaimScope,
  immutableEncounterBundleNotEvidenceFor,
  type PromoteReviewedFactoryOutputsInput,
  promoteReviewedFactoryOutputsToImmutableEncounterBundle,
} from "./encounter-bundle-promotion.js";
