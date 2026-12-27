/**
 * gnm-head-candidate.ts — structured Google GNM Head V4 candidate + provenance
 * contract for the model-vetting arena.
 *
 * Scope is deliberately narrow: GNM Head V4 is a *complement* to the incumbent
 * Anny phenotype source of truth (+ MPFB2 adjunct), never a phenotype authority.
 * The GNM Body preview is explicitly out of scope and must stay excluded.
 *
 * Licence posture (MADR 0016 provenance manifests, MADR 0046 revenue/territory
 * parameters, MADR 0049 licence posture): the Apache-2.0 assertions for the
 * pinned repository commit and the weights repository are *supplied* facts for
 * this slice. A supplied assertion is not independent verification. The gate
 * below is "clean" only in the qualified sense named by its status token, and
 * `promotionAllowed` stays false regardless.
 *
 * No local GNM bake, anatomical inspection, or worn-headset run is claimed here.
 * Every anatomical / expression / rigging / budget row defaults to
 * `not_evaluated` with the unknown stated in its note.
 */

import type { CagematchFeasibilityCriterion } from "./cagematch-report.js";
import {
  PIPELINE_CANDIDATE_NOT_EVIDENCE_FOR,
  buildCandidateId,
  deriveCandidateRole,
  deriveManifestId,
  type PipelineCandidate,
} from "./pipeline-candidate.js";

export const GNM_HEAD_CANDIDATE_SCHEMA_VERSION = "openclinxr.gnm-head-candidate.v1" as const;
/** Same provenance schema version as tools/.../anny/humanoid_provenance.py. */
export const GNM_HEAD_PROVENANCE_SCHEMA_VERSION = "openclinxr.generated-humanoid-provenance.v1" as const;

export const GNM_HEAD_CANDIDATE_CLAIM_SCOPE =
  "gnm_head_v4_candidate_contract_complement_to_anny_phenotype_not_quest_production_or_clinical_readiness" as const;

export const GNM_HEAD_TECHNOLOGY_ID = "google_gnm_head_v4" as const;
export const GNM_INCUMBENT_TECHNOLOGY_ID = "anny_mpfb2_incumbent" as const;
export const GNM_BODY_PREVIEW_ARTIFACT_ID = "google_gnm_body_preview" as const;

/** Supplied upstream pins. The commit is preserved verbatim as supplied. */
export const GNM_HEAD_REPOSITORY_URL = "https://github.com/google/GNM" as const;
export const GNM_HEAD_REPOSITORY_COMMIT = "69a73d4" as const;
export const GNM_HEAD_WEIGHTS_URL = "https://huggingface.co/google/gnm-v4" as const;
export const GNM_HEAD_WEIGHTS_REPOSITORY = "google/gnm-v4" as const;
export const GNM_HEAD_ARXIV_ID = "arXiv:2607.23687" as const;

/** Distinct from the Anny python modes (`orchestrate`, `blender_only_rebake`). */
export const GNM_HEAD_DERIVATION_MODE = "gnm_head_v4_candidate" as const;
export const GNM_HEAD_GENERATOR_MODE =
  "google_gnm_head_v4_head_only_complement_to_anny_phenotype_mpfb2" as const;
export const GNM_HEAD_TOOL_VERSION = "openclinxr-google-gnm-head-v4-candidate-contract-v1" as const;

/** MADR 0046 standing parameters. */
export const GNM_HEAD_MADR0046_REVENUE_BAND = "below_usd_1m" as const;
export const GNM_HEAD_MADR0046_TERRITORY = "US_only" as const;
export const GNM_HEAD_GOVERNING_MADRS = ["MADR 0016", "MADR 0046", "MADR 0049"] as const;

export const GNM_HEAD_NOT_EVIDENCE_FOR = [
  ...new Set([
    ...PIPELINE_CANDIDATE_NOT_EVIDENCE_FOR,
    "quest_readiness",
    "production_asset_readiness",
    "b_plus_visual_realism_gate",
    "gnm_body_preview_quality",
    "independent_licence_verification",
    "anatomical_correctness",
  ]),
] as readonly string[];

export const GNM_HEAD_RUBRIC_CRITERION_IDS = [
  "licence_provenance",
  "facial_anatomy",
  "eyes",
  "teeth",
  "tongue",
  "expression_granularity",
  "demographic_interpretability",
  "rigging_and_seam_work",
  "quest3_budget_posture",
] as const;
export type GnmHeadRubricCriterionId = (typeof GNM_HEAD_RUBRIC_CRITERION_IDS)[number];
export type GnmHeadRubricRating = CagematchFeasibilityCriterion["technologies"][string]["rating"];

// --- Licence assertions + gate ---------------------------------------------

export type GnmLicenceEvidenceStatus =
  | "supplied_assertion_not_independently_verified"
  | "independently_verified";

export type GnmLicenceVerification = {
  verifiedAt: string;
  verifier: string;
  evidencePaths: string[];
};

export type GnmLicenceVerificationInput = GnmLicenceVerification;

export type GnmComponentLicenceAssertion = {
  componentId: "google_gnm_repository_code" | "google_gnm_v4_weights";
  componentLabel: string;
  uri: string;
  /** Pinned revision as supplied; null where the supplied facts name no revision. */
  revision: string | null;
  licenceId: string;
  evidenceStatus: GnmLicenceEvidenceStatus;
  verification: GnmLicenceVerification | null;
};

export type GnmLicenceGateStatus =
  | "clean_under_supplied_assertion_pending_independent_verification"
  | "clean_independently_verified"
  | "blocked";

export type GnmHeadLicenceGateResult = {
  gateId: "gnm_head_v4_licence_gate_v1";
  status: GnmLicenceGateStatus;
  /** A clean gate under a supplied assertion never promotes by itself. */
  promotionAllowed: false;
  evidenceStatus: GnmLicenceEvidenceStatus;
  governingMadrs: string[];
  components: {
    code: GnmComponentLicenceAssertion;
    weights: GnmComponentLicenceAssertion;
  };
  commercialUse: {
    status: "permitted_under_apache_2_assertion" | "blocked_unconfirmed_commercial_rights";
    licenceId: string;
    evidenceStatus: GnmLicenceEvidenceStatus;
  };
  revenueBand: {
    declaredBand: string;
    madr0046StandingBand: typeof GNM_HEAD_MADR0046_REVENUE_BAND;
    parameterAligned: boolean;
    licenceRevenueRestriction: "none_under_apache_2_assertion" | "unknown_due_to_non_apache_2_assertion";
    status:
      | "clean_no_revenue_restriction_under_apache_2_and_madr_0046_aligned"
      | "blocked_declared_parameter_mismatch"
      | "blocked_unconfirmed_commercial_rights";
    evidenceStatus: GnmLicenceEvidenceStatus;
  };
  territory: {
    declaredTerritory: string;
    madr0046StandingTerritory: typeof GNM_HEAD_MADR0046_TERRITORY;
    parameterAligned: boolean;
    licenceTerritoryRestriction: "none_under_apache_2_assertion" | "unknown_due_to_non_apache_2_assertion";
    status:
      | "clean_no_territory_restriction_under_apache_2_and_madr_0046_aligned"
      | "blocked_declared_parameter_mismatch"
      | "blocked_unconfirmed_commercial_rights";
    evidenceStatus: GnmLicenceEvidenceStatus;
  };
  blockers: string[];
};

