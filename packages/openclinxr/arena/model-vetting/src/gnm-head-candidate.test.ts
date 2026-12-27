import { describe, expect, it } from "vitest";
import {
  buildGnmHeadCandidate,
  buildGnmHeadPipelineCandidate,
  buildGnmHeadSideBySideRubric,
  evaluateGnmHeadLicenceGate,
  GNM_BODY_PREVIEW_ARTIFACT_ID,
  GNM_HEAD_ARXIV_ID,
  GNM_HEAD_CANDIDATE_CLAIM_SCOPE,
  GNM_HEAD_CANDIDATE_SCHEMA_VERSION,
  GNM_HEAD_DERIVATION_MODE,
  GNM_HEAD_GENERATOR_MODE,
  GNM_INCUMBENT_TECHNOLOGY_ID,
  GNM_HEAD_NOT_EVIDENCE_FOR,
  GNM_HEAD_PROVENANCE_SCHEMA_VERSION,
  GNM_HEAD_REPOSITORY_COMMIT,
  GNM_HEAD_REPOSITORY_URL,
  GNM_HEAD_RUBRIC_CRITERION_IDS,
  GNM_HEAD_TECHNOLOGY_ID,
  GNM_HEAD_TOOL_VERSION,
  GNM_HEAD_WEIGHTS_URL,
  validateGnmHeadCandidate,
  validateGnmHeadLicenceGate,
  type GnmComponentLicenceAssertion,
} from "./gnm-head-candidate.js";
import { PIPELINE_CANDIDATE_NOT_EVIDENCE_FOR } from "./pipeline-candidate.js";

const suppliedCode: GnmComponentLicenceAssertion = {
  componentId: "google_gnm_repository_code",
  componentLabel: "Google GNM repository code",
  uri: GNM_HEAD_REPOSITORY_URL,
  revision: GNM_HEAD_REPOSITORY_COMMIT,
  licenceId: "Apache-2.0",
  evidenceStatus: "supplied_assertion_not_independently_verified",
  verification: null,
};

const suppliedWeights: GnmComponentLicenceAssertion = {
  componentId: "google_gnm_v4_weights",
  componentLabel: "Google GNM V4 weights (google/gnm-v4)",
  uri: GNM_HEAD_WEIGHTS_URL,
  revision: null,
  licenceId: "Apache-2.0",
  evidenceStatus: "supplied_assertion_not_independently_verified",
  verification: null,
};

const verified = (base: GnmComponentLicenceAssertion): GnmComponentLicenceAssertion => ({
  ...base,
  evidenceStatus: "independently_verified",
  verification: {
    verifiedAt: "2026-12-27T00:00:00.000Z",
    verifier: "lane-4-reviewer",
    evidencePaths: ["docs/madr/0049-third-party-asset-licence-posture.md"],
  },
});

function defaultCandidate() {
  return buildGnmHeadCandidate({
    group: "gnm-head-v4-pilot",
    manifestId: "nurse_head",
    scenarioId: "peds_asthma_parent_anxiety_v1",
    actorId: "nurse_kevin_lee_v1",
    actorRole: "nurse",
    phenotypeSource: "case_definition",
    generatedAt: "2026-12-27T00:00:00.000Z",
  });
}

describe("supplied upstream pins", () => {
  it("pins repository, commit, weights, and arXiv exactly as supplied", () => {
    expect(GNM_HEAD_REPOSITORY_URL).toBe("https://github.com/google/GNM");
    expect(GNM_HEAD_REPOSITORY_COMMIT).toBe("69a73d4");
    expect(GNM_HEAD_WEIGHTS_URL).toBe("https://huggingface.co/google/gnm-v4");
    expect(GNM_HEAD_ARXIV_ID).toBe("arXiv:2607.23687");
    const candidate = defaultCandidate();
    expect(candidate.upstream).toEqual({
      repositoryUrl: "https://github.com/google/GNM",
      repositoryCommit: "69a73d4",
      weightsUrl: "https://huggingface.co/google/gnm-v4",
      weightsRepository: "google/gnm-v4",
      arxivId: "arXiv:2607.23687",
    });
  });
});

