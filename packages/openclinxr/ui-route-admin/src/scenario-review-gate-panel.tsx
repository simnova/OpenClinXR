/**
 * Scenario governance review gates (clinical / psychometric / legal / simulationQa).
 *
 * Distinct from FacultyReviewDecisionPanel (station-run debrief hold/promote — no dimensions).
 * #176: four dimensions with caller-supplied rationale; unmade gates render as pending.
 */

import { authoredContentIdentity, authoredContentIdentityFromEvidenceRefs as domainAuthoredContentIdentityFromEvidenceRefs } from "@openclinxr/domain";
import { REVIEWER_SPECIALTIES, type ReviewerSpecialty } from "@openclinxr/shared-schemas";
import { Alert, Button, Collapse, Input, Space, Tag, Typography } from "antd";
import { type ReactElement, useCallback, useEffect, useState } from "react";
import { formatPlainLabel } from "./formatters.js";
import type {
  AdminScenario,
  AdminScenarioReviewDecision,
  AdminScenarioReviewResult,
  SubmitScenarioReviewInput,
} from "./admin-review-types.js";
import {
  SCENARIO_REVIEW_RECORDABLE_DIMENSIONS,
  SCENARIO_REVIEW_RATIONALE_IS_CALLER_SUPPLIED,
  SCENARIO_REVIEW_UNMADE_DECISION_DISPLAY,
  type ScenarioReviewDimension,
} from "./scenario-review-gate-constants.js";
import { buildTryCaseInRoomUrl } from "./try-case-in-room.js";
export {
  SCENARIO_REVIEW_RECORDABLE_DIMENSIONS,
  SCENARIO_REVIEW_RATIONALE_IS_CALLER_SUPPLIED,
  SCENARIO_REVIEW_UNMADE_DECISION_DISPLAY,
  type ScenarioReviewDimension,
} from "./scenario-review-gate-constants.js";

const DIMENSION_GUIDANCE: Record<ScenarioReviewDimension, string> = {
  clinical:
    "Judge whether the case content — the patient, their history and findings, and what learners are expected to do — is right for formative practice.",
  psychometric:
    "Judge whether what is assessed matches the learning objectives and treats learners fairly.",
  legal:
    "Judge whether using this synthetic case causes any legal, privacy or consent problem.",
  simulationQa:
    "Judge whether the case can run as a simulation: the actors, the timing, what happens when the student touches the patient, and the equipment work together.",
};

const DEFAULT_REVIEWER_IDS: Record<ScenarioReviewDimension, string> = {
  clinical: "admin_clinical_reviewer",
  psychometric: "admin_psychometric_reviewer",
  legal: "admin_legal_reviewer",
  simulationQa: "admin_simulation_qa_reviewer",
};

export type ScenarioReviewGatePanelProps = {
  scenario: AdminScenario;
  submitScenarioReview: (input: SubmitScenarioReviewInput) => Promise<AdminScenarioReviewResult>;
  listScenarioReviewDecisions: (input: {
    scenarioId: string;
    version: number;
  }) => Promise<AdminScenarioReviewDecision[]>;
  onScenarioUpdated?: (scenario: AdminScenarioReviewResult) => void;
  decisionFormsDisabledReason?: string;
  /**
   * U8: readiness fact supplied by the page that already knows it. When the
   * patient's appearance and the room are not prepared, a complete faculty
   * review still does not mean students can meet this patient yet.
   */
  assetsNotPrepared?: boolean;
  /**
   * P1: one line for the reviewer naming which verified build this
   * approval will bind, or that none is built. Supplied by the page from
   * the faculty case's server-resolved builtBundleIdentity.
   */
  builtBundleLine?: string | undefined;
  /**
   * U10: room app address supplied by the app shell (apps/ui-admin reads
   * the setting). When faculty review is complete and the address is a
   * usable http/https address, the page links to the room where the case
   * can be tried with stand-in people and room.
   */
  xrBaseUrl?: string | undefined;
  /**
   * RV1: supplied by the case page from the faculty case's actor ages when
   * any actor is under 18. The server enforces the pediatrician statement
   * regardless; this only lets the page say why an older clinical approval
   * no longer counts.
   */
  clinicalPediatricianRequired?: boolean | undefined;
};

