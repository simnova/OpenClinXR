import { authoredContentIdentity } from "@openclinxr/domain";
import {
  type AdminGraphqlScenario,
  AdminGraphqlScenarioStatus,
} from "@openclinxr/graphql";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import {
  caseNeedsPediatricianClinicalSignoff,
  childSafetyProblems,
  pediatricianClinicalSignoffProblem,
  type ReviewerSpecialty,
  type Scenario,
} from "@openclinxr/shared-schemas";
import {
  BUILT_BUNDLE_IDENTITY_EVIDENCE_PREFIX,
  snapshotCompleteBundleForScenario,
} from "./built-bundle-resolution.js";

/**
 * The only decision-record fields and store methods these rules read or
 * write. A caller's own record/store type (for example rest's persistence
 * sink) satisfies these shapes structurally, with no cast: extra fields
 * and methods on the caller's types are simply not named here.
 */
export type CaseApprovalReviewerRole = "clinical" | "psychometric" | "legal" | "simulationQa";

export type CaseApprovalReviewDecisionRecord = {
  scenarioId: string;
  version: number;
  reviewerRole: CaseApprovalReviewerRole;
  reviewerId: string;
  reviewerSpecialty?: ReviewerSpecialty;
  decision: "approved" | "changes_requested";
  evidenceRefs: string[];
  reviewedAt: string;
  authoredContentIdentity?: string;
};

export type CaseApprovalPersistenceSink = {
  listAuthoredScenarios?: () => Promise<Scenario[]> | Scenario[];
  getAuthoredScenario?: (scenarioId: string) => Promise<Scenario | undefined> | Scenario | undefined;
  listScenarioReviewDecisions?: () => Promise<CaseApprovalReviewDecisionRecord[]> | CaseApprovalReviewDecisionRecord[];
  saveAuthoredScenario?: (scenario: Scenario) => Promise<void> | void;
};

/**
 * Canonical authored-content identity is the one shared function in
 * `@openclinxr/domain` (`authoredContentIdentity`): the complete persisted
 * scenario — hidden facts, rubric, schedule and all other persisted fields —
 * minus only the root `review`/`status` workflow keys and listing dressing.
 * Issuance (GraphQL), submit binding and promotion all hash the same way;
 * do not reintroduce a field subset or per-shape variants here.
 */
export const AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX = "authoredContentIdentity:";
export const AUTHORED_CONTENT_IDENTITY_OMITTED_ROOT_KEYS = ["review", "status"] as const;
export const AUTHORED_CONTENT_IDENTITY_OMITTED_NESTED_KEYS = ["__typename"] as const;
export const STALE_AUTHORED_SCENARIO_REVIEW_IDENTITY_ERROR =
  "Scenario review decision authored content identity is stale for the persisted scenario.";
export const MISSING_AUTHORED_SCENARIO_REVIEW_IDENTITY_ERROR =
  "Scenario review decision requires authoredContentIdentity evidence for the persisted scenario.";

/** Canonical hash of the complete scenario minus documented non-authored/transient keys. */
export function authoredScenarioContentIdentity(scenario: unknown): string {
  return authoredContentIdentity(scenario);
}

export function authoredContentIdentityFromEvidenceRefs(evidenceRefs: readonly string[]): string | undefined {
  const found = evidenceRefs.find((ref) => ref.startsWith(AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX));
  return found === undefined ? undefined : found.slice(AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX.length);
}

export function authoredContentIdentityFromDecision(
  record: CaseApprovalReviewDecisionRecord,
): string | undefined {
  const fromRefs = authoredContentIdentityFromEvidenceRefs(record.evidenceRefs);
  if (fromRefs !== undefined) {
    return fromRefs;
  }
  const extra = record.authoredContentIdentity;
  return typeof extra === "string" && extra.length > 0 ? extra : undefined;
}