export type GnmLicenceGateInput = {
  code: GnmComponentLicenceAssertion;
  weights: GnmComponentLicenceAssertion;
  declaredAnnualRevenueBand: string;
  declaredOperatingTerritory: string;
};

/**
 * Evaluate the licence gate. Apache-2.0 (as asserted) carries no commercial,
 * revenue-band, or territory restriction, so those dimensions are clean —
 * but only as far as the weakest component's evidence status reaches.
 */
export function evaluateGnmHeadLicenceGate(input: GnmLicenceGateInput): GnmHeadLicenceGateResult {
  const { code, weights } = input;
  const codeApache = code.licenceId === "Apache-2.0";
  const weightsApache = weights.licenceId === "Apache-2.0";
  const allApache = codeApache && weightsApache;
  const revenueAligned = input.declaredAnnualRevenueBand === GNM_HEAD_MADR0046_REVENUE_BAND;
  const territoryAligned = input.declaredOperatingTerritory === GNM_HEAD_MADR0046_TERRITORY;
  const weakest: GnmLicenceEvidenceStatus =
    code.evidenceStatus === "independently_verified" && weights.evidenceStatus === "independently_verified"
      ? "independently_verified"
      : "supplied_assertion_not_independently_verified";

  const blockers: string[] = [];
  if (!codeApache) blockers.push("gnm_repository_code_licence_not_apache_2_under_assertion");
  if (!weightsApache) blockers.push("gnm_v4_weights_licence_not_apache_2_under_assertion");
  if (!revenueAligned) blockers.push("declared_revenue_band_mismatches_madr_0046_standing_parameter_below_usd_1m");
  if (!territoryAligned) blockers.push("declared_territory_mismatches_madr_0046_standing_parameter_us_only");
  if (code.evidenceStatus !== "independently_verified") {
    blockers.push("gnm_repository_code_licence_independent_verification_pending");
  }
  if (weights.evidenceStatus !== "independently_verified") {
    blockers.push("gnm_v4_weights_licence_independent_verification_pending");
  }

  const hardBlocked = !allApache || !revenueAligned || !territoryAligned;
  const status: GnmLicenceGateStatus = hardBlocked
    ? "blocked"
    : weakest === "independently_verified"
      ? "clean_independently_verified"
      : "clean_under_supplied_assertion_pending_independent_verification";

  return {
    gateId: "gnm_head_v4_licence_gate_v1",
    status,
    promotionAllowed: false,
    evidenceStatus: weakest,
    governingMadrs: [...GNM_HEAD_GOVERNING_MADRS],
    components: { code, weights },
    commercialUse: {
      status: allApache ? "permitted_under_apache_2_assertion" : "blocked_unconfirmed_commercial_rights",
      licenceId: allApache ? "Apache-2.0" : `${code.licenceId}+${weights.licenceId}`,
      evidenceStatus: weakest,
    },
    revenueBand: {
      declaredBand: input.declaredAnnualRevenueBand,
      madr0046StandingBand: GNM_HEAD_MADR0046_REVENUE_BAND,
      parameterAligned: revenueAligned,
      licenceRevenueRestriction: allApache
        ? "none_under_apache_2_assertion"
        : "unknown_due_to_non_apache_2_assertion",
      status: !allApache
        ? "blocked_unconfirmed_commercial_rights"
        : revenueAligned
          ? "clean_no_revenue_restriction_under_apache_2_and_madr_0046_aligned"
          : "blocked_declared_parameter_mismatch",
      evidenceStatus: weakest,
    },
    territory: {
      declaredTerritory: input.declaredOperatingTerritory,
      madr0046StandingTerritory: GNM_HEAD_MADR0046_TERRITORY,
      parameterAligned: territoryAligned,
      licenceTerritoryRestriction: allApache
        ? "none_under_apache_2_assertion"
        : "unknown_due_to_non_apache_2_assertion",
      status: !allApache
        ? "blocked_unconfirmed_commercial_rights"
        : territoryAligned
          ? "clean_no_territory_restriction_under_apache_2_and_madr_0046_aligned"
          : "blocked_declared_parameter_mismatch",
      evidenceStatus: weakest,
    },
    blockers,
  };
}

// --- Side-by-side rubric (cagematch-compatible shape) -----------------------

export type GnmRubricTechnologyOverride = {
  rating: GnmHeadRubricRating;
  note: string;
  /** Required for a `pass` rating: a pass is an evidence claim, not an opinion. */
  evidencePaths?: string[];
};

export type GnmRubricOverride = {
  gnmHead?: GnmRubricTechnologyOverride;
  incumbent?: GnmRubricTechnologyOverride;
};

export type GnmRubricOverrides = Partial<Record<GnmHeadRubricCriterionId, GnmRubricOverride>>;