const SPECIALTY_LABELS: Record<ReviewerSpecialty, string> = {
  pediatrician: "Pediatrician",
  clinician: "Clinician",
  psychometrician: "Psychometrician",
  legal: "Legal",
  simulation_qa: "Simulation QA",
};

type FormState = Record<
  ScenarioReviewDimension,
  { rationale: string; decision: "APPROVED" | "CHANGES_REQUESTED"; reviewerSpecialty: ReviewerSpecialty | "" }
>;

type SaveState =
  | { status: "idle" }
  | { status: "saving"; dimension: ScenarioReviewDimension }
  | { status: "saved"; dimension: ScenarioReviewDimension }
  | { status: "error"; message: string };

function gateDisplayState(stateName: string): string {
  if (stateName === "approved" || stateName === "in_review" || stateName === "changes_requested" || stateName === "rejected") {
    return stateName;
  }
  // draft / unknown → pending so untouched scenarios show remaining work.
  return SCENARIO_REVIEW_UNMADE_DECISION_DISPLAY;
}

export const SCENARIO_REVIEW_STALE_DECISION_DISPLAY = "stale" as const;
export const AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX = "authoredContentIdentity:";

/**
 * Root keys omitted from authored content identity (documented non-authored/transient):
 * - review: faculty decision labels; unchanged labels must not keep a decision current
 * - status: workflow state that flips when a decision is recorded
 * Nested GraphQL transport key omitted everywhere: __typename
 */
export const AUTHORED_CONTENT_IDENTITY_OMITTED_ROOT_KEYS = ["review", "status"] as const;
export const AUTHORED_CONTENT_IDENTITY_OMITTED_NESTED_KEYS = ["__typename"] as const;

/**
 * Canonical hash of a complete scenario. Exported for callers and tests
 * that hold the complete persisted content (UI apps may not import the
 * domain root). The panel below must not use this as a fallback for a
 * GraphQL payload: only the server-issued identity counts there.
 */
export function authoredScenarioContentIdentity(scenario: AdminScenario): string {
  return authoredContentIdentity(scenario);
}

export function authoredContentIdentityFromEvidenceRefs(evidenceRefs: readonly string[]): string | undefined {
  return domainAuthoredContentIdentityFromEvidenceRefs(evidenceRefs);
}

export function resolveScenarioReviewGateDisplay(input: {
  dimension: ScenarioReviewDimension;
  reviewLabel: string;
  scenarioId: string;
  version: number;
  currentAuthoredContentIdentity: string | undefined;
  history: AdminScenarioReviewDecision[] | null;
  boundAuthoredContentIdentity?: string;
  clinicalPediatricianRequired?: boolean;
}): string {
  const rawDisplay = gateDisplayState(typeof input.reviewLabel === "string" ? input.reviewLabel : "draft");
  if (input.history === null) {
    return rawDisplay;
  }
  const matching = input.history.filter(
    (record) =>
      record.scenarioId === input.scenarioId &&
      record.version === input.version &&
      record.reviewerRole === input.dimension,
  );
  if (matching.length === 0) {
    return rawDisplay === SCENARIO_REVIEW_UNMADE_DECISION_DISPLAY
      ? rawDisplay
      : SCENARIO_REVIEW_STALE_DECISION_DISPLAY;
  }
  const latest = matching[matching.length - 1];
  const bound =
    input.boundAuthoredContentIdentity ??
    (latest === undefined ? undefined : authoredContentIdentityFromEvidenceRefs(latest.evidenceRefs)) ??
    input.currentAuthoredContentIdentity;
  if (bound !== input.currentAuthoredContentIdentity) {
    return SCENARIO_REVIEW_STALE_DECISION_DISPLAY;
  }
  // RV1: a current clinical approval for a child case counts only when it
  // states pediatrician; an older approval without the statement reads as
  // not made until the clinical step is signed again.
  if (
    input.dimension === "clinical"
    && input.clinicalPediatricianRequired === true
    && latest?.decision === "approved"
    && latest?.reviewerSpecialty !== "pediatrician"
  ) {
    return SCENARIO_REVIEW_UNMADE_DECISION_DISPLAY;
  }
  return rawDisplay;
}