export async function bindScenarioReviewDecisionToAuthoredIdentity<TRecord extends CaseApprovalReviewDecisionRecord>(
  record: TRecord,
  listedScenario: AdminGraphqlScenario,
  persistence: CaseApprovalPersistenceSink,
): Promise<TRecord> {
  const persisted = await findAuthoredScenarioDocument(
    persistence,
    listedScenario.scenarioId,
    listedScenario.version,
  );
  // Bind to the complete persisted scenario (authored document, else the
  // built-in bank fixture, else the listed copy) — never the stripped
  // listing projection, which dropped hidden facts, rubric and schedule.
  const completeScenario = persisted
    ?? findBankFixtureScenario(listedScenario.scenarioId, listedScenario.version)
    ?? listedScenario;
  const currentIdentity = authoredContentIdentity(completeScenario);
  const submitted = authoredContentIdentityFromEvidenceRefs(record.evidenceRefs);
  if (submitted === undefined || submitted.length === 0) {
    throw new Error(MISSING_AUTHORED_SCENARIO_REVIEW_IDENTITY_ERROR);
  }
  if (submitted !== currentIdentity) {
    throw new Error(STALE_AUTHORED_SCENARIO_REVIEW_IDENTITY_ERROR);
  }
  return Object.assign(record, { authoredContentIdentity: submitted });
}

/**
 * P1 — approval binds the build, resolved by the server at approval time.
 * Any client-sent `builtBundleIdentity:` ref is stripped first (the client
 * never gets to name the build it approves). For an approved decision the
 * working bundle for this exact case version is verified end to end and
 * snapshotted under its recorded-hash identity; that server-resolved
 * identity is recorded on the decision. No complete build => no ref; for a
 * case carrying a build recipe (and not a shipped bank fixture) the
 * approval itself is refused (P2). A no-recipe case keeps the old
 * behaviour: the case-text approval stands and play refuses until a
 * reviewed build exists.
 */
export async function bindBuiltBundleIdentityToReviewDecision<TRecord extends CaseApprovalReviewDecisionRecord>(
  record: TRecord,
  persistence: CaseApprovalPersistenceSink,
): Promise<TRecord> {
  record.evidenceRefs = record.evidenceRefs.filter(
    (ref) => !ref.startsWith(BUILT_BUNDLE_IDENTITY_EVIDENCE_PREFIX),
  );
  if (record.decision !== "approved") return record;
  const completeScenario =
    (await findAuthoredScenarioDocument(persistence, record.scenarioId, record.version)) ??
    findBankFixtureScenario(record.scenarioId, record.version);
  if (completeScenario === undefined) return record;
  if (authoredContentIdentity(completeScenario) !== authoredContentIdentityFromDecision(record)) {
    return record;
  }
  const identity = await snapshotCompleteBundleForScenario({ scenario: completeScenario });
  if (identity !== undefined) {
    record.evidenceRefs = [...record.evidenceRefs, `${BUILT_BUNDLE_IDENTITY_EVIDENCE_PREFIX}${identity}`];
    return record;
  }
  // P2: a case with a build recipe is refused at approval time when no
  // complete build exists, so an approval never records "no build" for a
  // case that was meant to be built. Shipped bank cases have no build
  // recipe and keep approving exactly as before.
  const isBankFixture = scenarioBank.some(
    (candidate) => candidate.scenarioId === completeScenario.scenarioId && candidate.version === completeScenario.version,
  );
  if (!isBankFixture && completeScenario.factoryRecipe !== undefined) {
    throw new Error(
      "Scenario approval refused: this case has a build recipe but no complete build is built for it. Build the patient and room, then review again.",
    );
  }
  return record;
}

function scenarioStatusForReview(review: AdminGraphqlScenario["review"]): AdminGraphqlScenario["status"] {
  if (Object.values(review).every((state) => state === "approved")) {
    return AdminGraphqlScenarioStatus.Approved;
  }
  if (Object.values(review).some((state) => state === "changes_requested")) {
    return AdminGraphqlScenarioStatus.Draft;
  }
  return AdminGraphqlScenarioStatus.ReadyForReview;
}

function gateLabelForCurrentIdentityDecision(
  latest: CaseApprovalReviewDecisionRecord | undefined,
  fallback: string,
): string {
  if (latest !== undefined) {
    return latest.decision;
  }
  return fallback === "approved" ? "draft" : fallback;
}

