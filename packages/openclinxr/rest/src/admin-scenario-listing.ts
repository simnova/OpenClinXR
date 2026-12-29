import { authoredContentIdentity } from "@openclinxr/domain";
import {
  type AdminGraphqlScenario,
  AdminGraphqlScenarioStatus,
} from "@openclinxr/graphql";
import type {
  ApiPersistenceSink,
  ApiScenarioReviewDecisionRecord,
} from "@openclinxr/rest";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { pediatricianClinicalSignoffProblem, type Scenario } from "@openclinxr/shared-schemas";

/**
 * Admin scenario listing that unions fixture bank + authored persistence.
 *
 * Authored scenarios win over fixtures when scenarioId+version collide.
 * Each entry carries a stable `catalog_source:fixture` or `catalog_source:authored`
 * marker injected into `governance.sourceIds` so GraphQL consumers can distinguish
 * fixture-bundled vs authoring-persisted scenarios without a schema change.
 */

function scenarioVersionKey(scenarioId: string, version: number): string {
  return `${scenarioId}:${version}`;
}

/**
 * Admin scenario listing that unions fixture bank + authored persistence.
 *
 * Authored scenarios win over fixtures when scenarioId+version collide.
 * Each entry carries a stable `catalog_source:fixture` or `catalog_source:authored`
 * marker injected into `governance.sourceIds` so GraphQL consumers can distinguish
 * fixture-bundled vs authoring-persisted scenarios without a schema change.
 */

/** Append a catalog-source marker to governance.sourceIds (non-mutating). */
function withCatalogSourceMarker(
  scenario: AdminGraphqlScenario,
  source: "fixture" | "authored",
): AdminGraphqlScenario {
  const marker = `catalog_source:${source}`;
  const sourceIds = scenario.governance.sourceIds;
  if (sourceIds.includes(marker)) return scenario;
  return {
    ...scenario,
    governance: {
      ...scenario.governance,
      sourceIds: [...sourceIds, marker],
    },
  };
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

/**
 * #41 — authored document gates are not authoritative for `approved`.
 *
 * Clients (and stale pre-#41 docs) can store all four gates as approved. Listing used to seed
 * from the document then overlay decisions, so one real decision on any gate completed 4/4 and
 * promoted. Fixtures legitimately ship approved without decision records — do not call this on
 * the fixture branch. In-memory overrides already carry decision-applied state; leave them alone.
 */
function withoutClientAssertedAuthoredApprovals(
  scenario: AdminGraphqlScenario,
): AdminGraphqlScenario {
  const demote = (state: string): string => (state === "approved" ? "draft" : state);
  const review = {
    clinical: demote(scenario.review.clinical),
    psychometric: demote(scenario.review.psychometric),
    legal: demote(scenario.review.legal),
    simulationQa: demote(scenario.review.simulationQa),
  };
  if (
    review.clinical === scenario.review.clinical
    && review.psychometric === scenario.review.psychometric
    && review.legal === scenario.review.legal
    && review.simulationQa === scenario.review.simulationQa
  ) {
    return scenario;
  }
  return {
    ...scenario,
    review,
    status: scenarioStatusForReview(review),
  };
}

function toAdminGraphqlScenarioStatus(status: (typeof scenarioBank)[number]["status"]): AdminGraphqlScenario["status"] {
  switch (status) {
    case "approved":
      return AdminGraphqlScenarioStatus.Approved;
    case "retired":
      return AdminGraphqlScenarioStatus.Archived;
    case "draft":
      return AdminGraphqlScenarioStatus.Draft;
  }
}

export function toAdminGraphqlScenario(scenario: Scenario): AdminGraphqlScenario {
  // The admin GraphQL schema selects only safe fields, so carrying the
  // complete persisted content on this in-memory object exposes nothing by
  // itself: hidden facts, the rubric and the schedule stay out of ordinary
  // Scenario/ScenarioDetail responses (no schema field selects them) while
  // the one shared identity function hashes the complete case. The faculty
  // case query reads the same complete content under its own gate.
  const admin: Record<string, unknown> = {
    scenarioId: scenario.scenarioId,
    version: scenario.version,
    title: scenario.title,
    status: toAdminGraphqlScenarioStatus(scenario.status),
    authoredContentIdentity: authoredContentIdentity(scenario),
    clinicalObjectives: scenario.clinicalObjectives,
    actors: scenario.actors,
    requiredTraceTags: scenario.requiredTraceTags,
    eventSchedule: scenario.eventSchedule,
    reviewRubric: scenario.reviewRubric,
    review: { ...scenario.review },
    governance: scenario.governance,
    equipment: [...(scenario.equipment ?? [])],
    assetNeeds: [...(scenario.assetNeeds ?? [])],
    ...(scenario.environment === undefined ? {} : { environment: scenario.environment }),
    // emotionPolicy, equipmentDecisions, fixtureSlotPlacements and
    // startingRequirements are intentionally not copied: no GraphQL field
    // on this shape selects them and nothing reads them from the listing
    // copy. The identity above is still computed from the complete
    // persisted scenario, so edits to those fields still move it.
  };
  return admin as unknown as AdminGraphqlScenario;
}

function applyScenarioReviewDecision(
  scenario: AdminGraphqlScenario,
  reviewDecision: ApiScenarioReviewDecisionRecord,
): AdminGraphqlScenario {
  // RV1: a clinical approval that does not state pediatrician for a child
  // case never counts here either (the submit path already refuses new
  // ones; this keeps older stored approvals from listing as approved).
  if (
    reviewDecision.reviewerRole === "clinical"
    && reviewDecision.decision === "approved"
    && pediatricianClinicalSignoffProblem(scenario, reviewDecision.reviewerSpecialty) !== undefined
  ) {
    return scenario;
  }
  const nextReview = {
    ...scenario.review,
    [reviewDecision.reviewerRole]: reviewDecision.decision,
  };

  return {
    ...scenario,
    review: nextReview,
    status: scenarioStatusForReview(nextReview),
  };
}

/**
 * RV1: a listed clinical gate that only reads approved from the scenario
 * copy itself (a shipped or previously stored approval with no counting
 * decision record) must not list as approved for a child case.
 */
function withoutNonCountingClinicalApproval(
  scenario: AdminGraphqlScenario,
  records: readonly ApiScenarioReviewDecisionRecord[],
): AdminGraphqlScenario {
  if (scenario.review.clinical !== "approved") return scenario;
  const latestClinical = records
    .filter((record) => record.reviewerRole === "clinical")
    .sort(compareScenarioReviewDecisions)
    .at(-1);
  if (pediatricianClinicalSignoffProblem(scenario, latestClinical?.reviewerSpecialty) === undefined) {
    return scenario;
  }
  const review = { ...scenario.review, clinical: "draft" };
  return { ...scenario, review, status: scenarioStatusForReview(review) };
}

function compareScenarioReviewDecisions(
  left: ApiScenarioReviewDecisionRecord,
  right: ApiScenarioReviewDecisionRecord,
): number {
  return (
    Date.parse(left.reviewedAt) - Date.parse(right.reviewedAt) ||
    left.scenarioId.localeCompare(right.scenarioId) ||
    left.version - right.version ||
    left.reviewerRole.localeCompare(right.reviewerRole) ||
    left.reviewerId.localeCompare(right.reviewerId)
  );
}

async function listScenarioReviewDecisionRecords(
  persistence: ApiPersistenceSink,
): Promise<ApiScenarioReviewDecisionRecord[]> {
  const reviewDecisions = await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? []);
  return [...reviewDecisions].sort(compareScenarioReviewDecisions);
}