export function scenarioReviewGatesAllowLearnerUse(
  displays: Record<ScenarioReviewDimension, string>,
): boolean {
  return SCENARIO_REVIEW_RECORDABLE_DIMENSIONS.every((dimension) => displays[dimension] === "approved");
}

function gateColor(display: string): string {
  if (display === "approved") return "green";
  if (display === "in_review") return "blue";
  if (display === "changes_requested" || display === "rejected") return "red";
  if (display === SCENARIO_REVIEW_STALE_DECISION_DISPLAY) return "orange";
  return "gold";
}

function emptyForm(): FormState {
  return {
    clinical: { rationale: "", decision: "APPROVED", reviewerSpecialty: "" },
    psychometric: { rationale: "", decision: "APPROVED", reviewerSpecialty: "" },
    legal: { rationale: "", decision: "APPROVED", reviewerSpecialty: "" },
    simulationQa: { rationale: "", decision: "APPROVED", reviewerSpecialty: "" },
  };
}

export function ScenarioReviewGatePanel({
  scenario,
  submitScenarioReview,
  listScenarioReviewDecisions,
  onScenarioUpdated,
  decisionFormsDisabledReason,
  assetsNotPrepared,
  builtBundleLine,
  xrBaseUrl,
  clinicalPediatricianRequired,
}: ScenarioReviewGatePanelProps): ReactElement {
  const [form, setForm] = useState<FormState>(emptyForm);
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  const [history, setHistory] = useState<AdminScenarioReviewDecision[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const scenarioIdentityKey = `${scenario.scenarioId}:${scenario.version}`;
  const [boundIdentities, setBoundIdentities] = useState<{
    key: string;
    values: Partial<Record<ScenarioReviewDimension, string>>;
  }>({ key: scenarioIdentityKey, values: {} });
  // The server issues the identity of the exact persisted version on the
  // scenario itself. There is no local hash fallback: hashing the GraphQL
  // copy would disagree with the server hash of the complete case.
  const serverAuthoredContentIdentity = (
    scenario as unknown as { authoredContentIdentity?: string | null }
  ).authoredContentIdentity;
  const currentAuthoredContentIdentity =
    typeof serverAuthoredContentIdentity === "string" && serverAuthoredContentIdentity.length > 0
      ? serverAuthoredContentIdentity
      : undefined;
  const formsDisabledReason = decisionFormsDisabledReason
    ?? (currentAuthoredContentIdentity === undefined
      ? "No server identity for this case, so decisions cannot be recorded."
      : undefined);
  const decisionFormsDisabled = formsDisabledReason !== undefined;
  const boundValues = boundIdentities.key === scenarioIdentityKey ? boundIdentities.values : {};

  const gateDisplayFor = (dimension: ScenarioReviewDimension): string => {
    const raw = scenario.review[dimension];
    const bound = boundValues[dimension];
    return resolveScenarioReviewGateDisplay({
      dimension,
      reviewLabel: typeof raw === "string" ? raw : "draft",
      scenarioId: scenario.scenarioId,
      version: scenario.version,
      currentAuthoredContentIdentity,
      history,
      ...(bound === undefined ? {} : { boundAuthoredContentIdentity: bound }),
      ...(clinicalPediatricianRequired === undefined ? {} : { clinicalPediatricianRequired }),
    });
  };

  // Real deps only: fetch keys + the list function. Gate states are effect triggers below —
  // they are not inputs to the request body.
  const loadHistory = useCallback(() => {
    void listScenarioReviewDecisions({ scenarioId: scenario.scenarioId, version: scenario.version })
      .then((records) => {
        setHistory(records);
        setHistoryError(null);
      })
      .catch((error: unknown) => {
        setHistoryError(error instanceof Error ? error.message : "Unable to load decision history");
      });
  }, [listScenarioReviewDecisions, scenario.scenarioId, scenario.version]);

  // Reload when identity/list fn changes (via loadHistory) OR any gate flips after a decision.
  useEffect(() => {
    loadHistory();
  }, [
    loadHistory,
    scenario.review.clinical,
    scenario.review.psychometric,
    scenario.review.legal,
    scenario.review.simulationQa,
  ]);

  useEffect(() => {
    if (history === null) {
      return;
    }
    setBoundIdentities((current) => {
      const nextValues = current.key === scenarioIdentityKey ? { ...current.values } : {};
      let changed = current.key !== scenarioIdentityKey;
      for (const dimension of SCENARIO_REVIEW_RECORDABLE_DIMENSIONS) {
        const matching = history.filter(
          (record) =>
            record.scenarioId === scenario.scenarioId &&
            record.version === scenario.version &&
            record.reviewerRole === dimension,
        );
        if (matching.length === 0) {
          if (nextValues[dimension] !== undefined) {
            delete nextValues[dimension];
            changed = true;
          }
          continue;
        }
        if (nextValues[dimension] !== undefined) {
          continue;
        }
        const latest = matching[matching.length - 1];
        const boundIdentity =
          (latest === undefined ? undefined : authoredContentIdentityFromEvidenceRefs(latest.evidenceRefs)) ??
          currentAuthoredContentIdentity;
        if (boundIdentity !== undefined) {
          nextValues[dimension] = boundIdentity;
        }
        changed = true;
      }
      if (!changed) {
        return current;
      }
      return { key: scenarioIdentityKey, values: nextValues };
    });
  }, [history, scenario.scenarioId, scenario.version, scenarioIdentityKey, currentAuthoredContentIdentity]);

  const recordDecision = async (dimension: ScenarioReviewDimension) => {
    const identity = currentAuthoredContentIdentity;
    if (formsDisabledReason !== undefined || identity === undefined) {
      return;
    }
    const rationale = form[dimension].rationale.trim();
    if (rationale.length === 0) {
      setSaveState({ status: "error", message: "Rationale (required) must not be empty." });
      return;
    }
    const reviewerSpecialty = form[dimension].reviewerSpecialty;
    if (reviewerSpecialty === "") {
      setSaveState({ status: "error", message: "Choose your specialty to record this decision." });
      return;
    }

    setSaveState({ status: "saving", dimension });
    try {
      // evidenceRefs required by API; optional for the human — supply a local procedural ref when empty.
      const evidenceRefs = [
        `evidence:local-admin:${scenario.scenarioId}:${dimension}`,
        `${AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX}${identity}`,
      ];
      const nextScenario = await submitScenarioReview({
        scenarioId: scenario.scenarioId,
        version: scenario.version,
        reviewerRole: dimension,
        reviewerId: DEFAULT_REVIEWER_IDS[dimension],
        reviewerSpecialty,
        decision: form[dimension].decision,
        comments: rationale,
        evidenceRefs,
      });
      setBoundIdentities((current) => ({
        key: scenarioIdentityKey,
        values: {
          ...(current.key === scenarioIdentityKey ? current.values : {}),
          [dimension]: identity,
        },
      }));
      onScenarioUpdated?.(nextScenario);
      setForm((current) => ({
        ...current,
        [dimension]: { ...current[dimension], rationale: "", reviewerSpecialty: "" },
      }));
      setSaveState({ status: "saved", dimension });
      loadHistory();
    } catch (error) {
      setSaveState({
        status: "error",
        message: error instanceof Error ? error.message : "Unknown review decision error",
      });
    }
  };

  const matchingHistoryFor = (dimension: ScenarioReviewDimension): AdminScenarioReviewDecision[] =>
    history === null
      ? []
      : history.filter(
          (record) =>
            record.scenarioId === scenario.scenarioId
            && record.version === scenario.version
            && record.reviewerRole === dimension,
        );
  const hasStaleGate = SCENARIO_REVIEW_RECORDABLE_DIMENSIONS.some(
    (dimension) => gateDisplayFor(dimension) === SCENARIO_REVIEW_STALE_DECISION_DISPLAY,
  );
  const hasRecordWithDifferentIdentity = history !== null
    && currentAuthoredContentIdentity !== undefined
    && SCENARIO_REVIEW_RECORDABLE_DIMENSIONS.some((dimension) => {
      const matching = matchingHistoryFor(dimension);
      const latest = matching[matching.length - 1];
      if (latest === undefined) return false;
      const bound = authoredContentIdentityFromEvidenceRefs(latest.evidenceRefs) ?? boundValues[dimension];
      return bound !== undefined && bound !== currentAuthoredContentIdentity;
    });
  const hasApprovedLabelWithoutRecord = history !== null
    && SCENARIO_REVIEW_RECORDABLE_DIMENSIONS.some(
      (dimension) => scenario.review[dimension] === "approved" && matchingHistoryFor(dimension).length === 0,
    );
  const staleNotice = !hasStaleGate || history === null
    ? null
    : hasRecordWithDifferentIdentity
      ? {
          title: "Prior faculty approvals are stale",
          description:
            "The case was edited after these decisions were recorded, so they no longer count for the edited case. Record each decision again; unchanged labels are not a reapproval.",
        }
      : hasApprovedLabelWithoutRecord
        ? {
            title: "Approvals have no recorded decision",
            description:
              "These approvals have no recorded decision for this version. Record each decision before learners practise with it.",
          }
        : null;

  // RV1: an approved child case whose recorded clinical approval states no
  // pediatrician specialty is not approved until the clinical step is
  // signed again; say why here, beside the decisions it blocks.
  const latestClinicalHistory = history === null ? undefined : matchingHistoryFor("clinical").at(-1);
  const clinicalBoundIdentity = latestClinicalHistory === undefined
    ? undefined
    : (authoredContentIdentityFromEvidenceRefs(latestClinicalHistory.evidenceRefs) ?? boundValues.clinical);
  // An age that cannot be read arrives here as no age, so the server's own gate also counts: it reads draft beside
  // a current approval only when that approval does not count.
  const pediatricianStatementNotice = (clinicalPediatricianRequired === true || scenario.review.clinical === "draft")
    && staleNotice === null
    && latestClinicalHistory?.decision === "approved"
    && latestClinicalHistory.reviewerSpecialty !== "pediatrician"
    && currentAuthoredContentIdentity !== undefined
    && clinicalBoundIdentity === currentAuthoredContentIdentity
    ? {
        title: "Clinical approval needs a pediatrician statement",
        description:
          "The recorded clinical approval does not state a pediatrician specialty, so it does not count: this case has someone under 18, or an age that cannot be read. The case is not approved for learners. Record the clinical decision again and choose pediatrician as your specialty.",
      }
    : null;

  // U8/U10: four current approvals mean faculty review is complete. The
  // case can then be tried in the room with stand-in people and room,
  // even before the team prepares the real ones — the trying sentence is
  // said only when the room link is shown, and the assets sentence only
  // when the page's readiness facts say the assets are not ready.
  const gateDisplays = Object.fromEntries(
    SCENARIO_REVIEW_RECORDABLE_DIMENSIONS.map((dimension) => [dimension, gateDisplayFor(dimension)]),
  ) as Record<ScenarioReviewDimension, string>;
  const facultyReviewComplete = scenarioReviewGatesAllowLearnerUse(gateDisplays);
  const openDecisionNames = SCENARIO_REVIEW_RECORDABLE_DIMENSIONS
    .filter((dimension) => gateDisplays[dimension] !== "approved")
    .map((dimension) => formatPlainLabel(dimension));
  // The labels alone do not prove current decisions: wait for the history.
  const tryCaseInRoomUrl = facultyReviewComplete && history !== null ? buildTryCaseInRoomUrl(xrBaseUrl, scenario.scenarioId) : null;
  const facultyReviewStatusText = facultyReviewComplete
    ? assetsNotPrepared === true
      ? tryCaseInRoomUrl !== null
        ? "Faculty review complete. You can try the case now with a stand-in patient and room; the team still has to prepare the real ones."
        : "Faculty review complete. The team still has to prepare the patient's appearance and the room."
      : "Faculty review complete."
    : `Faculty review not complete: ${openDecisionNames.join(", ")}.`;

  return (
    <section className="workbench-panel" aria-label="Scenario review decision panel">
      <Typography.Title level={4}>Scenario review decisions</Typography.Title>
      <Typography.Paragraph type="secondary">
        Read the case above first. Then record the four decisions: the clinical decision comes first, and
        the other three open when you are ready. All four decisions are required for faculty review to be
        complete. Rationale (required) is free text supplied by the reviewer.
      </Typography.Paragraph>

      <div className="tag-row" aria-label="Review decision status summary">
        {SCENARIO_REVIEW_RECORDABLE_DIMENSIONS.map((dimension) => {
          const display = gateDisplayFor(dimension);
          return (
            <Tag key={dimension} color={gateColor(display)}>
              {`${formatPlainLabel(dimension)}: ${display}`}
            </Tag>
          );
        })}
      </div>

      {staleNotice !== null ? (
        <Alert
          type="warning"
          title={staleNotice.title}
          description={staleNotice.description}
          showIcon
        />
      ) : null}
      {pediatricianStatementNotice !== null ? (
        <Alert
          type="warning"
          title={pediatricianStatementNotice.title}
          description={pediatricianStatementNotice.description}
          showIcon
        />
      ) : null}
      <Typography.Paragraph aria-label="Ready for learners to practice with">
        {facultyReviewStatusText}
      </Typography.Paragraph>
      {builtBundleLine !== undefined ? (
        <Typography.Paragraph type="secondary">{builtBundleLine}</Typography.Paragraph>
      ) : null}
      {tryCaseInRoomUrl !== null ? (
        <Typography.Paragraph>
          <a href={tryCaseInRoomUrl} target="_blank" rel="noopener">
            Try this case in the room
          </a>
        </Typography.Paragraph>
      ) : null}
      {!facultyReviewComplete ? (
        <Typography.Paragraph type="secondary">You can try this case in the room after faculty review.</Typography.Paragraph>
      ) : null}

      {saveState.status === "saved" ? (
        <Alert
          type="success"
          title="Review decision recorded"
          description={`${formatPlainLabel(saveState.dimension)} decision updated`}
          showIcon
        />
      ) : null}
      {saveState.status === "error" ? (
        <Alert type="error" title="Review decision failed" description={saveState.message} showIcon />
      ) : null}

      <Collapse
        className="scenario-review-gate-forms"
        defaultActiveKey={["clinical"]}
        items={SCENARIO_REVIEW_RECORDABLE_DIMENSIONS.map((dimension) => {
          const display = gateDisplayFor(dimension);
          const saving = saveState.status === "saving" && saveState.dimension === dimension;
          return {
            key: dimension,
            label: (
              <span>
                <Typography.Text strong>{`${formatPlainLabel(dimension)} decision`}</Typography.Text>
                <Typography.Text type="secondary" style={{ display: "block" }}>
                  {DIMENSION_GUIDANCE[dimension]}
                </Typography.Text>
              </span>
            ),
            children: (
            <div
              className="scenario-review-gate-form"
              aria-label={`${formatPlainLabel(dimension)} review dimension`}
            >
              {formsDisabledReason !== undefined ? (
                <Typography.Text type="danger" style={{ display: "block" }}>
                  {formsDisabledReason}
                </Typography.Text>
              ) : null}
              <Space wrap align="start" style={{ width: "100%", justifyContent: "space-between" }}>
                <div>
                  <Typography.Text strong>{`Record ${formatPlainLabel(dimension).toLowerCase()} decision`}</Typography.Text>
                  <Typography.Text type="secondary" style={{ display: "block" }}>
                    {`Current: ${display}`}
                  </Typography.Text>
                </div>
                <Space>
                  <Button
                    size="small"
                    disabled={decisionFormsDisabled}
                    type={form[dimension].decision === "APPROVED" ? "primary" : "default"}
                    onClick={() =>
                      setForm((current) => ({
                        ...current,
                        [dimension]: { ...current[dimension], decision: "APPROVED" },
                      }))
                    }
                  >
                    Approve
                  </Button>
                  <Button
                    size="small"
                    disabled={decisionFormsDisabled}
                    danger={form[dimension].decision === "CHANGES_REQUESTED"}
                    type={form[dimension].decision === "CHANGES_REQUESTED" ? "primary" : "default"}
                    onClick={() =>
                      setForm((current) => ({
                        ...current,
                        [dimension]: { ...current[dimension], decision: "CHANGES_REQUESTED" },
                      }))
                    }
                  >
                    Changes requested
                  </Button>
                </Space>
              </Space>
              <Typography.Text type="secondary">Rationale (required)</Typography.Text>
              <Input.TextArea
                aria-label={`${formatPlainLabel(dimension)} rationale`}
                disabled={decisionFormsDisabled}
                rows={2}
                value={form[dimension].rationale}
                placeholder="Rationale (required)"
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    [dimension]: { ...current[dimension], rationale: event.currentTarget.value },
                  }))
                }
              />
              <Typography.Text type="secondary">{`Your specialty (required)`}</Typography.Text>
              <select
                aria-label={`${formatPlainLabel(dimension)} reviewer specialty`}
                disabled={decisionFormsDisabled}
                value={form[dimension].reviewerSpecialty}
                onChange={(event) => {
                  const reviewerSpecialty = event.currentTarget.value as ReviewerSpecialty | "";
                  setForm((current) => ({
                    ...current,
                    [dimension]: {
                      ...current[dimension],
                      reviewerSpecialty,
                    },
                  }));
                }}
              >
                <option value="">Choose your specialty</option>
                {REVIEWER_SPECIALTIES.map((specialty) => (
                  <option key={specialty} value={specialty}>
                    {SPECIALTY_LABELS[specialty]}
                  </option>
                ))}
              </select>
              <Typography.Text type="secondary" style={{ display: "block" }}>
                Your specialty is recorded as you state it here; this does not prove it.
              </Typography.Text>
              {form[dimension].reviewerSpecialty === "" ? (
                <Typography.Text type="secondary" style={{ display: "block" }}>
                  Choose your specialty to record this decision.
                </Typography.Text>
              ) : null}
              <Button
                type="primary"
                loading={saving}
                disabled={
                  decisionFormsDisabled
                  || form[dimension].rationale.trim().length === 0
                  || form[dimension].reviewerSpecialty === ""
                }
                onClick={() => void recordDecision(dimension)}
                aria-label={`Submit ${formatPlainLabel(dimension).toLowerCase()} decision`}
              >
                {`Submit ${formatPlainLabel(dimension).toLowerCase()} decision`}
              </Button>
            </div>
            ),
          };
        })}
      />

      <section aria-label="Scenario review decision history" style={{ marginTop: 16 }}>
        <Typography.Title level={5}>Decision history</Typography.Title>
        {historyError ? (
          <Alert type="warning" title="Decision history unavailable" description={historyError} showIcon />
        ) : null}
        {history === null && !historyError ? (
          <Typography.Text type="secondary">Loading decision history…</Typography.Text>
        ) : null}
        {history && history.length === 0 ? (
          <Typography.Paragraph type="secondary">No decisions recorded yet.</Typography.Paragraph>
        ) : null}
        {history && history.length > 0 ? (
          <ol className="compact-list">
            {history.map((record) => (
              <li key={`${record.reviewerRole}-${record.reviewerId}-${record.reviewedAt}`}>
                <Typography.Text>
                  {`${formatPlainLabel(record.reviewerRole)}: ${record.decision} — ${record.comments}`}
                </Typography.Text>
                <Typography.Text type="secondary">
                  {`${record.reviewerId} · ${record.reviewedAt} · specialty: ${record.reviewerSpecialty ?? "specialty not stated"}`}
                </Typography.Text>
              </li>
            ))}
          </ol>
        ) : null}
      </section>
    </section>
  );
}