const RUBRIC_DEFINITIONS: Array<{
  criterionId: GnmHeadRubricCriterionId;
  label: string;
  question: string;
  weight: CagematchFeasibilityCriterion["weight"];
  gnmNote: string;
  incumbentNote: string;
  gnmRating?: GnmHeadRubricRating;
  incumbentRating?: GnmHeadRubricRating;
}> = [
  {
    criterionId: "licence_provenance",
    label: "Licence and provenance",
    question:
      "Can the head candidate be used commercially within the declared MADR 0046 revenue band and territory, with code and weights rights recorded separately?",
    weight: "required",
    gnmRating: "warn",
    incumbentRating: "warn",
    gnmNote:
      "Supplied assertion: Apache-2.0 for google/GNM at 69a73d4 and for google/gnm-v4 weights. Not independently verified in this slice; gate is clean only under that supplied assertion.",
    incumbentNote:
      "Recorded in humanoid_provenance.py chains (Anny code Apache-2.0, MPFB2 adapted assets CC0 per the source record); rebake-mode chains inherit rather than re-verify, so this row stays warn.",
  },
  {
    criterionId: "facial_anatomy",
    label: "Facial anatomy",
    question: "Does the head surface support case-appropriate facial anatomy under isolated lab inspection?",
    weight: "important",
    gnmNote:
      "Unknown: no GNM Head bake or lab capture exists in this slice. No anatomical-correctness claim is made from the upstream name or paper alone.",
    incumbentNote:
      "Unknown in this rubric: per-candidate lab captures decide; no incumbent anatomy claim is carried into this comparison.",
  },
  {
    criterionId: "eyes",
    label: "Eyes",
    question: "Are eye geometry, gaze, and blink controls present and inspectable?",
    weight: "important",
    gnmNote:
      "Unknown: eye presence, gaze, and blink control surface are unmeasured until a local bake passes rig/face inspection.",
    incumbentNote:
      "Unknown in this rubric: existing lab modes check gaze/blink per candidate; nothing here pre-credits either side.",
  },
  {
    criterionId: "teeth",
    label: "Teeth",
    question: "Are teeth present and formed well enough for mouth-open inspection?",
    weight: "important",
    gnmNote: "Unknown: teeth presence and form are not asserted for GNM Head V4 without a measured bake.",
    incumbentNote: "Unknown in this rubric: teeth are decided by per-candidate mouth-open captures, not by source label.",
  },
  {
    criterionId: "tongue",
    label: "Tongue",
    question: "Is a tongue present and formed well enough for mouth-open inspection?",
    weight: "important",
    gnmNote: "Unknown: tongue presence and form are not asserted for GNM Head V4 without a measured bake.",
    incumbentNote: "Unknown in this rubric: tongue is decided by per-candidate mouth-open captures, not by source label.",
  },
  {
    criterionId: "expression_granularity",
    label: "Expression granularity",
    question: "Is the expression/morph control surface granular enough for viseme and emotion timelines?",
    weight: "important",
    gnmNote:
      "Unknown: the GNM expression control surface is unmapped to the viseme/emotion lab modes until inspectable morph or rig evidence exists.",
    incumbentNote:
      "Unknown in this rubric: expression granularity is measured per candidate by morph/phoneme and emotion-transition captures.",
  },
  {
    criterionId: "demographic_interpretability",
    label: "Demographic interpretability",
    question:
      "Can authored Anny phenotype parameters (the source of truth) be interpreted reproducibly in the head candidate without GNM redefining them?",
    weight: "important",
    gnmNote:
      "Unknown: whether GNM conditioning maps interpretably onto Anny phenotype parameters is unmeasured. By contract GNM must not redefine phenotype; Anny remains the source of truth.",
    incumbentNote:
      "Anny phenotype is the authored source of truth by repo convention; rendered demographic readback per candidate is still unmeasured here.",
  },
  {
    criterionId: "rigging_and_seam_work",
    label: "Rigging and seam work",
    question: "Can the head be rigged to the canonical skeleton with an acceptable head/neck seam?",
    weight: "important",
    gnmNote:
      "Unknown: rig transfer, skinning, and head/neck seam behaviour are unmeasured until a bake is rigged and captured.",
    incumbentNote:
      "Unknown in this rubric: seam and skinning quality are per-candidate rig-inspection outcomes, not source labels.",
  },
  {
    criterionId: "quest3_budget_posture",
    label: "Quest 3 budget posture",
    question: "Does a measured, optimized GLB fit the lab budget gates, with worn-headset evidence before any Quest claim?",
    weight: "important",
    gnmNote:
      "Unknown: no GLB has been measured or optimized in this slice and there is no worn-headset evidence. Budget posture is not inferred from the upstream model name.",
    incumbentNote:
      "Unknown in this rubric: budget is judged per measured GLB after optimization; lab size/vertex gates are not Quest readiness.",
  },
];

/**
 * Side-by-side rubric in the CagematchFeasibilityCriterion shape.
 * Defaults are `not_evaluated` (licence `warn`); a caller override of `pass`
 * requires evidence paths, which are appended to the note.
 */
export function buildGnmHeadSideBySideRubric(
  overrides: GnmRubricOverrides = {},
): CagematchFeasibilityCriterion[] {
  const knownIds = new Set<string>(GNM_HEAD_RUBRIC_CRITERION_IDS);
  for (const key of Object.keys(overrides)) {
    if (!knownIds.has(key)) throw new Error(`unknown GNM rubric criterion: ${key}`);
  }
  const resolveSide = (
    criterionId: GnmHeadRubricCriterionId,
    side: "gnmHead" | "incumbent",
    fallback: { rating: GnmHeadRubricRating; note: string },
  ): { rating: GnmHeadRubricRating; note: string } => {
    const override = overrides[criterionId]?.[side];
    if (!override) return fallback;
    const note = override.note.trim();
    if (!note) throw new Error(`rubric override for ${criterionId}/${side} requires a nonempty note`);
    const evidencePaths = (override.evidencePaths ?? []).filter((p) => typeof p === "string" && p.trim());
    if (override.rating === "pass" && evidencePaths.length === 0) {
      throw new Error(`pass rating for ${criterionId}/${side} requires evidencePaths`);
    }
    return {
      rating: override.rating,
      note: evidencePaths.length > 0 ? `${note} Evidence: ${evidencePaths.join(", ")}` : note,
    };
  };

  return RUBRIC_DEFINITIONS.map((def) => ({
    criterionId: def.criterionId,
    label: def.label,
    question: def.question,
    weight: def.weight,
    technologies: {
      [GNM_HEAD_TECHNOLOGY_ID]: resolveSide(def.criterionId, "gnmHead", {
        rating: def.gnmRating ?? "not_evaluated",
        note: def.gnmNote,
      }),
      [GNM_INCUMBENT_TECHNOLOGY_ID]: resolveSide(def.criterionId, "incumbent", {
        rating: def.incumbentRating ?? "not_evaluated",
        note: def.incumbentNote,
      }),
    },
  }));
}

// --- Candidate + provenance -------------------------------------------------

export type GnmHeadScope = {
  includedArtifactIds: ["google_gnm_head_v4"];
  excludedArtifacts: Array<{
    artifactId: typeof GNM_BODY_PREVIEW_ARTIFACT_ID;
    disposition: "excluded_out_of_scope";
    reason: string;
  }>;
  headOnly: true;
  gnmBodyPreviewIncluded: false;
};

export type GnmHeadUpstreamPin = {
  repositoryUrl: typeof GNM_HEAD_REPOSITORY_URL;
  repositoryCommit: typeof GNM_HEAD_REPOSITORY_COMMIT;
  weightsUrl: typeof GNM_HEAD_WEIGHTS_URL;
  weightsRepository: typeof GNM_HEAD_WEIGHTS_REPOSITORY;
  arxivId: typeof GNM_HEAD_ARXIV_ID;
};