describe("buildGnmHeadCandidate defaults", () => {
  it("builds a claim-scoped candidate with Anny as phenotype source of truth", () => {
    const candidate = defaultCandidate();
    expect(candidate.schemaVersion).toBe(GNM_HEAD_CANDIDATE_SCHEMA_VERSION);
    expect(candidate.claimScope).toBe(GNM_HEAD_CANDIDATE_CLAIM_SCOPE);
    expect(candidate.claimScope).toContain("not_quest_production_or_clinical_readiness");
    expect(candidate.candidateId).toBe("gnm-head-v4-pilot/nurse_head");
    expect(candidate.role).toBe("nurse");
    expect(candidate.technologyId).toBe(GNM_HEAD_TECHNOLOGY_ID);
    expect(candidate.phenotypeAuthority).toMatchObject({
      phenotypeSourceOfTruth: "anny_phenotype",
      phenotypeSource: "case_definition",
      gnmRole: "head_candidate_complement_only",
      gnmDefinesPhenotype: false,
      incumbentTechnologyId: GNM_INCUMBENT_TECHNOLOGY_ID,
    });
    expect(candidate.promotionAllowed).toBe(false);
    expect(candidate.falseGates).toEqual({
      bPlusRealism: false,
      questReadiness: false,
      productionReadiness: false,
      learnerReadiness: false,
      clinicalValidity: false,
      scoringValidity: false,
      gnmBodyPreviewIncluded: false,
      gnmDefinesPhenotype: false,
    });
    expect(validateGnmHeadCandidate(candidate)).toEqual({ ok: true, candidate });
  });

  it("excludes the GNM Body preview everywhere", () => {
    const candidate = defaultCandidate();
    expect(candidate.scope.headOnly).toBe(true);
    expect(candidate.scope.gnmBodyPreviewIncluded).toBe(false);
    expect(candidate.scope.includedArtifactIds).toEqual(["google_gnm_head_v4"]);
    expect(candidate.scope.excludedArtifacts).toEqual([
      expect.objectContaining({
        artifactId: GNM_BODY_PREVIEW_ARTIFACT_ID,
        disposition: "excluded_out_of_scope",
      }),
    ]);
    expect(candidate.provenance.sourceOriginChain.excludedArtifacts).toContain(GNM_BODY_PREVIEW_ARTIFACT_ID);
    expect(candidate.provenance.sourceOriginChain.gnmBodyPreviewIncluded).toBe(false);
    expect(candidate.provenance.derivativeLineage.notRun).toContain("gnm_body_preview_generation");
    expect(candidate.nextEvidenceRequired).toContain("separate_scope_decision_before_any_gnm_body_preview_use");
  });

  it("strips a .glb suffix from manifestId and derives candidateId via pipeline conventions", () => {
    const candidate = buildGnmHeadCandidate({ group: "g", manifestId: "Adult_final.GLB" });
    expect(candidate.manifestId).toBe("Adult_final");
    expect(candidate.candidateId).toBe("g/Adult_final");
  });

  it("records explicit unknowns instead of fabricating measurements", () => {
    const candidate = defaultCandidate();
    expect(candidate.provenance.assetPath).toBeNull();
    expect(candidate.provenance.outputSha256).toBeNull();
    expect(candidate.provenance.outputBytes).toBeNull();
    expect(candidate.provenance.promptOrCaseParameterHash).toBeNull();
    expect(candidate.provenance.explicitUnknown).toEqual(
      expect.arrayContaining([
        "prompt_or_case_parameter_hash_not_supplied_no_gnm_bake_recorded",
        "weights_revision_not_named_in_supplied_facts",
        expect.stringContaining("quest_3_budget_posture_unknown"),
      ]),
    );
    expect(candidate.blockers).toEqual(
      expect.arrayContaining([
        "measured_output_artifact_not_supplied",
        "gnm_head_generation_not_run_in_this_contract_slice",
        "worn_headset_evidence_not_supplied",
      ]),
    );
  });

  it("carries pipeline notEvidenceFor gates plus quest/clinical/body gates", () => {
    const candidate = defaultCandidate();
    for (const gate of PIPELINE_CANDIDATE_NOT_EVIDENCE_FOR) {
      expect(candidate.notEvidenceFor).toContain(gate);
      expect(GNM_HEAD_NOT_EVIDENCE_FOR).toContain(gate);
    }
    expect(candidate.notEvidenceFor).toEqual(
      expect.arrayContaining([
        "quest_readiness",
        "production_asset_readiness",
        "b_plus_visual_realism_gate",
        "gnm_body_preview_quality",
        "independent_licence_verification",
        "anatomical_correctness",
      ]),
    );
  });

  it("throws on malformed hashes and measurements without an artifact", () => {
    expect(() =>
      buildGnmHeadCandidate({ group: "g", manifestId: "m", promptOrCaseParameterHash: "XYZ" }),
    ).toThrow(/promptOrCaseParameterHash/);
    expect(() =>
      buildGnmHeadCandidate({ group: "g", manifestId: "m", outputSha256: "a".repeat(64) }),
    ).toThrow(/require an assetPath/);
    expect(() => buildGnmHeadCandidate({ group: "g", manifestId: "m", outputBytes: 0 })).toThrow(/outputBytes/);
    expect(() => buildGnmHeadCandidate({ group: "", manifestId: "m" })).toThrow(/group/);
    expect(() => buildGnmHeadCandidate({ group: "g", manifestId: "a/b" })).toThrow(/manifestId/);
  });

  it("accepts a measured artifact only when assetPath, sha, and bytes cohere", () => {
    const candidate = buildGnmHeadCandidate({
      group: "gnm-head-v4-pilot",
      manifestId: "nurse_head",
      phenotypeSource: "case_actor_preset",
      assetPath: "apps/ui-xr/public/generated-humanoids/nurse_head.glb",
      outputSha256: "b".repeat(64),
      outputBytes: 1_200_000,
      promptOrCaseParameterHash: "c".repeat(64),
    });
    expect(validateGnmHeadCandidate(candidate).ok).toBe(true);
    expect(candidate.blockers).not.toContain("measured_output_artifact_not_supplied");
    expect(candidate.provenance.derivativeLineage.sourceParametersHash).toBe("c".repeat(64));
  });
});