export function applyIdentityBoundReviewGates(
  scenario: AdminGraphqlScenario,
  records: readonly CaseApprovalReviewDecisionRecord[],
  currentIdentity: string,
): AdminGraphqlScenario {
  const matching = records
    .filter((record) => record.scenarioId === scenario.scenarioId && record.version === scenario.version)
    .filter((record) => authoredContentIdentityFromDecision(record) === currentIdentity)
    .slice()
    .sort((left, right) => Date.parse(left.reviewedAt) - Date.parse(right.reviewedAt));

  const latestByRole = new Map<CaseApprovalReviewDecisionRecord["reviewerRole"], CaseApprovalReviewDecisionRecord>();
  for (const record of matching) {
    latestByRole.set(record.reviewerRole, record);
  }

  // RV1: a clinical approval for a child case (or a case with a stated age
  // that cannot be read) counts only when it states pediatrician. An older
  // approval without the statement therefore no longer counts: the gate
  // reads draft (pending) until the clinical step is signed again.
  const latestClinical = latestByRole.get("clinical");
  const clinicalDoesNotCount = latestClinical?.decision === "approved"
    && pediatricianClinicalSignoffProblem(scenario, latestClinical.reviewerSpecialty) !== undefined;
  const review = {
    clinical: clinicalDoesNotCount
      ? "draft"
      : gateLabelForCurrentIdentityDecision(latestClinical, scenario.review.clinical),
    psychometric: gateLabelForCurrentIdentityDecision(latestByRole.get("psychometric"), scenario.review.psychometric),
    legal: gateLabelForCurrentIdentityDecision(latestByRole.get("legal"), scenario.review.legal),
    simulationQa: gateLabelForCurrentIdentityDecision(latestByRole.get("simulationQa"), scenario.review.simulationQa),
  };

  return {
    ...scenario,
    review,
    status: scenarioStatusForReview(review),
  };
}

/**
 * #39 — review promotion must reach the store exam assembly reads.
 *
 * `applyScenarioReviewDecision` already derives status from gates. The submit path used to
 * keep that result only in the in-memory GraphQL override map. Exam assembly reads
 * `listAuthoredScenarios()`, so promotion was discarded unless the client self-set status.
 *
 * Promote on review gates only (not publication readiness — that gates on status already
 * approved and would never fire). Client POST cannot self-approve (see authoring-routes).
 *
 * #42 — stage_0 → stage_1 is a claim-bearing advance (claim-language "Expert reviewed for
 * prototype use."). It remains derived from four gate approvals, but must carry a retrievable
 * basis naming the decisions. Never auto-advance stage_2 / stage_3 / validated_summative.
 */

type DomainScenarioStatus = Scenario["status"];
type DomainReviewGate = Scenario["review"]["clinical"];

/**
 * Retrievable basis for a derived stage_0 → stage_1 claim.
 * Stored on governance (not a separate audit store) so a later reader of the scenario document
 * can see which approved gate decisions justified the stage without reconstructing history.
 * Shape choice recorded in commit: decision set by reviewerRole + reviewerId + reviewedAt
 * (records have no stable id). validateScenario does not yet require this when it sees stage_1
 * (out of scope — historical fixtures would fail).
 */
export type ValidationStageBasis = {
  kind: "derived_from_review_gate_approvals";
  fromStage: "stage_0_synthetic_draft";
  toStage: "stage_1_expert_reviewed";
  derivedAt: string;
  claimScope: "stage_1_expert_reviewed_from_four_gate_approvals";
  notEvidenceFor: readonly [
    "stage_2_pilot_ready",
    "stage_3_validated",
    "validated_summative",
    "clinical_validity",
    "exam_equivalence",
  ];
  justifyingDecisions: ReadonlyArray<{
    reviewerRole: CaseApprovalReviewDecisionRecord["reviewerRole"];
    reviewerId: string;
    reviewerSpecialty?: CaseApprovalReviewDecisionRecord["reviewerSpecialty"];
    decision: "approved";
    reviewedAt: string;
    evidenceRefs: readonly string[];
  }>;
};