export type GnmHeadProvenance = {
  schemaVersion: typeof GNM_HEAD_PROVENANCE_SCHEMA_VERSION;
  derivationMode: typeof GNM_HEAD_DERIVATION_MODE;
  generatorMode: typeof GNM_HEAD_GENERATOR_MODE;
  toolVersion: typeof GNM_HEAD_TOOL_VERSION;
  scenarioId: string | null;
  actorId: string | null;
  actorRole: string | null;
  assetPath: string | null;
  outputSha256: string | null;
  outputBytes: number | null;
  generatedAt: string;
  phenotypeSource: string;
  promptOrCaseParameterHash: string | null;
  sourceOriginChain: {
    status: "supplied_upstream_pin_not_locally_reverified";
    repositoryUrl: string;
    repositoryCommit: string;
    weightsUrl: string;
    weightsRepository: string;
    arxivId: string;
    scope: "google_gnm_head_v4_only";
    excludedArtifacts: string[];
    gnmBodyPreviewIncluded: false;
    notRun: string[];
  };
  licenseChain: {
    status:
      | "supplied_assertion_pending_independent_verification"
      | "independently_verified_at_pinned_revision"
      | "blocked_gate";
    codeLicence: GnmComponentLicenceAssertion;
    weightsLicence: GnmComponentLicenceAssertion;
    licenceGateStatus: GnmLicenceGateStatus;
    declaredAnnualRevenueBand: string;
    declaredOperatingTerritory: string;
    governingMadrs: string[];
    notRun: string[];
  };
  derivativeLineage: {
    status: "gnm_head_candidate_complement_derivative";
    caseId: string | null;
    actorId: string | null;
    actorRole: string | null;
    reuseKey: string | null;
    phenotypeSourceOfTruth: "anny_phenotype";
    phenotypeSource: string;
    incumbent: typeof GNM_INCUMBENT_TECHNOLOGY_ID;
    gnmDefinesPhenotype: false;
    sourceParametersHash: string | null;
    notRun: string[];
  };
  notEvidenceFor: string[];
  sourceNotes: string[];
  explicitUnknown: string[];
};

export type GnmHeadCandidate = {
  schemaVersion: typeof GNM_HEAD_CANDIDATE_SCHEMA_VERSION;
  candidateId: string;
  group: string;
  manifestId: string;
  role: string;
  technologyId: typeof GNM_HEAD_TECHNOLOGY_ID;
  displayName: "Google GNM Head V4";
  claimScope: typeof GNM_HEAD_CANDIDATE_CLAIM_SCOPE;
  scope: GnmHeadScope;
  phenotypeAuthority: {
    phenotypeSourceOfTruth: "anny_phenotype";
    phenotypeSource: string;
    gnmRole: "head_candidate_complement_only";
    gnmDefinesPhenotype: false;
    incumbentTechnologyId: typeof GNM_INCUMBENT_TECHNOLOGY_ID;
    mpfb2Posture: "retained_as_existing_adjunct_not_replaced_by_gnm_head";
  };
  upstream: GnmHeadUpstreamPin;
  licenceGate: GnmHeadLicenceGateResult;
  provenance: GnmHeadProvenance;
  rubric: CagematchFeasibilityCriterion[];
  falseGates: {
    bPlusRealism: false;
    questReadiness: false;
    productionReadiness: false;
    learnerReadiness: false;
    clinicalValidity: false;
    scoringValidity: false;
    gnmBodyPreviewIncluded: false;
    gnmDefinesPhenotype: false;
  };
  promotionAllowed: false;
  blockers: string[];
  nextEvidenceRequired: string[];
  notEvidenceFor: string[];
};

export type BuildGnmHeadCandidateInput = {
  group: string;
  manifestId: string;
  role?: string;
  scenarioId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  phenotypeSource?: string;
  declaredAnnualRevenueBand?: string;
  declaredOperatingTerritory?: string;
  codeLicenceId?: string;
  weightsLicenceId?: string;
  licenceVerifications?: {
    code?: GnmLicenceVerificationInput | null;
    weights?: GnmLicenceVerificationInput | null;
  };
  assetPath?: string | null;
  outputSha256?: string | null;
  outputBytes?: number | null;
  promptOrCaseParameterHash?: string | null;
  rubricOverrides?: GnmRubricOverrides;
  generatedAt?: string;
};

const SHA256_RE = /^[a-f0-9]{64}$/u;

function buildComponentAssertion(
  componentId: GnmComponentLicenceAssertion["componentId"],
  licenceIdOverride: string | undefined,
  verification: GnmLicenceVerificationInput | null | undefined,
): GnmComponentLicenceAssertion {
  const base =
    componentId === "google_gnm_repository_code"
      ? {
          componentLabel: "Google GNM repository code",
          uri: GNM_HEAD_REPOSITORY_URL,
          revision: GNM_HEAD_REPOSITORY_COMMIT as string | null,
        }
      : {
          componentLabel: "Google GNM V4 weights (google/gnm-v4)",
          uri: GNM_HEAD_WEIGHTS_URL,
          // The supplied facts name the weights repository but no revision.
          revision: null as string | null,
        };
  if (verification == null) {
    return {
      componentId,
      ...base,
      licenceId: licenceIdOverride ?? "Apache-2.0",
      evidenceStatus: "supplied_assertion_not_independently_verified",
      verification: null,
    };
  }
  const verifiedAt = verification.verifiedAt?.trim() ?? "";
  const verifier = verification.verifier?.trim() ?? "";
  const evidencePaths = (verification.evidencePaths ?? []).filter(
    (p) => typeof p === "string" && p.trim(),
  );
  if (!verifiedAt || !verifier || evidencePaths.length === 0) {
    throw new Error(
      `incomplete licence verification for ${componentId}: verifiedAt, verifier, and nonempty evidencePaths are required`,
    );
  }
  return {
    componentId,
    ...base,
    licenceId: licenceIdOverride ?? "Apache-2.0",
    evidenceStatus: "independently_verified",
    verification: { verifiedAt, verifier, evidencePaths },
  };
}