export async function listAdminGraphqlScenarios(
  persistence: ApiPersistenceSink,
  scenarioOverrides: Map<string, AdminGraphqlScenario>,
): Promise<AdminGraphqlScenario[]> {
  const reviewDecisions = await listScenarioReviewDecisionRecords(persistence);
  const authoredScenarios = (await persistence.listAuthoredScenarios?.()) ?? [];

  // MVP8B: a stored retired version wins over the review-record derivation
  // below (four recorded approvals would otherwise read APPROVED again after
  // a reload) and over an in-memory override. It lists ARCHIVED, in the list
  // and in the detail query alike.
  const withStoredRetirement = (listed: AdminGraphqlScenario, stored: Scenario): AdminGraphqlScenario =>
    stored.status === "retired" && listed.status !== AdminGraphqlScenarioStatus.Archived
      ? { ...listed, status: AdminGraphqlScenarioStatus.Archived }
      : listed;

  // Build fixture entries with catalog_source:fixture marker. A built-in case
  // with a stored retired version at or above its own version is left out:
  // the stored (archived) entry represents the case now.
  const fixtureEntries = scenarioBank.flatMap((scenario) => {
    const retiredByStoredDocument = authoredScenarios.some(
      (candidate) => candidate.scenarioId === scenario.scenarioId && candidate.status === "retired" && candidate.version >= scenario.version,
    );
    if (retiredByStoredDocument) return [];
    const scenarioKey = scenarioVersionKey(scenario.scenarioId, scenario.version);
    const baseScenario = scenarioOverrides.get(scenarioKey) ?? toAdminGraphqlScenario(scenario);
    const recordsForScenario = reviewDecisions
      .filter((d) => d.scenarioId === baseScenario.scenarioId && d.version === baseScenario.version)
      .sort(compareScenarioReviewDecisions);
    const withReviews = recordsForScenario.reduce(applyScenarioReviewDecision, baseScenario);
    return [withCatalogSourceMarker(withoutNonCountingClinicalApproval(withReviews, recordsForScenario), "fixture")];
  });

  const fixtureKeySet = new Set(scenarioBank.map((s) => scenarioVersionKey(s.scenarioId, s.version)));

  const authoredEntries = authoredScenarios.map((scenario) => {
    const key = scenarioVersionKey(scenario.scenarioId, scenario.version);
    // Authored wins over fixture for same id+version; remove fixture duplicate.
    if (fixtureKeySet.has(key)) {
      const idx = fixtureEntries.findIndex(
        (e) => e.scenarioId === scenario.scenarioId && e.version === scenario.version,
      );
      if (idx !== -1) fixtureEntries.splice(idx, 1);
    }
    // Overrides already reflect applied decisions; document seed must not trust client-asserted approvals.
    const fromOverride = scenarioOverrides.get(key);
    const baseScenario = fromOverride
      ?? withoutClientAssertedAuthoredApprovals(toAdminGraphqlScenario(scenario));
    const recordsForScenario = reviewDecisions
      .filter((d) => d.scenarioId === baseScenario.scenarioId && d.version === baseScenario.version)
      .sort(compareScenarioReviewDecisions);
    const withReviews = recordsForScenario.reduce(applyScenarioReviewDecision, baseScenario);
    return withCatalogSourceMarker(withStoredRetirement(withoutNonCountingClinicalApproval(withReviews, recordsForScenario), scenario), "authored");
  });

  return [...fixtureEntries, ...authoredEntries];
}