describe("provenance compatibility with humanoid_provenance.py conventions", () => {
  it("mirrors the shared provenance keys with a distinct derivation mode", () => {
    const candidate = defaultCandidate();
    const provenance = candidate.provenance;
    expect(provenance.schemaVersion).toBe(GNM_HEAD_PROVENANCE_SCHEMA_VERSION);
    expect(provenance.schemaVersion).toBe("openclinxr.generated-humanoid-provenance.v1");
    expect(provenance.derivationMode).toBe(GNM_HEAD_DERIVATION_MODE);
    expect(provenance.derivationMode).not.toBe("orchestrate");
    expect(provenance.derivationMode).not.toBe("blender_only_rebake");
    expect(provenance.generatorMode).toBe(GNM_HEAD_GENERATOR_MODE);
    expect(provenance.toolVersion).toBe(GNM_HEAD_TOOL_VERSION);
    expect(provenance.phenotypeSource).toBe("case_definition");
    for (const key of [
      "sourceOriginChain",
      "licenseChain",
      "derivativeLineage",
      "promptOrCaseParameterHash",
      "notEvidenceFor",
      "sourceNotes",
    ] as const) {
      expect(provenance).toHaveProperty(key);
    }
  });

  it("does not manufacture an orchestrate licence enumeration", () => {
    const chain = defaultCandidate().provenance.licenseChain;
    expect(chain.status).toBe("supplied_assertion_pending_independent_verification");
    expect(chain.status).not.toBe("enumerated_from_source_record_at_orchestrate");
    expect(chain).not.toHaveProperty("annyCode");
    expect(chain.codeLicence).toMatchObject({
      componentId: "google_gnm_repository_code",
      licenceId: "Apache-2.0",
      evidenceStatus: "supplied_assertion_not_independently_verified",
      verification: null,
      revision: "69a73d4",
    });
    expect(chain.weightsLicence).toMatchObject({
      componentId: "google_gnm_v4_weights",
      licenceId: "Apache-2.0",
      evidenceStatus: "supplied_assertion_not_independently_verified",
      verification: null,
      revision: null,
    });
    expect(chain.notRun).toEqual(
      expect.arrayContaining([
        "gnm_repository_code_licence_independent_verification_pending",
        "gnm_v4_weights_licence_independent_verification_pending",
      ]),
    );
  });

  it("derives a python-style reuseKey with a gnm suffix, not an anny one", () => {
    const lineage = defaultCandidate().provenance.derivativeLineage;
    expect(lineage.reuseKey).toBe(
      "peds_asthma_parent_anxiety_v1:nurse_kevin_lee_v1:nurse:gnm_head_candidate",
    );
    expect(lineage.phenotypeSourceOfTruth).toBe("anny_phenotype");
    expect(lineage.gnmDefinesPhenotype).toBe(false);
  });
});