export function buildGnmHeadCandidate(input: BuildGnmHeadCandidateInput): GnmHeadCandidate {
  const group = input.group?.trim() ?? "";
  if (!group) throw new Error("group must be a nonempty string");
  const manifestId = deriveManifestId(input.manifestId?.trim() ?? "");
  if (!manifestId || manifestId.includes("/")) throw new Error("manifestId must be a nonempty id without '/'");

  const assetPath = input.assetPath ?? null;
  const outputSha256 = input.outputSha256 ?? null;
  const outputBytes = input.outputBytes ?? null;
  const promptOrCaseParameterHash = input.promptOrCaseParameterHash ?? null;
  if (outputSha256 !== null && !SHA256_RE.test(outputSha256)) {
    throw new Error("outputSha256 must be 64 lowercase hex characters");
  }
  if (promptOrCaseParameterHash !== null && !SHA256_RE.test(promptOrCaseParameterHash)) {
    throw new Error("promptOrCaseParameterHash must be 64 lowercase hex characters");
  }
  if (outputBytes !== null && (!Number.isInteger(outputBytes) || outputBytes <= 0)) {
    throw new Error("outputBytes must be a positive integer");
  }
  if (assetPath === null && (outputSha256 !== null || outputBytes !== null)) {
    throw new Error("outputSha256/outputBytes require an assetPath; refusing a measurement without an artifact");
  }

  const code = buildComponentAssertion(
    "google_gnm_repository_code",
    input.codeLicenceId,
    input.licenceVerifications?.code,
  );
  const weights = buildComponentAssertion(
    "google_gnm_v4_weights",
    input.weightsLicenceId,
    input.licenceVerifications?.weights,
  );
  const declaredAnnualRevenueBand = input.declaredAnnualRevenueBand ?? GNM_HEAD_MADR0046_REVENUE_BAND;
  const declaredOperatingTerritory = input.declaredOperatingTerritory ?? GNM_HEAD_MADR0046_TERRITORY;
  const licenceGate = evaluateGnmHeadLicenceGate({
    code,
    weights,
    declaredAnnualRevenueBand,
    declaredOperatingTerritory,
  });

  const phenotypeSource = input.phenotypeSource?.trim() || "unknown";
  const scenarioId = input.scenarioId ?? null;
  const actorId = input.actorId ?? null;
  const actorRole = input.actorRole ?? null;
  const reuseKey =
    scenarioId && actorId && actorRole ? `${scenarioId}:${actorId}:${actorRole}:gnm_head_candidate` : null;

  const pendingVerifications = licenceGate.blockers.filter((b) => b.endsWith("independent_verification_pending"));
  const licenseChainStatus: GnmHeadProvenance["licenseChain"]["status"] =
    licenceGate.status === "clean_independently_verified"
      ? "independently_verified_at_pinned_revision"
      : licenceGate.status === "blocked"
        ? "blocked_gate"
        : "supplied_assertion_pending_independent_verification";

  const explicitUnknown: string[] = [
    "google_gnm_v4_head_output_quality_for_openclinxr_cases_not_measured_in_this_slice",
    "facial_anatomy_eyes_teeth_tongue_expression_rigging_and_seam_posture_unknown_until_local_bake_and_lab_capture",
    "quest_3_budget_posture_unknown_until_measured_glb_optimization_and_worn_headset_evidence",
  ];
  if (promptOrCaseParameterHash === null) {
    explicitUnknown.push("prompt_or_case_parameter_hash_not_supplied_no_gnm_bake_recorded");
  }
  if (phenotypeSource === "unknown") {
    explicitUnknown.push("phenotype_source_not_supplied_by_caller");
  }
  if (weights.revision === null) {
    explicitUnknown.push("weights_revision_not_named_in_supplied_facts");
  }

  const provenance: GnmHeadProvenance = {
    schemaVersion: GNM_HEAD_PROVENANCE_SCHEMA_VERSION,
    derivationMode: GNM_HEAD_DERIVATION_MODE,
    generatorMode: GNM_HEAD_GENERATOR_MODE,
    toolVersion: GNM_HEAD_TOOL_VERSION,
    scenarioId,
    actorId,
    actorRole,
    assetPath,
    outputSha256,
    outputBytes,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    phenotypeSource,
    promptOrCaseParameterHash,
    sourceOriginChain: {
      status: "supplied_upstream_pin_not_locally_reverified",
      repositoryUrl: GNM_HEAD_REPOSITORY_URL,
      repositoryCommit: GNM_HEAD_REPOSITORY_COMMIT,
      weightsUrl: GNM_HEAD_WEIGHTS_URL,
      weightsRepository: GNM_HEAD_WEIGHTS_REPOSITORY,
      arxivId: GNM_HEAD_ARXIV_ID,
      scope: "google_gnm_head_v4_only",
      excludedArtifacts: [GNM_BODY_PREVIEW_ARTIFACT_ID],
      gnmBodyPreviewIncluded: false,
      notRun: [
        "gnm_head_generation_in_this_contract_slice",
        "gnm_body_preview_generation",
        ...(pendingVerifications.length > 0 ? ["licence_text_reverification_at_pinned_revision"] : []),
      ],
    },
    licenseChain: {
      status: licenseChainStatus,
      codeLicence: code,
      weightsLicence: weights,
      licenceGateStatus: licenceGate.status,
      declaredAnnualRevenueBand,
      declaredOperatingTerritory,
      governingMadrs: [...GNM_HEAD_GOVERNING_MADRS],
      notRun: [...pendingVerifications],
    },
    derivativeLineage: {
      status: "gnm_head_candidate_complement_derivative",
      caseId: scenarioId,
      actorId,
      actorRole,
      reuseKey,
      phenotypeSourceOfTruth: "anny_phenotype",
      phenotypeSource,
      incumbent: GNM_INCUMBENT_TECHNOLOGY_ID,
      gnmDefinesPhenotype: false,
      sourceParametersHash: promptOrCaseParameterHash,
      notRun: ["gnm_body_preview_generation", "gnm_head_generation_in_this_contract_slice"],
    },
    notEvidenceFor: [...GNM_HEAD_NOT_EVIDENCE_FOR],
    sourceNotes: [
      "Google GNM Head V4 candidate complementing the Anny phenotype source of truth and the MPFB2 adjunct; GNM does not define phenotype.",
      `Upstream pin as supplied: ${GNM_HEAD_REPOSITORY_URL} @ ${GNM_HEAD_REPOSITORY_COMMIT}; weights ${GNM_HEAD_WEIGHTS_URL}; ${GNM_HEAD_ARXIV_ID}.`,
      "GNM Body preview is excluded from this candidate's scope; any body use needs a separate scope decision.",
      `Licence gate status: ${licenceGate.status} (promotionAllowed=false). Supplied assertions are distinguished from independent verification per component.`,
    ],
    explicitUnknown,
  };

  const blockers: string[] = [...licenceGate.blockers];
  if (assetPath === null) blockers.push("measured_output_artifact_not_supplied");
  blockers.push("gnm_head_generation_not_run_in_this_contract_slice");
  blockers.push("isolated_lab_capture_and_rig_inspection_not_supplied");
  blockers.push("worn_headset_evidence_not_supplied");

  return {
    schemaVersion: GNM_HEAD_CANDIDATE_SCHEMA_VERSION,
    candidateId: buildCandidateId(group, manifestId),
    group,
    manifestId,
    role: input.role?.trim() || deriveCandidateRole(manifestId),
    technologyId: GNM_HEAD_TECHNOLOGY_ID,
    displayName: "Google GNM Head V4",
    claimScope: GNM_HEAD_CANDIDATE_CLAIM_SCOPE,
    scope: {
      includedArtifactIds: ["google_gnm_head_v4"],
      excludedArtifacts: [
        {
          artifactId: GNM_BODY_PREVIEW_ARTIFACT_ID,
          disposition: "excluded_out_of_scope",
          reason:
            "Phase 3B lane covers GNM Head V4 only. The GNM Body preview is not evaluated, imported, or promoted by this candidate.",
        },
      ],
      headOnly: true,
      gnmBodyPreviewIncluded: false,
    },
    phenotypeAuthority: {
      phenotypeSourceOfTruth: "anny_phenotype",
      phenotypeSource,
      gnmRole: "head_candidate_complement_only",
      gnmDefinesPhenotype: false,
      incumbentTechnologyId: GNM_INCUMBENT_TECHNOLOGY_ID,
      mpfb2Posture: "retained_as_existing_adjunct_not_replaced_by_gnm_head",
    },
    upstream: {
      repositoryUrl: GNM_HEAD_REPOSITORY_URL,
      repositoryCommit: GNM_HEAD_REPOSITORY_COMMIT,
      weightsUrl: GNM_HEAD_WEIGHTS_URL,
      weightsRepository: GNM_HEAD_WEIGHTS_REPOSITORY,
      arxivId: GNM_HEAD_ARXIV_ID,
    },
    licenceGate,
    provenance,
    rubric: buildGnmHeadSideBySideRubric(input.rubricOverrides),
    falseGates: {
      bPlusRealism: false,
      questReadiness: false,
      productionReadiness: false,
      learnerReadiness: false,
      clinicalValidity: false,
      scoringValidity: false,
      gnmBodyPreviewIncluded: false,
      gnmDefinesPhenotype: false,
    },
    promotionAllowed: false,
    blockers,
    nextEvidenceRequired: [
      ...(pendingVerifications.length > 0
        ? ["independent_licence_verification_at_pinned_repository_commit_and_weights_revision"]
        : []),
      "local_gnm_head_v4_bake_with_prompt_or_case_parameter_hash_and_output_sha256",
      "isolated_model_vetting_lab_captures_rig_morph_eyes_teeth_tongue_expression_and_seam_inspection",
      "measured_glb_budget_and_quest_3_worn_headset_evidence_before_any_quest_claim",
      "separate_scope_decision_before_any_gnm_body_preview_use",
    ],
    notEvidenceFor: [...GNM_HEAD_NOT_EVIDENCE_FOR],
  };
}