type ScenarioGovernanceWithBasis = Scenario["governance"] & {
  validationStageBasis?: ValidationStageBasis;
};

const STAGE1_GATE_ROLES = ["clinical", "psychometric", "legal", "simulationQa"] as const;

function toDomainScenarioStatus(status: AdminGraphqlScenario["status"]): DomainScenarioStatus {
  switch (status) {
    case AdminGraphqlScenarioStatus.Approved:
      return "approved";
    case AdminGraphqlScenarioStatus.Archived:
      return "retired";
    default:
      return "draft";
  }
}

function toDomainReviewGate(state: string): DomainReviewGate {
  if (state === "approved") return "approved";
  if (state === "in_review") return "in_review";
  if (state === "changes_requested" || state === "rejected") return "rejected";
  return "draft";
}

async function findAuthoredScenarioDocument(
  persistence: Pick<CaseApprovalPersistenceSink, "listAuthoredScenarios" | "getAuthoredScenario">,
  scenarioId: string,
  version: number,
): Promise<Scenario | undefined> {
  const listed = await Promise.resolve(persistence.listAuthoredScenarios?.() ?? []);
  const exact = listed.find((candidate) => candidate.scenarioId === scenarioId && candidate.version === version);
  if (exact) return exact;
  // Fallback: latest by id when list is sparse (some sinks only implement getAuthoredScenario).
  const latest = await Promise.resolve(persistence.getAuthoredScenario?.(scenarioId));
  if (latest && latest.version === version) return latest;
  return undefined;
}

/**
 * Build stage_1 basis from persisted approved gate decisions for this scenario version.
 * Returns undefined when any of the four gates lacks an approved decision — never stamp
 * stage_1 with an empty or partial basis.
 */
async function buildStage1ValidationStageBasis(
  persistence: Pick<CaseApprovalPersistenceSink, "listScenarioReviewDecisions">,
  scenarioId: string,
  version: number,
  currentIdentity: string,
  scenarioForSpecialty: unknown,
): Promise<ValidationStageBasis | undefined> {
  const records = (await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? []))
    .filter(
      (record) =>
        record.scenarioId === scenarioId
        && record.version === version
        && record.decision === "approved",
    )
    .filter((record) => authoredContentIdentityFromDecision(record) === currentIdentity)
    .slice()
    .sort((left, right) => Date.parse(left.reviewedAt) - Date.parse(right.reviewedAt));

  // Latest approved decision per gate role (re-review after changes_requested is allowed).
  const latestByRole = new Map<CaseApprovalReviewDecisionRecord["reviewerRole"], CaseApprovalReviewDecisionRecord>();
  for (const record of records) {
    latestByRole.set(record.reviewerRole, record);
  }

  const justifyingDecisions = STAGE1_GATE_ROLES.map((role) => latestByRole.get(role)).filter(
    (record): record is CaseApprovalReviewDecisionRecord => record !== undefined,
  );
  if (justifyingDecisions.length !== STAGE1_GATE_ROLES.length) {
    return undefined;
  }
  // RV1: stage_1 must not be stamped on a clinical approval that does not
  // count (child case without a stated pediatrician specialty).
  const clinicalDecision = latestByRole.get("clinical");
  if (
    clinicalDecision !== undefined
    && pediatricianClinicalSignoffProblem(scenarioForSpecialty, clinicalDecision.reviewerSpecialty) !== undefined
  ) {
    return undefined;
  }

  return {
    kind: "derived_from_review_gate_approvals",
    fromStage: "stage_0_synthetic_draft",
    toStage: "stage_1_expert_reviewed",
    derivedAt: new Date().toISOString(),
    claimScope: "stage_1_expert_reviewed_from_four_gate_approvals",
    notEvidenceFor: [
      "stage_2_pilot_ready",
      "stage_3_validated",
      "validated_summative",
      "clinical_validity",
      "exam_equivalence",
    ],
    justifyingDecisions: justifyingDecisions.map((record) => ({
      reviewerRole: record.reviewerRole,
      reviewerId: record.reviewerId,
      ...(record.reviewerSpecialty === undefined ? {} : { reviewerSpecialty: record.reviewerSpecialty }),
      decision: "approved" as const,
      reviewedAt: record.reviewedAt,
      evidenceRefs: [...record.evidenceRefs],
    })),
  };
}