describe("licence gate", () => {
  it("is clean under the supplied assertion for the MADR 0046 parameters, but never promotes", () => {
    const gate = evaluateGnmHeadLicenceGate({
      code: suppliedCode,
      weights: suppliedWeights,
      declaredAnnualRevenueBand: "below_usd_1m",
      declaredOperatingTerritory: "US_only",
    });
    expect(gate.status).toBe("clean_under_supplied_assertion_pending_independent_verification");
    expect(gate.promotionAllowed).toBe(false);
    expect(gate.evidenceStatus).toBe("supplied_assertion_not_independently_verified");
    expect(gate.commercialUse).toMatchObject({ status: "permitted_under_apache_2_assertion", licenceId: "Apache-2.0" });
    expect(gate.revenueBand).toMatchObject({
      parameterAligned: true,
      licenceRevenueRestriction: "none_under_apache_2_assertion",
      status: "clean_no_revenue_restriction_under_apache_2_and_madr_0046_aligned",
    });
    expect(gate.territory).toMatchObject({
      parameterAligned: true,
      licenceTerritoryRestriction: "none_under_apache_2_assertion",
      status: "clean_no_territory_restriction_under_apache_2_and_madr_0046_aligned",
    });
    expect(gate.governingMadrs).toEqual(["MADR 0016", "MADR 0046", "MADR 0049"]);
    expect(gate.blockers).toEqual([
      "gnm_repository_code_licence_independent_verification_pending",
      "gnm_v4_weights_licence_independent_verification_pending",
    ]);
    expect(validateGnmHeadLicenceGate(gate).ok).toBe(true);
  });

  it("becomes clean_independently_verified only when both components are verified", () => {
    const gate = evaluateGnmHeadLicenceGate({
      code: verified(suppliedCode),
      weights: verified(suppliedWeights),
      declaredAnnualRevenueBand: "below_usd_1m",
      declaredOperatingTerritory: "US_only",
    });
    expect(gate.status).toBe("clean_independently_verified");
    expect(gate.evidenceStatus).toBe("independently_verified");
    expect(gate.blockers).toEqual([]);
    expect(gate.promotionAllowed).toBe(false);

    const candidate = buildGnmHeadCandidate({
      group: "g",
      manifestId: "m",
      licenceVerifications: {
        code: { verifiedAt: "2026-12-27T00:00:00.000Z", verifier: "rev", evidencePaths: ["evidence/code-licence.txt"] },
        weights: { verifiedAt: "2026-12-27T00:00:00.000Z", verifier: "rev", evidencePaths: ["evidence/weights-licence.txt"] },
      },
    });
    expect(candidate.licenceGate.status).toBe("clean_independently_verified");
    expect(candidate.provenance.licenseChain.status).toBe("independently_verified_at_pinned_revision");
    expect(candidate.provenance.licenseChain.notRun).toEqual([]);
    expect(candidate.blockers.some((b) => b.includes("independent_verification_pending"))).toBe(false);
    expect(validateGnmHeadCandidate(candidate).ok).toBe(true);
  });

  it("stays pending when only one component is verified (weakest component governs)", () => {
    const gate = evaluateGnmHeadLicenceGate({
      code: verified(suppliedCode),
      weights: suppliedWeights,
      declaredAnnualRevenueBand: "below_usd_1m",
      declaredOperatingTerritory: "US_only",
    });
    expect(gate.status).toBe("clean_under_supplied_assertion_pending_independent_verification");
    expect(gate.blockers).toEqual(["gnm_v4_weights_licence_independent_verification_pending"]);
  });

  it("blocks on a non-Apache assertion for either component", () => {
    for (const input of [
      { code: { ...suppliedCode, licenceId: "CC-BY-NC-4.0" }, weights: suppliedWeights },
      { code: suppliedCode, weights: { ...suppliedWeights, licenceId: "MIT" } },
    ]) {
      const gate = evaluateGnmHeadLicenceGate({
        ...input,
        declaredAnnualRevenueBand: "below_usd_1m",
        declaredOperatingTerritory: "US_only",
      });
      expect(gate.status).toBe("blocked");
      expect(gate.commercialUse.status).toBe("blocked_unconfirmed_commercial_rights");
      expect(gate.blockers.length).toBeGreaterThan(0);
    }
    const candidate = buildGnmHeadCandidate({ group: "g", manifestId: "m", weightsLicenceId: "CC-BY-NC-4.0" });
    expect(candidate.licenceGate.status).toBe("blocked");
    expect(candidate.provenance.licenseChain.status).toBe("blocked_gate");
    expect(candidate.blockers).toContain("gnm_v4_weights_licence_not_apache_2_under_assertion");
    expect(validateGnmHeadCandidate(candidate).ok).toBe(true);
  });

  it("blocks when the declared revenue band or territory mismatches MADR 0046", () => {
    const revenueGate = evaluateGnmHeadLicenceGate({
      code: suppliedCode,
      weights: suppliedWeights,
      declaredAnnualRevenueBand: "above_usd_1m",
      declaredOperatingTerritory: "US_only",
    });
    expect(revenueGate.status).toBe("blocked");
    expect(revenueGate.revenueBand.parameterAligned).toBe(false);
    expect(revenueGate.revenueBand.status).toBe("blocked_declared_parameter_mismatch");
    expect(revenueGate.blockers).toContain(
      "declared_revenue_band_mismatches_madr_0046_standing_parameter_below_usd_1m",
    );

    const territoryGate = evaluateGnmHeadLicenceGate({
      code: suppliedCode,
      weights: suppliedWeights,
      declaredAnnualRevenueBand: "below_usd_1m",
      declaredOperatingTerritory: "EU",
    });
    expect(territoryGate.status).toBe("blocked");
    expect(territoryGate.territory.parameterAligned).toBe(false);
    expect(territoryGate.blockers).toContain(
      "declared_territory_mismatches_madr_0046_standing_parameter_us_only",
    );
  });

  it("rejects incomplete verification evidence at build time", () => {
    expect(() =>
      buildGnmHeadCandidate({
        group: "g",
        manifestId: "m",
        licenceVerifications: { code: { verifiedAt: "", verifier: "rev", evidencePaths: ["x"] } },
      }),
    ).toThrow(/incomplete licence verification/);
    expect(() =>
      buildGnmHeadCandidate({
        group: "g",
        manifestId: "m",
        licenceVerifications: { weights: { verifiedAt: "2026-12-27T00:00:00.000Z", verifier: "rev", evidencePaths: [] } },
      }),
    ).toThrow(/incomplete licence verification/);
  });
});