/**
 * Adapt a validated GNM candidate onto the shared PipelineCandidate shape.
 * Requires measured artifact metadata from the caller; nothing is fabricated.
 */
export function buildGnmHeadPipelineCandidate(
  candidate: GnmHeadCandidate,
  measured: { glbPath: string; sizeBytes: number; modifiedAt: string },
): PipelineCandidate {
  if (!measured.glbPath?.trim()) throw new Error("glbPath must be a nonempty string");
  if (!Number.isInteger(measured.sizeBytes) || measured.sizeBytes <= 0) {
    throw new Error("sizeBytes must be a positive integer");
  }
  if (!measured.modifiedAt?.trim()) throw new Error("modifiedAt must be a nonempty string");
  return {
    candidateId: candidate.candidateId,
    group: candidate.group,
    manifestId: candidate.manifestId,
    role: candidate.role,
    glbPath: measured.glbPath,
    sizeBytes: measured.sizeBytes,
    modifiedAt: measured.modifiedAt,
    visionScore: null,
    riggingSummary: null,
    thumbnailPath: null,
    promotion: null,
    notEvidenceFor: [...PIPELINE_CANDIDATE_NOT_EVIDENCE_FOR],
  };
}

// --- Validation -------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, path: string, errors: string[]): void {
  if (typeof value !== "string" || value.length === 0) errors.push(`${path} must be a nonempty string`);
}

function requireLiteral(value: unknown, expected: unknown, path: string, errors: string[]): void {
  if (value !== expected) errors.push(`${path} must be ${String(expected)}`);
}

function requireRecord(value: unknown, path: string, errors: string[]): value is Record<string, unknown> {
  if (!isRecord(value)) errors.push(`${path} must be an object`);
  return isRecord(value);
}

function requireStringArrayIncludes(value: unknown, expected: string, path: string, errors: string[]): void {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string") || !value.includes(expected)) {
    errors.push(`${path} must include ${expected}`);
  }
}

function validateComponentAssertion(value: unknown, path: string, errors: string[]): void {
  if (!requireRecord(value, path, errors)) return;
  requireString(value["componentId"], `${path}/componentId`, errors);
  requireString(value["uri"], `${path}/uri`, errors);
  requireString(value["licenceId"], `${path}/licenceId`, errors);
  const status = value["evidenceStatus"];
  if (status !== "supplied_assertion_not_independently_verified" && status !== "independently_verified") {
    errors.push(`${path}/evidenceStatus must be supplied_assertion_not_independently_verified or independently_verified`);
    return;
  }
  const verification = value["verification"];
  if (status === "independently_verified") {
    if (!requireRecord(verification, `${path}/verification`, errors)) return;
    requireString(verification["verifiedAt"], `${path}/verification/verifiedAt`, errors);
    requireString(verification["verifier"], `${path}/verification/verifier`, errors);
    if (
      !Array.isArray(verification["evidencePaths"]) ||
      verification["evidencePaths"].length === 0 ||
      !verification["evidencePaths"].every((p) => typeof p === "string" && p.length > 0)
    ) {
      errors.push(`${path}/verification/evidencePaths must be a nonempty array of nonempty strings`);
    }
  } else if (verification !== null) {
    errors.push(`${path}/verification must be null unless evidenceStatus is independently_verified`);
  }
}