/**
 * stage_0 → stage_1 only, and only with a non-empty basis from four approved gate decisions.
 * No basis ⇒ no advance (do not invent attribution).
 */
async function nextGovernanceForPromotion(
  persistence: CaseApprovalPersistenceSink,
  base: Scenario,
  domainStatus: DomainScenarioStatus,
  currentIdentity: string,
): Promise<ScenarioGovernanceWithBasis> {
  if (domainStatus !== "approved" || base.governance.validationStage !== "stage_0_synthetic_draft") {
    return base.governance;
  }

  const validationStageBasis = await buildStage1ValidationStageBasis(
    persistence,
    base.scenarioId,
    base.version,
    currentIdentity,
    base,
  );
  if (!validationStageBasis) {
    return base.governance;
  }

  return {
    ...base.governance,
    validationStage: "stage_1_expert_reviewed",
    validationStageBasis,
  };
}

/**
 * Bank fixtures are TypeScript catalog entries, not authored documents. On first review decision,
 * clone the matching fixture into the authored store so subsequent promotion updates reach
 * `buildExamAssemblyScenarioPool` (authored ∪ bank, authored wins when approved).
 *
 * Chosen over "promotion reads bank directly" (would leave no durable authored document for
 * governance.validationStageBasis / later edits) and over requiring a separate human "import to
 * authored" click before any gate can land (extra step with no safety benefit once a reviewer has
 * already decided).
 */
export function findBankFixtureScenario(scenarioId: string, version: number): Scenario | undefined {
  return scenarioBank.find(
    (candidate) => candidate.scenarioId === scenarioId && candidate.version === version,
  );
}

/**
 * CH1: the child-safety problems of the complete case behind a review
 * listing (authored document, else bank fixture, else the listing copy —
 * the same resolution `bindScenarioReviewDecisionToAuthoredIdentity`
 * binds against). Empty for adult cases. Approval throws on these;
 * saving only warns.
 */
export async function childSafetyApprovalProblems(
  persistence: CaseApprovalPersistenceSink,
  listedScenario: { scenarioId: string; version: number } & Record<string, unknown>,
): Promise<string[]> {
  const complete =
    (await findAuthoredScenarioDocument(persistence, listedScenario.scenarioId, listedScenario.version)) ??
    findBankFixtureScenario(listedScenario.scenarioId, listedScenario.version) ??
    listedScenario;
  return childSafetyProblems(complete);
}

/**
 * RV1: the plain pediatrician-specialty problem for a clinical approval of
 * the complete case behind a listing (the same resolution as
 * `childSafetyApprovalProblems`), or undefined when the clinical step may
 * count. The submit path throws on this; it is the one server-side
 * statement of the rule, backed by `pediatricianClinicalSignoffProblem`
 * in shared-schemas.
 */
export async function pediatricianSignoffProblemForScenario(
  persistence: CaseApprovalPersistenceSink,
  listedScenario: { scenarioId: string; version: number } & Record<string, unknown>,
  reviewerSpecialty: unknown,
): Promise<string | undefined> {
  const complete =
    (await findAuthoredScenarioDocument(persistence, listedScenario.scenarioId, listedScenario.version)) ??
    findBankFixtureScenario(listedScenario.scenarioId, listedScenario.version) ??
    listedScenario;
  return pediatricianClinicalSignoffProblem(complete, reviewerSpecialty);
}

/**
 * RV1: whether this (complete) scenario's clinical approval counts for
 * play. Adult cases always count on their stored status. A child case
 * (or a stated age that cannot be read) counts only with a latest
 * current-identity clinical approval stating pediatrician; an older
 * approval without the statement is not playable as approved until the
 * clinical step is signed again.
 */