describe("side-by-side rubric", () => {
  it("covers facial anatomy, eyes, teeth, tongue, expression, demographics, rigging/seam, and Quest posture", () => {
    const rubric = buildGnmHeadSideBySideRubric();
    expect(rubric.map((r) => r.criterionId)).toEqual([...GNM_HEAD_RUBRIC_CRITERION_IDS]);
    expect(GNM_HEAD_RUBRIC_CRITERION_IDS).toEqual(
      expect.arrayContaining([
        "facial_anatomy",
        "eyes",
        "teeth",
        "tongue",
        "expression_granularity",
        "demographic_interpretability",
        "rigging_and_seam_work",
        "quest3_budget_posture",
      ]),
    );
    for (const row of rubric) {
      expect(row.technologies[GNM_HEAD_TECHNOLOGY_ID]).toBeDefined();
      expect(row.technologies[GNM_INCUMBENT_TECHNOLOGY_ID]).toBeDefined();
      expect(row.technologies[GNM_HEAD_TECHNOLOGY_ID]?.note.length).toBeGreaterThan(0);
    }
  });

  it("defaults every anatomical/performance row to not_evaluated with the unknown stated", () => {
    const rubric = buildGnmHeadSideBySideRubric();
    for (const row of rubric.filter((r) => r.criterionId !== "licence_provenance")) {
      expect(row.technologies[GNM_HEAD_TECHNOLOGY_ID]?.rating).toBe("not_evaluated");
      expect(row.technologies[GNM_INCUMBENT_TECHNOLOGY_ID]?.rating).toBe("not_evaluated");
      expect(row.technologies[GNM_HEAD_TECHNOLOGY_ID]?.note).toMatch(/Unknown/);
    }
    const quest = rubric.find((r) => r.criterionId === "quest3_budget_posture");
    expect(quest?.technologies[GNM_HEAD_TECHNOLOGY_ID]?.note).toContain("no worn-headset evidence");
    const demo = rubric.find((r) => r.criterionId === "demographic_interpretability");
    expect(demo?.technologies[GNM_HEAD_TECHNOLOGY_ID]?.note).toContain("Anny remains the source of truth");
    const licence = rubric.find((r) => r.criterionId === "licence_provenance");
    expect(licence?.weight).toBe("required");
    expect(licence?.technologies[GNM_HEAD_TECHNOLOGY_ID]?.rating).toBe("warn");
    expect(licence?.technologies[GNM_HEAD_TECHNOLOGY_ID]?.note).toContain("Not independently verified");
  });

  it("requires evidence paths for a pass override and appends them to the note", () => {
    expect(() =>
      buildGnmHeadSideBySideRubric({
        eyes: { gnmHead: { rating: "pass", note: "looked fine" } },
      }),
    ).toThrow(/requires evidencePaths/);
    const rubric = buildGnmHeadSideBySideRubric({
      eyes: {
        gnmHead: {
          rating: "pass",
          note: "eye geometry inspected in lab capture",
          evidencePaths: ["evidence/gnm/eyes-front.png"],
        },
      },
    });
    const eyes = rubric.find((r) => r.criterionId === "eyes");
    expect(eyes?.technologies[GNM_HEAD_TECHNOLOGY_ID]?.rating).toBe("pass");
    expect(eyes?.technologies[GNM_HEAD_TECHNOLOGY_ID]?.note).toContain("Evidence: evidence/gnm/eyes-front.png");
    const candidate = buildGnmHeadCandidate({
      group: "g",
      manifestId: "m",
      rubricOverrides: {
        eyes: {
          gnmHead: {
            rating: "pass",
            note: "eye geometry inspected in lab capture",
            evidencePaths: ["evidence/gnm/eyes-front.png"],
          },
        },
      },
    });
    expect(validateGnmHeadCandidate(candidate).ok).toBe(true);
  });

  it("rejects unknown rubric criterion overrides", () => {
    expect(() =>
      buildGnmHeadSideBySideRubric({ bogus_criterion: { gnmHead: { rating: "warn", note: "x" } } } as never),
    ).toThrow(/unknown GNM rubric criterion/);
  });
});