function validateLicenceGate(value: unknown, path: string, errors: string[]): void {
  if (!requireRecord(value, path, errors)) return;
  requireLiteral(value["gateId"], "gnm_head_v4_licence_gate_v1", `${path}/gateId`, errors);
  requireLiteral(value["promotionAllowed"], false, `${path}/promotionAllowed`, errors);
  const status = value["status"];
  const knownStatuses = [
    "clean_under_supplied_assertion_pending_independent_verification",
    "clean_independently_verified",
    "blocked",
  ];
  if (!knownStatuses.includes(String(status))) errors.push(`${path}/status must be a known licence gate status`);
  const components = value["components"];
  let bothVerified = false;
  if (requireRecord(components, `${path}/components`, errors)) {
    validateComponentAssertion(components["code"], `${path}/components/code`, errors);
    validateComponentAssertion(components["weights"], `${path}/components/weights`, errors);
    const codeRec = isRecord(components["code"]) ? components["code"] : null;
    const weightsRec = isRecord(components["weights"]) ? components["weights"] : null;
    bothVerified =
      codeRec?.["evidenceStatus"] === "independently_verified" &&
      weightsRec?.["evidenceStatus"] === "independently_verified";
    const bothApache = codeRec?.["licenceId"] === "Apache-2.0" && weightsRec?.["licenceId"] === "Apache-2.0";
    if (!bothApache && status !== "blocked") {
      errors.push(`${path}/status must be blocked when a component licenceId is not Apache-2.0`);
    }
  }
  if (status === "clean_independently_verified" && !bothVerified) {
    errors.push(`${path}/status clean_independently_verified requires both components independently_verified`);
  }
  if (status === "clean_under_supplied_assertion_pending_independent_verification" && bothVerified) {
    errors.push(`${path}/status must be clean_independently_verified when both components are independently_verified`);
  }
  for (const dim of ["commercialUse", "revenueBand", "territory"] as const) {
    if (!requireRecord(value[dim], `${path}/${dim}`, errors)) continue;
    const rec = value[dim] as Record<string, unknown>;
    requireString(rec["status"], `${path}/${dim}/status`, errors);
    if (rec["evidenceStatus"] !== "supplied_assertion_not_independently_verified" && rec["evidenceStatus"] !== "independently_verified") {
      errors.push(`${path}/${dim}/evidenceStatus must be a known evidence status`);
    }
  }
  const revenueBand = isRecord(value["revenueBand"]) ? value["revenueBand"] : null;
  if (revenueBand && status !== "blocked" && revenueBand["parameterAligned"] !== true) {
    errors.push(`${path}/status must be blocked when revenueBand.parameterAligned is not true`);
  }
  const territory = isRecord(value["territory"]) ? value["territory"] : null;
  if (territory && status !== "blocked" && territory["parameterAligned"] !== true) {
    errors.push(`${path}/status must be blocked when territory.parameterAligned is not true`);
  }
  if (!Array.isArray(value["blockers"]) || !value["blockers"].every((b) => typeof b === "string")) {
    errors.push(`${path}/blockers must be an array of strings`);
  } else if (status === "blocked" && value["blockers"].length === 0) {
    errors.push(`${path}/blockers must be nonempty when status is blocked`);
  } else if (
    status === "clean_under_supplied_assertion_pending_independent_verification" &&
    !(value["blockers"] as string[]).some((b) => b.endsWith("independent_verification_pending"))
  ) {
    errors.push(`${path}/blockers must name the pending independent verification`);
  }
}

export function validateGnmHeadLicenceGate(
  value: unknown,
): { ok: true; gate: GnmHeadLicenceGateResult } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  validateLicenceGate(value, "", errors);
  return errors.length === 0
    ? { ok: true, gate: value as GnmHeadLicenceGateResult }
    : { ok: false, errors };
}

function validateRubric(value: unknown, path: string, errors: string[]): void {
  if (!Array.isArray(value)) {
    errors.push(`${path} must be an array`);
    return;
  }
  const ids = value.map((row) => (isRecord(row) ? String(row["criterionId"]) : ""));
  for (const required of GNM_HEAD_RUBRIC_CRITERION_IDS) {
    if (!ids.includes(required)) errors.push(`${path} must include criterion ${required}`);
  }
  if (new Set(ids).size !== ids.length) errors.push(`${path} must not contain duplicate criterion ids`);
  const ratings = ["pass", "warn", "fail", "not_evaluated"];
  value.forEach((row, index) => {
    const rowPath = `${path}/${index}`;
    if (!requireRecord(row, rowPath, errors)) return;
    requireString(row["label"], `${rowPath}/label`, errors);
    requireString(row["question"], `${rowPath}/question`, errors);
    const technologies = row["technologies"];
    if (!requireRecord(technologies, `${rowPath}/technologies`, errors)) return;
    for (const techId of [GNM_HEAD_TECHNOLOGY_ID, GNM_INCUMBENT_TECHNOLOGY_ID]) {
      const cell = technologies[techId];
      if (!requireRecord(cell, `${rowPath}/technologies/${techId}`, errors)) continue;
      if (!ratings.includes(String(cell["rating"]))) {
        errors.push(`${rowPath}/technologies/${techId}/rating must be pass, warn, fail, or not_evaluated`);
      }
      requireString(cell["note"], `${rowPath}/technologies/${techId}/note`, errors);
      if (cell["rating"] === "pass" && !(cell["note"] as string)?.includes("Evidence:")) {
        errors.push(
          `${rowPath}/technologies/${techId}/note must cite Evidence: paths for a pass rating (unsupported pass claims are rejected)`,
        );
      }
    }
  });
}