export function pediatricianClinicalApprovalCounts(
  scenario: Scenario,
  records: readonly CaseApprovalReviewDecisionRecord[],
): boolean {
  if (!caseNeedsPediatricianClinicalSignoff(scenario)) return true;
  const identity = authoredContentIdentity(scenario);
  const latest = records
    .filter((record) => record.scenarioId === scenario.scenarioId && record.version === scenario.version)
    .filter((record) => record.reviewerRole === "clinical" && record.decision === "approved")
    .filter((record) => authoredContentIdentityFromDecision(record) === identity)
    .sort((left, right) => Date.parse(left.reviewedAt) - Date.parse(right.reviewedAt))
    .at(-1);
  return latest?.reviewerSpecialty === "pediatrician";
}

/**
 * Persist review-derived status/gates onto the authored scenario document so
 * `buildExamAssemblyScenarioPool` (listAuthoredScenarios + status === approved) sees promotion.
 * Clone-on-first-review for bank fixtures; no-op when save is unavailable or no base exists.
 */
export async function persistAuthoredScenarioReviewPromotion(
  persistence: CaseApprovalPersistenceSink,
  nextScenario: AdminGraphqlScenario,
): Promise<AdminGraphqlScenario> {
  const records = await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? []);
  let base = await findAuthoredScenarioDocument(
    persistence,
    nextScenario.scenarioId,
    nextScenario.version,
  );
  // #176 — bank fixtures were never cloned: decisions recorded, GraphQL listing updated, promotion
  // silently no-oped. Clone the fixture into the authored store on first review so the pool can
  // see approved gates after a complete four-gate set.
  if (!base) {
    base = findBankFixtureScenario(nextScenario.scenarioId, nextScenario.version);
  }
  const currentIdentity = authoredContentIdentity(base ?? nextScenario);
  const relevantRecords = records.filter(
    (record) => record.scenarioId === nextScenario.scenarioId && record.version === nextScenario.version,
  );
  // Sinks that omit decision persistence still promote from the GraphQL-applied nextScenario
  // (#39). When records exist, only current-identity gates may promote.
  const identityBoundScenario = relevantRecords.length === 0
    ? nextScenario
    : applyIdentityBoundReviewGates(nextScenario, records, currentIdentity);

  if (!persistence.saveAuthoredScenario) {
    return identityBoundScenario;
  }
  if (!base) {
    return identityBoundScenario;
  }

  const domainStatus = toDomainScenarioStatus(identityBoundScenario.status);
  const nextGovernance = await nextGovernanceForPromotion(
    persistence,
    base,
    domainStatus,
    currentIdentity,
  );

  const promoted: Scenario = {
    ...base,
    status: domainStatus,
    review: {
      clinical: toDomainReviewGate(identityBoundScenario.review.clinical),
      psychometric: toDomainReviewGate(identityBoundScenario.review.psychometric),
      legal: toDomainReviewGate(identityBoundScenario.review.legal),
      simulationQa: toDomainReviewGate(identityBoundScenario.review.simulationQa),
    },
    // Basis is additive claim metadata; Scenario static type does not yet model it (schema optional
    // field deferred — historical stage_1 fixtures have no basis; validateScenario unchanged).
    governance: nextGovernance as Scenario["governance"],
  };

  await persistence.saveAuthoredScenario(promoted);
  return identityBoundScenario;
}

function clientValidationStageBasis(scenario: Scenario): unknown {
  return (scenario.governance as ScenarioGovernanceWithBasis).validationStageBasis;
}

function clientClaimsValidationStage(scenario: Scenario): boolean {
  return (
    clientValidationStageBasis(scenario) !== undefined
    || scenario.governance.validationStage !== "stage_0_synthetic_draft"
  );
}