describe("pipeline candidate adapter", () => {
  it("adapts onto PipelineCandidate only with caller-measured metadata", () => {
    const adapted = buildGnmHeadPipelineCandidate(defaultCandidate(), {
      glbPath: "apps/ui-xr/public/generated-humanoids/nurse_head.glb",
      sizeBytes: 1_200_000,
      modifiedAt: "2026-12-27T00:00:00.000Z",
    });
    expect(adapted).toMatchObject({
      candidateId: "gnm-head-v4-pilot/nurse_head",
      group: "gnm-head-v4-pilot",
      manifestId: "nurse_head",
      role: "nurse",
      visionScore: null,
      riggingSummary: null,
      promotion: null,
    });
    expect(adapted.notEvidenceFor).toEqual([...PIPELINE_CANDIDATE_NOT_EVIDENCE_FOR]);
    expect(() =>
      buildGnmHeadPipelineCandidate(defaultCandidate(), { glbPath: "", sizeBytes: 1, modifiedAt: "x" }),
    ).toThrow(/glbPath/);
    expect(() =>
      buildGnmHeadPipelineCandidate(defaultCandidate(), { glbPath: "x.glb", sizeBytes: 0, modifiedAt: "x" }),
    ).toThrow(/sizeBytes/);
  });
});

describe("validateGnmHeadCandidate", () => {
  it("survives a JSON round-trip", () => {
    const candidate = defaultCandidate();
    const parsed = JSON.parse(JSON.stringify(candidate)) as unknown;
    expect(validateGnmHeadCandidate(parsed).ok).toBe(true);
  });

  it("rejects a tampered body-preview inclusion", () => {
    const tampered = structuredClone(defaultCandidate());
    tampered.scope.gnmBodyPreviewIncluded = true as never;
    const result = validateGnmHeadCandidate(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain("/scope/gnmBodyPreviewIncluded must be false");
  });

  it("rejects upstream pin drift", () => {
    const tampered = structuredClone(defaultCandidate());
    tampered.upstream.repositoryCommit = "deadbeef" as never;
    const result = validateGnmHeadCandidate(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain("/upstream/repositoryCommit must be 69a73d4");

    const arxivTampered = structuredClone(defaultCandidate());
    arxivTampered.upstream.arxivId = "arXiv:0000.00000" as never;
    expect(validateGnmHeadCandidate(arxivTampered).ok).toBe(false);
  });

  it("rejects promotion, quest readiness, and weakened gates", () => {
    const tampered = structuredClone(defaultCandidate());
    tampered.promotionAllowed = true as never;
    tampered.falseGates.questReadiness = true as never;
    tampered.falseGates.gnmDefinesPhenotype = true as never;
    tampered.notEvidenceFor = tampered.notEvidenceFor.filter((g) => g !== "clinical_validity");
    const result = validateGnmHeadCandidate(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const joined = result.errors.join("\n");
      expect(joined).toContain("/promotionAllowed must be false");
      expect(joined).toContain("/falseGates/questReadiness must be false");
      expect(joined).toContain("/falseGates/gnmDefinesPhenotype must be false");
      expect(joined).toContain("/notEvidenceFor must include clinical_validity");
    }
  });

  it("rejects a verified licence status without verification evidence", () => {
    const tampered = structuredClone(defaultCandidate());
    tampered.licenceGate.status = "clean_independently_verified";
    tampered.licenceGate.evidenceStatus = "independently_verified";
    const result = validateGnmHeadCandidate(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain("requires both components independently_verified");
  });

  it("rejects supplied components dressed as verified in the licence chain", () => {
    const tampered = structuredClone(defaultCandidate());
    tampered.provenance.licenseChain.status = "independently_verified_at_pinned_revision";
    const result = validateGnmHeadCandidate(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toContain("independently_verified_* requires both components independently_verified");
    }
  });

  it("rejects malformed hashes and missing rubric criteria", () => {
    const tampered = structuredClone(defaultCandidate());
    tampered.provenance.promptOrCaseParameterHash = "not-a-hash";
    tampered.rubric = tampered.rubric.filter((r) => r.criterionId !== "tongue");
    const result = validateGnmHeadCandidate(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const joined = result.errors.join("\n");
      expect(joined).toContain("promptOrCaseParameterHash must be null or 64 lowercase hex");
      expect(joined).toContain("must include criterion tongue");
    }
  });

  it("rejects an unsupported pass rating in the rubric", () => {
    const tampered = structuredClone(defaultCandidate());
    const teeth = tampered.rubric.find((r) => r.criterionId === "teeth");
    teeth!.technologies[GNM_HEAD_TECHNOLOGY_ID] = { rating: "pass", note: "teeth look great" };
    const result = validateGnmHeadCandidate(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain("unsupported pass claims are rejected");
  });

  it("rejects non-objects", () => {
    expect(validateGnmHeadCandidate(null).ok).toBe(false);
    expect(validateGnmHeadCandidate("gnm").ok).toBe(false);
    expect(validateGnmHeadLicenceGate(null).ok).toBe(false);
  });
});