export function validateGnmHeadCandidate(
  value: unknown,
): { ok: true; candidate: GnmHeadCandidate } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!requireRecord(value, "", errors)) return { ok: false, errors };

  requireLiteral(value["schemaVersion"], GNM_HEAD_CANDIDATE_SCHEMA_VERSION, "/schemaVersion", errors);
  requireLiteral(value["claimScope"], GNM_HEAD_CANDIDATE_CLAIM_SCOPE, "/claimScope", errors);
  requireLiteral(value["technologyId"], GNM_HEAD_TECHNOLOGY_ID, "/technologyId", errors);
  requireLiteral(value["promotionAllowed"], false, "/promotionAllowed", errors);
  requireString(value["group"], "/group", errors);
  requireString(value["manifestId"], "/manifestId", errors);
  requireString(value["role"], "/role", errors);
  if (typeof value["group"] === "string" && typeof value["manifestId"] === "string") {
    requireLiteral(
      value["candidateId"],
      buildCandidateId(value["group"], deriveManifestId(value["manifestId"])),
      "/candidateId",
      errors,
    );
    if (value["manifestId"].endsWith(".glb") || value["manifestId"].includes("/")) {
      errors.push("/manifestId must be a bare id without .glb suffix or '/'");
    }
  }

  const scope = value["scope"];
  if (requireRecord(scope, "/scope", errors)) {
    requireLiteral(scope["headOnly"], true, "/scope/headOnly", errors);
    requireLiteral(scope["gnmBodyPreviewIncluded"], false, "/scope/gnmBodyPreviewIncluded", errors);
    const excluded = scope["excludedArtifacts"];
    if (
      !Array.isArray(excluded) ||
      !excluded.some(
        (row) =>
          isRecord(row) &&
          row["artifactId"] === GNM_BODY_PREVIEW_ARTIFACT_ID &&
          row["disposition"] === "excluded_out_of_scope",
      )
    ) {
      errors.push(`/scope/excludedArtifacts must exclude ${GNM_BODY_PREVIEW_ARTIFACT_ID} as excluded_out_of_scope`);
    }
  }

  const authority = value["phenotypeAuthority"];
  if (requireRecord(authority, "/phenotypeAuthority", errors)) {
    requireLiteral(authority["phenotypeSourceOfTruth"], "anny_phenotype", "/phenotypeAuthority/phenotypeSourceOfTruth", errors);
    requireLiteral(authority["gnmDefinesPhenotype"], false, "/phenotypeAuthority/gnmDefinesPhenotype", errors);
    requireLiteral(authority["gnmRole"], "head_candidate_complement_only", "/phenotypeAuthority/gnmRole", errors);
    requireString(authority["phenotypeSource"], "/phenotypeAuthority/phenotypeSource", errors);
  }

  const upstream = value["upstream"];
  if (requireRecord(upstream, "/upstream", errors)) {
    requireLiteral(upstream["repositoryUrl"], GNM_HEAD_REPOSITORY_URL, "/upstream/repositoryUrl", errors);
    requireLiteral(upstream["repositoryCommit"], GNM_HEAD_REPOSITORY_COMMIT, "/upstream/repositoryCommit", errors);
    requireLiteral(upstream["weightsUrl"], GNM_HEAD_WEIGHTS_URL, "/upstream/weightsUrl", errors);
    requireLiteral(upstream["weightsRepository"], GNM_HEAD_WEIGHTS_REPOSITORY, "/upstream/weightsRepository", errors);
    requireLiteral(upstream["arxivId"], GNM_HEAD_ARXIV_ID, "/upstream/arxivId", errors);
  }

  validateLicenceGate(value["licenceGate"], "/licenceGate", errors);
  validateRubric(value["rubric"], "/rubric", errors);

  const provenance = value["provenance"];
  if (requireRecord(provenance, "/provenance", errors)) {
    requireLiteral(provenance["schemaVersion"], GNM_HEAD_PROVENANCE_SCHEMA_VERSION, "/provenance/schemaVersion", errors);
    requireLiteral(provenance["derivationMode"], GNM_HEAD_DERIVATION_MODE, "/provenance/derivationMode", errors);
    requireLiteral(provenance["generatorMode"], GNM_HEAD_GENERATOR_MODE, "/provenance/generatorMode", errors);
    requireString(provenance["toolVersion"], "/provenance/toolVersion", errors);
    requireString(provenance["phenotypeSource"], "/provenance/phenotypeSource", errors);
    const hash = provenance["promptOrCaseParameterHash"];
    if (hash !== null && !(typeof hash === "string" && SHA256_RE.test(hash))) {
      errors.push("/provenance/promptOrCaseParameterHash must be null or 64 lowercase hex characters");
    }
    const outputSha = provenance["outputSha256"];
    if (outputSha !== null && !(typeof outputSha === "string" && SHA256_RE.test(outputSha))) {
      errors.push("/provenance/outputSha256 must be null or 64 lowercase hex characters");
    }
    if (provenance["assetPath"] === null && (outputSha !== null || provenance["outputBytes"] !== null)) {
      errors.push("/provenance/outputSha256/outputBytes require assetPath (no fabricated measurement)");
    }
    const outputBytes = provenance["outputBytes"];
    if (outputBytes !== null && !(typeof outputBytes === "number" && Number.isInteger(outputBytes) && outputBytes > 0)) {
      errors.push("/provenance/outputBytes must be null or a positive integer");
    }
    if (requireRecord(provenance["licenseChain"], "/provenance/licenseChain", errors)) {
      const chain = provenance["licenseChain"] as Record<string, unknown>;
      validateComponentAssertion(chain["codeLicence"], "/provenance/licenseChain/codeLicence", errors);
      validateComponentAssertion(chain["weightsLicence"], "/provenance/licenseChain/weightsLicence", errors);
      if (chain["status"] === "independently_verified_at_pinned_revision") {
        const c = isRecord(chain["codeLicence"]) ? chain["codeLicence"] : null;
        const w = isRecord(chain["weightsLicence"]) ? chain["weightsLicence"] : null;
        if (c?.["evidenceStatus"] !== "independently_verified" || w?.["evidenceStatus"] !== "independently_verified") {
          errors.push("/provenance/licenseChain/status independently_verified_* requires both components independently_verified");
        }
      }
    }
    if (requireRecord(provenance["derivativeLineage"], "/provenance/derivativeLineage", errors)) {
      const lineage = provenance["derivativeLineage"] as Record<string, unknown>;
      requireLiteral(lineage["phenotypeSourceOfTruth"], "anny_phenotype", "/provenance/derivativeLineage/phenotypeSourceOfTruth", errors);
      requireLiteral(lineage["gnmDefinesPhenotype"], false, "/provenance/derivativeLineage/gnmDefinesPhenotype", errors);
    }
    if (requireRecord(provenance["sourceOriginChain"], "/provenance/sourceOriginChain", errors)) {
      const origin = provenance["sourceOriginChain"] as Record<string, unknown>;
      requireLiteral(origin["repositoryCommit"], GNM_HEAD_REPOSITORY_COMMIT, "/provenance/sourceOriginChain/repositoryCommit", errors);
      requireLiteral(origin["gnmBodyPreviewIncluded"], false, "/provenance/sourceOriginChain/gnmBodyPreviewIncluded", errors);
    }
    requireStringArrayIncludes(provenance["notEvidenceFor"], "quest_readiness", "/provenance/notEvidenceFor", errors);
    requireStringArrayIncludes(provenance["notEvidenceFor"], "clinical_validity", "/provenance/notEvidenceFor", errors);
  }

  const falseGates = value["falseGates"];
  if (requireRecord(falseGates, "/falseGates", errors)) {
    for (const gate of [
      "bPlusRealism",
      "questReadiness",
      "productionReadiness",
      "learnerReadiness",
      "clinicalValidity",
      "scoringValidity",
      "gnmBodyPreviewIncluded",
      "gnmDefinesPhenotype",
    ]) {
      requireLiteral(falseGates[gate], false, `/falseGates/${gate}`, errors);
    }
  }

  requireStringArrayIncludes(value["notEvidenceFor"], "clinical_validity", "/notEvidenceFor", errors);
  requireStringArrayIncludes(value["notEvidenceFor"], "quest_readiness", "/notEvidenceFor", errors);
  requireStringArrayIncludes(value["notEvidenceFor"], "gnm_body_preview_quality", "/notEvidenceFor", errors);
  if (!Array.isArray(value["nextEvidenceRequired"]) || value["nextEvidenceRequired"].length === 0) {
    errors.push("/nextEvidenceRequired must be a nonempty array");
  }
  if (!Array.isArray(value["blockers"]) || !value["blockers"].every((b) => typeof b === "string")) {
    errors.push("/blockers must be an array of strings");
  }

  return errors.length === 0 ? { ok: true, candidate: value as GnmHeadCandidate } : { ok: false, errors };
}