/**
 * Authoring POST must not admit client-asserted approval into the exam pool.
 *
 * #39 demoted `status: "approved"`. #41 also strips client-asserted `review` gates that read
 * `approved`: `scenarioStatusForReview` promotes when all four gates are approved, so a client
 * that POSTs four pre-approved gates needs only one genuine submit to enter the pool. Gate
 * approvals are server-owned and written only by the submit path (plus listing seed neutralize
 * for documents already stored with asserted gates).
 *
 * U8: the stage_1 basis is server-owned too. A case sent with a
 * `validationStageBasis`, or with a `validationStage` above
 * `stage_0_synthetic_draft`, is saved with the stage and basis the server
 * already holds for exactly this content (`heldGovernance`), else without a
 * basis at `stage_0_synthetic_draft`. Saving an approved case unchanged
 * therefore keeps its approvals, and a client cannot fake a basis to
 * keep old approvals after editing content or the stage: edited content has
 * no held stage, so it saves at stage_0 with no basis and a new identity.
 *
 * Promotion is exclusive to submitScenarioReview → persistAuthoredScenarioReviewPromotion.
 */
export function coerceAuthoredScenarioWrite(
  scenario: Scenario,
  heldGovernance?: ScenarioGovernanceWithBasis,
): Scenario {
  const status = scenario.status === "approved" ? "draft" : scenario.status;
  const review = neutralizeClientAssertedApprovedGates(scenario.review);
  let governance = scenario.governance;
  if (clientClaimsValidationStage(scenario)) {
    const nextGovernance: ScenarioGovernanceWithBasis = { ...scenario.governance };
    delete nextGovernance.validationStageBasis;
    nextGovernance.validationStage = heldGovernance?.validationStage ?? "stage_0_synthetic_draft";
    if (heldGovernance?.validationStageBasis !== undefined) {
      nextGovernance.validationStageBasis = heldGovernance.validationStageBasis;
    }
    governance = nextGovernance;
  }
  if (status === scenario.status && review === scenario.review && governance === scenario.governance) {
    return scenario;
  }
  return { ...scenario, status, review, governance };
}

/**
 * Identity of a case with the validation claim removed: no basis and still
 * at stage_0, whatever stage or basis either copy carries. Two cases have
 * "exactly this content" for U8 purposes when these identities match (the
 * hash still covers every other authored field; root `review`/`status`
 * stay omitted as in `authoredContentIdentity`).
 */
function identityIgnoringValidationClaim(scenario: Scenario): string {
  const governance: ScenarioGovernanceWithBasis = { ...scenario.governance };
  delete governance.validationStageBasis;
  governance.validationStage = "stage_0_synthetic_draft";
  return authoredContentIdentity({ ...scenario, governance });
}

/**
 * `coerceAuthoredScenarioWrite` against the store the write is about to
 * replace: the held stage and basis are the stored (or bank-fixture) ones only when
 * that copy is exactly this content once the validation claim is removed.
 */
export async function coerceAuthoredScenarioWriteAgainstStore(
  persistence: Pick<CaseApprovalPersistenceSink, "listAuthoredScenarios" | "getAuthoredScenario">,
  scenario: Scenario,
): Promise<Scenario> {
  if (!clientClaimsValidationStage(scenario)) {
    return coerceAuthoredScenarioWrite(scenario);
  }
  const held =
    (await findAuthoredScenarioDocument(persistence, scenario.scenarioId, scenario.version))
    ?? findBankFixtureScenario(scenario.scenarioId, scenario.version);
  const heldGovernance = held !== undefined
    && identityIgnoringValidationClaim(held) === identityIgnoringValidationClaim(scenario)
    ? held.governance as ScenarioGovernanceWithBasis
    : undefined;
  return coerceAuthoredScenarioWrite(scenario, heldGovernance);
}

/** Demote only the dangerous claim (`approved`); leave draft/in_review/rejected intact. */
export function neutralizeClientAssertedApprovedGates(
  review: Scenario["review"],
): Scenario["review"] {
  const demote = (gate: Scenario["review"]["clinical"]): Scenario["review"]["clinical"] =>
    gate === "approved" ? "draft" : gate;
  const next = {
    clinical: demote(review.clinical),
    psychometric: demote(review.psychometric),
    legal: demote(review.legal),
    simulationQa: demote(review.simulationQa),
  };
  if (
    next.clinical === review.clinical
    && next.psychometric === review.psychometric
    && next.legal === review.legal
    && next.simulationQa === review.simulationQa
  ) {
    return review;
  }
  return next;
}
