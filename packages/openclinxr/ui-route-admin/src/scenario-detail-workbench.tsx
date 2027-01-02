import { useExamRoom } from "./use-exam-room.js";
import { createContext, useContext, type ReactElement, useEffect, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { Alert, Button, Space, Spin, Tag, Typography } from "antd";
import { clinicalInitialVitalsText } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { AdminControlPlaneClient, AdminFacultyScenarioCase, AdminScenarioDetail, AdminScenarioPublicationReadiness } from "@ui-route-admin-lib/review-promotion";
import {
  countActorCommunicationProfiles,
  formatActorCommunicationProfileCoverage,
  formatPlainLabel,
  formatScenarioGovernanceNotice,
} from "@ui-route-admin-lib/review-promotion";
import {
  scenarioStatusColor,
} from "./scenario-bank-maturity-panel.js";
import { ReadinessMetric } from "@ui-route-admin-lib/env-queue";
import { appearanceFactsOf, assessPatientAppearance } from "@ui-route-admin-lib/new-case";
import { ScenarioReviewGatePanel } from "@ui-route-admin-lib/review-promotion";

export type FacultyCaseLoadError = {
  title: string;
  description?: string;
  forbidden: boolean;
  reason: string;
};

export type ScenarioDetailWorkbenchState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      detail: AdminScenarioDetail;
      facultyCase?: AdminFacultyScenarioCase;
      facultyCaseError?: FacultyCaseLoadError;
      publicationReadiness?: AdminScenarioPublicationReadiness;
    };

export interface ScenarioDetailWorkbenchContextState {
  state: ScenarioDetailWorkbenchState;
}

export interface ScenarioDetailWorkbenchContextActions {
  setState: React.Dispatch<React.SetStateAction<ScenarioDetailWorkbenchState>>;
}

export interface ScenarioDetailWorkbenchContextMeta {
  controlPlaneClient: AdminControlPlaneClient;
}

export type ScenarioDetailWorkbenchContextValue = {
  state: ScenarioDetailWorkbenchContextState;
  actions: ScenarioDetailWorkbenchContextActions;
  meta: ScenarioDetailWorkbenchContextMeta;
};

function createInitialState(): ScenarioDetailWorkbenchState {
  return { status: "loading" };
}

const ScenarioDetailWorkbenchContext = createContext<ScenarioDetailWorkbenchContextValue | null>(null);

export function useScenarioDetailWorkbenchContext(): ScenarioDetailWorkbenchContextValue {
  const context = useContext(ScenarioDetailWorkbenchContext);
  if (!context) {
    throw new Error("useScenarioDetailWorkbenchContext must be used within a ScenarioDetailWorkbenchProvider");
  }
  return context;
}

export function ScenarioDetailWorkbenchProvider({
  children,
  controlPlaneClient,
}: {
  children: React.ReactNode;
  controlPlaneClient: AdminControlPlaneClient;
}): ReactElement {
  const [state, setState] = useState<ScenarioDetailWorkbenchState>(createInitialState());

  const contextValue: ScenarioDetailWorkbenchContextValue = {
    state: { state },
    actions: { setState },
    meta: { controlPlaneClient },
  };

  return <ScenarioDetailWorkbenchContext.Provider value={contextValue}>{children}</ScenarioDetailWorkbenchContext.Provider>;
}

function formatAtSecond(atSecond: number): string {
  if (atSecond === 60) return "At 1 minute";
  if (atSecond % 60 === 0) return `At ${atSecond / 60} minutes`;
  return `At ${atSecond} seconds`;
}

const FACULTY_ONLY_MESSAGE = "Only faculty reviewers can read the full case.";
const FACULTY_UNREADABLE_REASON = "The full case could not be read, so decisions cannot be recorded.";

/** MVP8B: an API error code never reaches the person as-is; each known code
 * maps to one plain sentence, and anything unknown gets a plain fallback. */
const LIFECYCLE_ERROR_MESSAGES: readonly (readonly [string, string])[] = [
  ["scenario_version_already_exists", "That version number already exists. Start again and the next free number will be used."],
  ["scenario_version_retired", "This version is retired. Start a new version to change it."],
  ["invalid_lifecycle_transition", "This version cannot be changed in that way."],
  ["confirmation_required", "Confirm the action first, then try again."],
  ["authored_scenario_not_found", "This case version was not found."],
  ["invalid_version", "That version number is not valid."],
  ["authored_scenario_persistence_unavailable", "Saving is not available right now. Try again later."],
  ["invalid_scenario", "The case could not be saved as written."],
  ["faculty_role_required", "Only faculty can do this."],
];

/** Latest "submitted for review by <actor> at <time>" marker on the stored case, if any. */
function submittedForReviewLine(sourceIds: readonly string[]): string | null {
  let latest: { actor: string; at: string } | null = null;
  for (const sourceId of sourceIds) {
    const match = /^lifecycle_submit_for_review:(.+)@([^@]+)$/u.exec(sourceId);
    if (match?.[1] && match[2]) latest = { actor: match[1], at: match[2] };
  }
  return latest ? `Submitted for review by ${latest.actor} at ${latest.at}.` : null;
}

function lifecycleErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/\b403\b/u.test(message)) return "Only faculty can do this.";
  for (const [code, sentence] of LIFECYCLE_ERROR_MESSAGES) {
    if (message.includes(code)) return sentence;
  }
  return "That did not work. Try again.";
}

function isFacultyForbidden(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /403|forbidden|faculty_role_required/i.test(message);
}

function facultyCaseLoadError(error: unknown): FacultyCaseLoadError {
  if (isFacultyForbidden(error)) {
    return { title: FACULTY_ONLY_MESSAGE, forbidden: true, reason: FACULTY_ONLY_MESSAGE };
  }
  const detail = error instanceof Error ? error.message : undefined;
  return {
    title: "The full case could not be read",
    ...(detail === undefined ? {} : { description: detail }),
    forbidden: false,
    reason: FACULTY_UNREADABLE_REASON,
  };
}

function NotWrittenYet(): ReactElement {
  return <Typography.Text type="secondary">Not written yet</Typography.Text>;
}

function CaseFact({ label, children }: { label: string; children: React.ReactNode }): ReactElement {
  return (
    <div className="case-fact">
      <Typography.Text strong>{label}</Typography.Text>
      <div>{children}</div>
    </div>
  );
}

function StringListOrNotWritten({ items }: { items: readonly string[] }): ReactElement {
  if (items.length === 0) return <NotWrittenYet />;
  return (
    <ol className="compact-list">
      {items.map((item) => (
        <li key={item}>
          <Typography.Text>{item}</Typography.Text>
        </li>
      ))}
    </ol>
  );
}

export function ScenarioDetailWorkbenchUI({ xrBaseUrl }: { xrBaseUrl?: string | undefined } = {}): ReactElement {
  const {
    state: { state },
    actions: { setState },
    meta: { controlPlaneClient },
  } = useScenarioDetailWorkbenchContext();
  const wsUrl = useExamRoom(controlPlaneClient.getExamRoom);
  const { scenarioId = "" } = useParams();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const version = Number.parseInt(searchParams.get("version") ?? "1", 10);
  const [facultyReloadCount, setFacultyReloadCount] = useState(0);
  const [pendingLifecycleAction, setPendingLifecycleAction] = useState<"start_new_version" | "retire_version" | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lifecycleNotice, setLifecycleNotice] = useState<string | null>(null);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  const [submitPending, setSubmitPending] = useState(false);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submittedNotice, setSubmittedNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const requestedVersion = Number.isFinite(version) ? version : 1;
    // The complete case (opening words, hidden facts, rubric, schedule,
    // what happens when the student touches the patient) comes only from the faculty-gated query. If it does
    // not load — network error, refusal, null, or an identity that differs
    // from the detail payload — the page says so in "The case" and the
    // decision forms stay disabled. A reviewer must never approve content
    // the page did not load, and unread parts never read as unwritten.
    void (async () => {
      try {
        const detail = await controlPlaneClient.getScenarioDetail({ scenarioId, version: requestedVersion });
        let loadedFacultyCase: AdminFacultyScenarioCase | undefined;
        let loadError: FacultyCaseLoadError | undefined;
        if (typeof controlPlaneClient.getFacultyScenarioCase !== "function") {
          loadError = facultyCaseLoadError(new Error("FacultyScenarioCase is not available in this client"));
        } else {
          try {
            const facultyScenarioCase = await controlPlaneClient.getFacultyScenarioCase({ scenarioId, version: requestedVersion });
            if (facultyScenarioCase === null || facultyScenarioCase === undefined) {
              loadError = facultyCaseLoadError(new Error("FacultyScenarioCase returned no case"));
            } else if (
              detail.scenario !== null
              && detail.scenario !== undefined
              && facultyScenarioCase.authoredContentIdentity !== detail.scenario.authoredContentIdentity
            ) {
              loadError = {
                title: "The full case does not match this case",
                description: "The full case returned for this page has a different identity from the case on this page, so decisions cannot be recorded until it can be read again.",
                forbidden: false,
                reason: "The full case does not match this case, so decisions cannot be recorded.",
              };
            } else {
              loadedFacultyCase = facultyScenarioCase;
            }
          } catch (error: unknown) {
            loadError = facultyCaseLoadError(error);
          }
        }
        const fetchedPublicationReadiness = scenarioId === "ed_chest_pain_priority_v1"
          ? await controlPlaneClient.getEdChestPainPublicationReadiness({ targetUse: "local_formative", reviewerEvidence: [] }).catch(() => undefined)
          : undefined;
        if (active) {
          setState({
            status: "ready",
            detail,
            ...(loadedFacultyCase !== undefined ? { facultyCase: loadedFacultyCase } : {}),
            ...(loadError !== undefined ? { facultyCaseError: loadError } : {}),
            ...(fetchedPublicationReadiness ? { publicationReadiness: fetchedPublicationReadiness } : {}),
          });
        }
      } catch (error: unknown) {
        if (active) {
          setState({ status: "error", message: error instanceof Error ? error.message : "Unknown ScenarioDetail error" });
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [controlPlaneClient, scenarioId, version, setState, facultyReloadCount]);

  // A link from the guided flow lands here at the top of "The case" (#faculty-review).
  useEffect(() => {
    if (state.status === "ready" && location.hash === "#faculty-review") {
      document.getElementById("faculty-review")?.scrollIntoView({ block: "start" });
    }
  }, [state.status, location.hash]);

  if (state.status === "loading") {
    return (
      <section className="scenario-detail-workbench" aria-labelledby="scenario-detail-title">
        <Link to="/scenarios">Back to Scenario Bank</Link>
        <Typography.Title id="scenario-detail-title" level={3}>
          Scenario Detail
        </Typography.Title>
        <Spin />
      </section>
    );
  }

  if (state.status === "error") {
    return (
      <section className="scenario-detail-workbench" aria-labelledby="scenario-detail-title">
        <Link to="/scenarios">Back to Scenario Bank</Link>
        <Typography.Title id="scenario-detail-title" level={3}>
          Scenario Detail
        </Typography.Title>
        <Alert type="error" title="Scenario detail unavailable" description={state.message} showIcon />
      </section>
    );
  }

  const { scenario, assetReadiness } = state.detail;
  const publicationReadiness = state.publicationReadiness;
  const productionReadinessLadder = assetReadiness.productionReadinessLadder;
  // preparationStatus alone decides whether assets were prepared. A
  // prepared case whose ladder or blocker list is null has unreadable
  // readiness — neither "not prepared" nor "no blockers" — EXCEPT the
  // authored built case (P3): the server contract is "prepared" with
  // explicit null dev/production/ladder values (never fake readiness
  // numbers) exactly when a complete build verifies for this exact case,
  // and the faculty case names that build's identity. Shipped bank cases
  // carry non-null measured ladder values and no built identity, so they
  // never take the Built branch and keep their present wording.
  const assetsNotPrepared = assetReadiness.preparationStatus !== "prepared";
  const facultyBuiltBundleIdentity = state.facultyCase?.builtBundleIdentity ?? null;
  // Built needs the named build itself; "prepared" with every value null and
  // no named build is a real read failure and says so.
  const hasCompleteBuild =
    !assetsNotPrepared &&
    typeof facultyBuiltBundleIdentity === "string" &&
    facultyBuiltBundleIdentity.length > 0 &&
    assetReadiness.productionBlockedAssets == null;
  const notBuiltYet = assetsNotPrepared && state.facultyCase?.hasFactoryRecipe === true;
  const productionBlockersUnreadable = !assetsNotPrepared && !hasCompleteBuild && assetReadiness.productionBlockedAssets == null;
  const productionLadderUnreadable = !assetsNotPrepared && !hasCompleteBuild && productionReadinessLadder == null;
  const readinessCouldNotBeRead = productionBlockersUnreadable || productionLadderUnreadable;
  const blockedProductionAssetCount = productionReadinessLadder?.blockedAssetIds.length ?? 0;
  const productionLadderBlockerCount = productionReadinessLadder?.blockers.length ?? 0;
  const patientActor = scenario?.actors.find((actor) => actor.role === "patient");
  const facultyCase = state.facultyCase;
  const facultyCaseError = state.facultyCaseError;
  // Complete-case actors only when the faculty query actually answered.
  // When it did not, "The case" shows the load error instead of these.
  const caseActors = facultyCase?.actors;
  const casePatient = caseActors?.find((actor) => actor.role === "patient");
  const caseOthers = (caseActors ?? []).filter((actor) => actor.role !== "patient");
  const patientAge = casePatient?.age ?? undefined;
  const touchLines = (caseActors ?? []).flatMap((actor) =>
    actor.touchResponses.map((touch) => ({
      key: `${actor.actorId}:${touch.region}:${touch.traceTag}`,
      text: `${actor.role === "patient" ? "" : `${actor.displayName}: `}${formatPlainLabel(touch.region)} — “${touch.dialogueLine}”`,
    })),
  );
  const patientAppearancePhenotype = {
    age: casePatient?.age ?? undefined,
    gender_presentation: casePatient?.appearance?.genderPresentation ?? undefined,
    body_profile: casePatient?.appearance?.bodyProfile ?? undefined,
    build: casePatient?.appearance?.build ?? undefined,
    skin_tone: casePatient?.appearance?.skinTone ?? undefined,
    hair_color: casePatient?.appearance?.hairColor ?? undefined,
    hair_style: casePatient?.appearance?.hairStyle ?? undefined,
    height_cm: casePatient?.appearance?.heightCm ?? undefined,
    clothing_style: casePatient?.appearance?.clothingStyle ?? undefined,
    garmentLayers: casePatient?.appearance?.garmentLayers ?? undefined,
  } as Parameters<typeof appearanceFactsOf>[0];
  const patientAppearanceFacts = appearanceFactsOf(patientAppearancePhenotype).filter(
    (fact) => fact.value !== "Not described yet",
  );
  const patientAppearanceOpen = assessPatientAppearance(patientAppearancePhenotype).openAnswers;
  const patientSkinToneChosenAtRandom = casePatient?.appearance?.skinToneChosenAtRandom === true;
  const statusLabel = (scenario?.status ?? "").toLowerCase().replaceAll("_", " ");
  const clinicalVitalsText = clinicalInitialVitalsText(facultyCase?.clinical?.initialVitals);

  if (!scenario) {
    return (
      <section className="scenario-detail-workbench" aria-labelledby="scenario-detail-title">
        <Link to="/scenarios">Back to Scenario Bank</Link>
        <Typography.Title id="scenario-detail-title" level={3}>
          Scenario Detail
        </Typography.Title>
        <Alert type="warning" title="Scenario not found" description={`${scenarioId} v${Number.isFinite(version) ? version : 1}`} showIcon />
      </section>
    );
  }

  return (
    <section className="scenario-detail-workbench" aria-label="Scenario detail governance">
      <div className="workbench-title-row">
        <div>
          <Link to="/scenarios">Back to Scenario Bank</Link>
          <Typography.Text className="eyebrow" style={{ display: "block", marginTop: 8 }}>
            Faculty review
          </Typography.Text>
          <Typography.Title id="scenario-detail-title" level={3}>
            {scenario.title}
          </Typography.Title>
          <Typography.Text type="secondary">{`${scenario.scenarioId} v${scenario.version}`}</Typography.Text>
        </div>
        <Space wrap>
          <Tag color={scenarioStatusColor(scenario.status)}>{scenario.status.toLowerCase().replaceAll("_", " ")}</Tag>
          {hasCompleteBuild ? (
            <Tag color="green">Built</Tag>
          ) : assetsNotPrepared ? (
            <Tag color="gold">{notBuiltYet ? "Not built yet" : "Assets not prepared yet"}</Tag>
          ) : (
            <>
              {assetReadiness.devReady == null ? null : (
                <Tag color={assetReadiness.devReady ? "green" : "red"}>{assetReadiness.devReady ? "Dev-ready assets" : "Assets not dev-ready"}</Tag>
              )}
              <Tag color={assetReadiness.productionReady ? "green" : "gold"}>
                {assetReadiness.productionReady == null
                  ? "Readiness could not be read"
                  : assetReadiness.productionReady ? "Production ready" : "Production blocked"}
              </Tag>
            </>
          )}
        </Space>
      </div>

      <section className="workbench-panel case-for-review" id="faculty-review" aria-label="The case">
        <Typography.Title level={4}>The case</Typography.Title>
        <Typography.Paragraph>
          {`Patient: ${patientActor?.displayName ?? "not named yet"}${patientActor?.demeanor ? `, ${patientActor.demeanor}` : ""}. `}
          {`Room: ${scenario.environment?.name ?? "not chosen yet"}. `}
          {`Status: ${statusLabel}, version ${scenario.version}.`}
        </Typography.Paragraph>

        {facultyCaseError !== undefined ? (
          <>
            <Alert
              type="error"
              title={facultyCaseError.title}
              {...(facultyCaseError.description === undefined ? {} : { description: facultyCaseError.description })}
              showIcon
            />
            <Button onClick={() => setFacultyReloadCount((count) => count + 1)}>Try again</Button>
          </>
        ) : null}

        {facultyCaseError === undefined ? (
        <div className="case-facts">
          <CaseFact label="Learning objectives">
            <StringListOrNotWritten items={scenario.clinicalObjectives} />
          </CaseFact>

          <CaseFact label="Patient">
            {casePatient ? (
              <Typography.Text>
                {`${casePatient.displayName}${patientAge !== undefined ? `, age ${patientAge}` : ", age not given"}${casePatient.demeanor ? ` — ${casePatient.demeanor}` : ""}`}
              </Typography.Text>
            ) : (
              <NotWrittenYet />
            )}
          </CaseFact>

          <CaseFact label="What the patient looks like">
            {casePatient ? (
              <>
                {patientAppearanceFacts.length > 0 ? (
                  <ol className="compact-list">
                    {patientAppearanceFacts.map((fact) => (
                      <li key={fact.label}>
                        <Typography.Text>{`${fact.label}: ${fact.value}`}</Typography.Text>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <NotWrittenYet />
                )}
                {patientAppearanceOpen.length > 0 ? (
                  <Typography.Text type="secondary" style={{ display: "block" }}>
                    {`Still open: ${patientAppearanceOpen.join(", ")}.`}
                  </Typography.Text>
                ) : null}
                {patientSkinToneChosenAtRandom ? (
                  <Typography.Text type="secondary" style={{ display: "block" }}>
                    Skin tone chosen at random.
                  </Typography.Text>
                ) : null}
              </>
            ) : (
              <NotWrittenYet />
            )}
          </CaseFact>

          <CaseFact label="Patient's first words">
            {casePatient?.openingUtterance ? (
              <Typography.Text>{`“${casePatient.openingUtterance}”`}</Typography.Text>
            ) : (
              <NotWrittenYet />
            )}
          </CaseFact>

          <CaseFact label="Facts the patient tells only when asked (not shown to learners)">
            <StringListOrNotWritten items={casePatient?.hiddenFacts ?? []} />
          </CaseFact>

          {facultyCase?.dialogue && (
            <CaseFact label="Room dialogue">
              <StringListOrNotWritten items={facultyCase.dialogue.seeds.map(seed => {
                const actor = caseActors?.find(entry => entry.actorId === seed.actorId);
                return `${actor?.displayName ?? seed.actorId} · ${seed.utterancePhrases.join(" / ")} → ${seed.caption}`;
              })} />
              {facultyCase.dialogue.utteranceFallback && (
                <Typography.Text>No match → {facultyCase.dialogue.utteranceFallback.line}</Typography.Text>
              )}
            </CaseFact>
          )}

          <CaseFact label="History">
            <StringListOrNotWritten items={facultyCase?.clinical?.history ?? []} />
          </CaseFact>

          <CaseFact label="Medicines">
            <StringListOrNotWritten items={facultyCase?.clinical?.medications ?? []} />
          </CaseFact>

          <CaseFact label="Allergies">
            <StringListOrNotWritten items={facultyCase?.clinical?.allergies ?? []} />
          </CaseFact>

          <CaseFact label="First vital signs">
            {clinicalVitalsText ? (
              <Typography.Text>{clinicalVitalsText}</Typography.Text>
            ) : (
              <NotWrittenYet />
            )}
          </CaseFact>

          <CaseFact label="Examination findings">
            <StringListOrNotWritten items={facultyCase?.clinical?.examination ?? []} />
          </CaseFact>

          <CaseFact label="Test results">
            <StringListOrNotWritten items={facultyCase?.clinical?.investigations ?? []} />
          </CaseFact>

          <CaseFact label="Diagnosis (nobody in the case can say it)">
            <StringListOrNotWritten items={facultyCase?.clinical?.diagnosis ?? []} />
          </CaseFact>

          <CaseFact label="Other people in the case">
            {caseOthers.length === 0 ? (
              <NotWrittenYet />
            ) : (
              <ol className="compact-list">
                {caseOthers.map((actor) => (
                  <li key={actor.actorId}>
                    <Typography.Text strong>{`${actor.displayName} (${actor.role})`}</Typography.Text>
                    <div>
                      {actor.demeanor ? (
                        <Typography.Text type="secondary">{actor.demeanor}</Typography.Text>
                      ) : (
                        <NotWrittenYet />
                      )}
                    </div>
                    <Typography.Text type="secondary" style={{ display: "block" }}>
                      Facts they tell only when asked (not shown to learners)
                    </Typography.Text>
                    <StringListOrNotWritten items={actor.hiddenFacts} />
                  </li>
                ))}
              </ol>
            )}
          </CaseFact>

          <CaseFact label="Equipment">
            <StringListOrNotWritten items={facultyCase?.equipment ?? scenario.equipment} />
          </CaseFact>

          <CaseFact label="What is assessed">
            <StringListOrNotWritten items={(facultyCase?.reviewRubric ?? []).map((row) => row.label)} />
          </CaseFact>

          <CaseFact label="Timed events">
            {(facultyCase?.eventSchedule ?? []).length === 0 ? (
              <NotWrittenYet />
            ) : (
              <ol className="compact-list">
                {(facultyCase?.eventSchedule ?? []).map((event) => {
                  const actor = caseActors?.find((candidate) => candidate.actorId === event.actorId);
                  return (
                    <li key={event.eventId}>
                      <Typography.Text>{`${formatAtSecond(event.atSecond)}: ${formatPlainLabel(event.tag)}${actor ? ` (${actor.displayName})` : ""}`}</Typography.Text>
                    </li>
                  );
                })}
              </ol>
            )}
          </CaseFact>

          <CaseFact label="What happens when the student touches the patient">
            {touchLines.length === 0 ? (
              <NotWrittenYet />
            ) : (
              <ol className="compact-list">
                {touchLines.map((line) => (
                  <li key={line.key}>
                    <Typography.Text>{line.text}</Typography.Text>
                  </li>
                ))}
              </ol>
            )}
          </CaseFact>
        </div>
        ) : null}

        {hasCompleteBuild ? (
          <Typography.Paragraph>The patient and room for this case are built.</Typography.Paragraph>
        ) : null}
        {assetsNotPrepared ? (
          <Typography.Paragraph>
            The patient&apos;s appearance has not been prepared yet, and the room has not been prepared yet.
            Preparing them is separate work for the team later. It does not stop you reviewing the case content
            now.
          </Typography.Paragraph>
        ) : null}
        {readinessCouldNotBeRead ? (
          <Typography.Paragraph>Readiness could not be read.</Typography.Paragraph>
        ) : null}
        {facultyCaseError !== undefined ? (
          <Typography.Paragraph>{facultyCaseError.reason}</Typography.Paragraph>
        ) : (
          <Typography.Paragraph>
            What you should do: read the case, then record the four decisions below (clinical, psychometric, legal,
            simulation QA). Your decision binds to this exact saved version; if the case is
            edited afterwards, a decision recorded for the earlier version no longer counts for the edited case.
          </Typography.Paragraph>
        )}
        <Typography.Paragraph>
          <Link to={`/recipe/${scenario.scenarioId}/check`}>Check the recipe</Link>
        </Typography.Paragraph>
      </section>

      <Alert
        type="info"
        title="Formative practice only"
        description={`${formatScenarioGovernanceNotice(scenario)} Not for grading.`}
        showIcon
      />

      {scenario.status === "DRAFT" ? (
        <section className="workbench-panel" aria-label="Submit case for review">
          <Typography.Title level={4}>Submit for review</Typography.Title>
          <Typography.Paragraph>
            Submitting records who submitted this draft and when, so reviewers can see it is ready. It does not
            approve the case: the four decisions below still decide it.
          </Typography.Paragraph>
          {submittedNotice !== null ? (
            <Typography.Paragraph>{submittedNotice}</Typography.Paragraph>
          ) : submittedForReviewLine(scenario.governance?.sourceIds ?? []) !== null ? (
            <Typography.Paragraph>{submittedForReviewLine(scenario.governance?.sourceIds ?? [])}</Typography.Paragraph>
          ) : null}
          {submitPending ? (
            <Space wrap>
              <Typography.Text>Submit version {scenario.version} for review?</Typography.Text>
              <Button
                type="primary"
                loading={submitBusy}
                onClick={() => {
                  if (typeof controlPlaneClient.submitScenarioForReview !== "function") {
                    setLifecycleError("Submitting for review is not available in this client.");
                    return;
                  }
                  setSubmitBusy(true);
                  setLifecycleError(null);
                  void controlPlaneClient
                    .submitScenarioForReview({ scenarioId: scenario.scenarioId, version: scenario.version })
                    .then((result) => {
                      const submitted = result as { recordedBy: string; recordedAt: string };
                      setSubmittedNotice(
                        `Submitted for review by ${submitted.recordedBy} at ${submitted.recordedAt}. Nothing is approved by submitting; the four decisions below still decide it.`,
                      );
                      setSubmitPending(false);
                    })
                    .catch((error: unknown) => {
                      setLifecycleError(lifecycleErrorMessage(error));
                    })
                    .finally(() => setSubmitBusy(false));
                }}
              >
                Confirm submit for review
              </Button>
              <Button onClick={() => setSubmitPending(false)}>Cancel</Button>
            </Space>
          ) : (
            <Button
              onClick={() => {
                setLifecycleError(null);
                setSubmitPending(true);
              }}
            >
              Submit for review
            </Button>
          )}
        </section>
      ) : null}

      <ScenarioReviewGatePanel
        scenario={scenario}
        clinicalPediatricianRequired={(caseActors ?? []).some((actor) => actor.age !== null && actor.age < 18)}
        assetsNotPrepared={assetsNotPrepared}
        builtBundleLine={facultyCase === undefined ? undefined : facultyCase.builtBundleIdentity ? `Build being approved: ${facultyCase.builtBundleIdentity}` : "No complete build is built for this case yet, so approving now records only the case text and learners cannot play it."}
        xrBaseUrl={xrBaseUrl} wsUrl={wsUrl}
        {...(facultyCaseError !== undefined ? { decisionFormsDisabledReason: facultyCaseError.reason } : {})}
        submitScenarioReview={(input) => controlPlaneClient.submitScenarioReview(input)}
        listScenarioReviewDecisions={(input) => controlPlaneClient.listScenarioReviewDecisions(input)}
        onScenarioUpdated={(nextScenario) => {
          setState((currentState) =>
            currentState.status === "ready"
              ? { ...currentState, detail: { ...currentState.detail, scenario: nextScenario } }
              : currentState
          );
        }}
      />

      {scenario.status === "APPROVED" || scenario.status === "ARCHIVED" ? (
        <section className="workbench-panel" aria-label={scenario.status === "ARCHIVED" ? "Retired case actions" : "Approved case actions"}>
          <Typography.Title level={4}>{scenario.status === "ARCHIVED" ? "Retired case" : "Approved case"}</Typography.Title>
          <Typography.Paragraph>
            {scenario.status === "ARCHIVED"
              ? "This version is retired, so it is out of the lists for new exams; exams already taken and their records still open. Starting a new version makes the next free version a draft you can edit; this retired version stays as it is."
              : "This version is approved. Starting a new version makes the next version a draft you can edit; this approved version stays as it is and stays playable. Retiring takes this version and every earlier version out of the lists for new exams; exams already taken and their records still open."}
          </Typography.Paragraph>
          {pendingLifecycleAction !== null ? (
            <Space wrap>
              <Typography.Text>
                {pendingLifecycleAction === "start_new_version"
                  ? scenario.status === "ARCHIVED"
                    ? "Start a new draft version from this retired version?"
                    : "Start a new draft version from this approved version?"
                  : `Retire version ${scenario.version} and every earlier version? The case will no longer be offered for new exams.`}
              </Typography.Text>
              <Button
                type="primary"
                danger={pendingLifecycleAction === "retire_version"}
                loading={lifecycleBusy}
                onClick={() => {
                  const action = pendingLifecycleAction;
                  const method =
                    action === "start_new_version"
                      ? controlPlaneClient.startNewScenarioVersion
                      : controlPlaneClient.retireScenarioVersion;
                  if (typeof method !== "function") {
                    setLifecycleError(
                      action === "start_new_version"
                        ? "Starting a new version is not available in this client."
                        : "Retiring is not available in this client.",
                    );
                    return;
                  }
                  setLifecycleBusy(true);
                  setLifecycleError(null);
                  void method({ scenarioId: scenario.scenarioId, version: scenario.version })
                    .then((result) => {
                      if (action === "start_new_version") {
                        const started = result as { version: number; parentVersion: number; recordedBy: string; recordedAt: string };
                        setLifecycleNotice(
                          `Started version ${started.version} as a new draft from version ${started.parentVersion}. ` +
                            (scenario.status === "ARCHIVED"
                              ? `This retired version stays as it is. Recorded by ${started.recordedBy} at ${started.recordedAt}.`
                              : `This approved version stays as it is. Recorded by ${started.recordedBy} at ${started.recordedAt}.`),
                        );
                      } else {
                        const retired = result as { alsoRetired?: number[]; recordedBy: string; recordedAt: string };
                        const alsoRetired = Array.isArray(retired.alsoRetired) ? retired.alsoRetired : [];
                        setLifecycleNotice(
                          (alsoRetired.length > 0
                            ? `Retired version ${scenario.version} and every earlier version (version ${alsoRetired.join(", ")}). The case will no longer be offered for new exams. `
                            : `Retired version ${scenario.version}. It is out of the lists for new exams; `) +
                            `exams already taken and their records still open. Recorded by ${retired.recordedBy} at ${retired.recordedAt}.`,
                        );
                        setState((currentState) =>
                          currentState.status === "ready" && currentState.detail.scenario !== null
                            ? { ...currentState, detail: { ...currentState.detail, scenario: { ...currentState.detail.scenario, status: "ARCHIVED" } } }
                            : currentState,
                        );
                      }
                      setPendingLifecycleAction(null);
                    })
                    .catch((error: unknown) => {
                      setLifecycleError(lifecycleErrorMessage(error));
                    })
                    .finally(() => setLifecycleBusy(false));
                }}
              >
                {pendingLifecycleAction === "start_new_version" ? "Confirm start new version" : "Confirm retire"}
              </Button>
              <Button onClick={() => setPendingLifecycleAction(null)}>Cancel</Button>
            </Space>
          ) : (
            <Space wrap>
              <Button
                onClick={() => {
                  setLifecycleError(null);
                  setPendingLifecycleAction("start_new_version");
                }}
              >
                Start a new version
              </Button>
              {scenario.status === "APPROVED" ? (
                <Button
                  danger
                  onClick={() => {
                    setLifecycleError(null);
                    setPendingLifecycleAction("retire_version");
                  }}
                >
                  Retire this version
                </Button>
              ) : null}
            </Space>
          )}
        </section>
      ) : null}
      {lifecycleNotice !== null ? <Alert type="success" title={lifecycleNotice} showIcon /> : null}
      {lifecycleError !== null ? <Alert type="error" title={lifecycleError} showIcon /> : null}

      <details className="workbench-panel technical-details">
        <summary>Technical details</summary>

      <div className="readiness-strip scenario-bank-strip">
        <ReadinessMetric label={`${scenario.clinicalObjectives.length} objectives`} detail={`${scenario.requiredTraceTags.length} required trace tags`} />
        <ReadinessMetric label={`${scenario.actors.length} ${scenario.actors.length === 1 ? "actor" : "actors"}`} detail={`${countActorCommunicationProfiles(scenario.actors)} behavior profiles`} />
        <ReadinessMetric
          label={`${scenario.assetNeeds.length} asset needs`}
          detail={
            hasCompleteBuild
              ? "patient and room built"
              : assetsNotPrepared
                ? notBuiltYet ? "not built yet" : "assets not prepared yet"
                : productionBlockersUnreadable
                  ? "Readiness could not be read"
                  : `${assetReadiness.productionBlockedAssets?.length ?? 0} production blockers`
          }
        />
        <ReadinessMetric
          label={hasCompleteBuild ? "Built" : assetsNotPrepared ? (notBuiltYet ? "Not built yet" : "Assets not prepared yet") : productionLadderUnreadable ? "Readiness could not be read" : `${productionReadinessLadder?.assetCount ?? 0} release-ladder assets`}
          detail={hasCompleteBuild ? "patient and room built" : assetsNotPrepared ? (notBuiltYet ? "patient and room not built yet" : "patient and room not prepared yet") : productionLadderUnreadable ? "Readiness could not be read" : `${blockedProductionAssetCount} blocked for release`}
        />
        <ReadinessMetric label={scenario.environment?.name ?? "Environment pending"} detail={`${scenario.equipment.length} equipment items`} />
      </div>

      <div className="scenario-detail-grid">
        <section className="workbench-panel" aria-label="Scenario environment">
          <Typography.Title level={4}>Environment</Typography.Title>
          <Typography.Text strong>{scenario.environment?.name ?? "Environment pending"}</Typography.Text>
          <Typography.Paragraph>{scenario.environment?.description ?? "No environment description supplied."}</Typography.Paragraph>
          <Typography.Text type="secondary">{scenario.environment?.environmentId ?? "missing environment ID"}</Typography.Text>
        </section>

        <section className="workbench-panel" aria-label="Scenario equipment">
          <Typography.Title level={4}>Equipment</Typography.Title>
          <ol className="compact-list">
            {scenario.equipment.map((item) => (
              <li key={item}>
                <Typography.Text>{item}</Typography.Text>
              </li>
            ))}
          </ol>
        </section>

        <section className="workbench-panel" aria-label="Scenario actors">
          <Typography.Title level={4}>Actors</Typography.Title>
          <ol className="compact-list">
            {scenario.actors.map((actor) => (
              <li key={actor.actorId}>
                <Typography.Text>{actor.displayName}</Typography.Text>
                <Typography.Text type="secondary">{`${actor.role}${actor.demeanor ? `, ${actor.demeanor}` : ""}`}</Typography.Text>
              </li>
            ))}
          </ol>
        </section>

        <section className="workbench-panel" aria-label="Scenario behavior profiles">
          <Typography.Title level={4}>Behavior Profile Review</Typography.Title>
          <Typography.Paragraph>{formatActorCommunicationProfileCoverage(scenario.actors)}</Typography.Paragraph>
          <Typography.Paragraph type="secondary">
            Supports faculty review of synthetic actor behavior; scenario status and score-use decisions still control learner use.
          </Typography.Paragraph>
          <ol className="compact-list">
            {scenario.actors.map((actor) => (
              <li key={actor.actorId}>
                <Typography.Text>{actor.displayName}</Typography.Text>
                <Typography.Text type="secondary">
                  {actor.communicationProfile
                    ? `${actor.communicationProfile.style} / ${actor.communicationProfile.baselineMood.join(", ")}`
                    : "Behavior profile not exposed by the admin API."}
                </Typography.Text>
              </li>
            ))}
          </ol>
        </section>

        {publicationReadiness ? (
          <section className="workbench-panel" aria-label="Publication blocker visibility">
            <Typography.Title level={4}>Publication Blocker Visibility</Typography.Title>
            <Typography.Paragraph type="secondary">
              This read-only posture explains scenario publication blockers for operator review; it is not Quest readiness, clinical validity, scoring validity, or production release evidence.
            </Typography.Paragraph>
            <div className="tag-row">
              <Tag color="cyan">{`target use: ${publicationReadiness.targetUse}`}</Tag>
              <Tag color="gold">{publicationReadiness.blockerVisibility.claimBoundary}</Tag>
              <Tag color={publicationReadiness.blockerVisibility.humanReviewRequired ? "gold" : "blue"}>
                {publicationReadiness.blockerVisibility.humanReviewRequired ? "human review required" : "operator review clear"}
              </Tag>
              <Tag color="blue">{publicationReadiness.blockerVisibility.recommendedNextAction}</Tag>
            </div>
            <Typography.Text type="secondary">{`Gate statuses: ${publicationReadiness.gateResults.map((gate) => `${formatPlainLabel(gate.gate)}: ${gate.status}`).join(", ")}`}</Typography.Text>
            <Typography.Text type="secondary">{`Missing reviewer roles: ${publicationReadiness.missingReviewerRoles.join(", ") || "none"}`}</Typography.Text>
            <Typography.Text type="secondary">{`Blocker IDs: ${publicationReadiness.blockerVisibility.blockerIds.join(", ") || "none"}`}</Typography.Text>
            <Typography.Text type="secondary">{`Warning IDs: ${publicationReadiness.blockerVisibility.warningIds.join(", ") || "none"}`}</Typography.Text>
          </section>
        ) : null}

        <section className="workbench-panel" aria-label="Scenario asset needs">
          <Typography.Title level={4}>Asset Needs</Typography.Title>
          <ol className="compact-list">
            {scenario.assetNeeds.map((asset) => (
              <li key={asset.assetId}>
                <Typography.Text>{asset.assetId}</Typography.Text>
                <Typography.Text type="secondary">{`${asset.assetType} / ${asset.licenseStatus}`}</Typography.Text>
              </li>
            ))}
          </ol>
        </section>

        <section className="workbench-panel" aria-label="Scenario production blockers">
          <Typography.Title level={4}>Production Blockers</Typography.Title>
          {hasCompleteBuild ? (
            <>
              <Typography.Paragraph>The patient and room for this case are built.</Typography.Paragraph>
              <Typography.Paragraph type="secondary">
                No production blockers are recorded for a built case; the production readiness ladder is not
                measured for it.
              </Typography.Paragraph>
            </>
          ) : assetsNotPrepared ? (
            <>
              <Typography.Paragraph>The patient&apos;s appearance has not been prepared yet.</Typography.Paragraph>
              <Typography.Paragraph>The room has not been prepared yet.</Typography.Paragraph>
              <Typography.Paragraph type="secondary">
                No assets were prepared for this case, so there is no measured list of production blockers to
                show. This does not block faculty review of the case content.
              </Typography.Paragraph>
            </>
          ) : productionBlockersUnreadable ? (
            <Typography.Paragraph>Readiness could not be read.</Typography.Paragraph>
          ) : (assetReadiness.productionBlockedAssets?.length ?? 0) === 0 ? (
            <Typography.Paragraph className="empty-panel-note">No production blockers recorded.</Typography.Paragraph>
          ) : (
            <ol className="compact-list">
              {(assetReadiness.productionBlockedAssets ?? []).map((asset) => (
                <li key={asset.assetId}>
                  <Typography.Text>{asset.assetId}</Typography.Text>
                  <Typography.Text type="secondary">{asset.blockers.join(", ")}</Typography.Text>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="workbench-panel" aria-label="Scenario production readiness ladder">
          <Typography.Title level={4}>Production Readiness Ladder</Typography.Title>
          {hasCompleteBuild ? (
            <>
              <Typography.Paragraph>The patient and room for this case are built.</Typography.Paragraph>
              <Typography.Paragraph type="secondary">
                There is no production readiness ladder recorded for a built case.
              </Typography.Paragraph>
            </>
          ) : assetsNotPrepared ? (
            <>
              <Typography.Paragraph>{notBuiltYet ? "Not built yet." : "Assets not prepared yet."}</Typography.Paragraph>
              <Typography.Paragraph type="secondary">
                The patient&apos;s appearance and the room still need to be prepared for this case. Until then
                there is no production readiness ladder to report.
              </Typography.Paragraph>
            </>
          ) : productionLadderUnreadable || !productionReadinessLadder ? (
            <Typography.Paragraph>Readiness could not be read.</Typography.Paragraph>
          ) : (
            <>
          <Typography.Paragraph>{`${productionReadinessLadder.assetCount} station assets in ladder; ${productionLadderBlockerCount} evidence blockers remain.`}</Typography.Paragraph>
          <Typography.Paragraph type="secondary">
            Release-ladder evidence supports faculty/operator review only; it does not establish Quest runtime readiness or learner launch.
          </Typography.Paragraph>
          <div className="tag-row">
            <Tag color={productionReadinessLadder.productionReady ? "green" : "gold"}>
              {productionReadinessLadder.productionReady ? "release ready" : "release blocked"}
            </Tag>
            <Tag color={productionReadinessLadder.stationBudget.blockers.length === 0 ? "green" : "red"}>
              {productionReadinessLadder.stationBudget.blockers.length === 0 ? "station measurements complete" : "station measurements incomplete"}
            </Tag>
          </div>
          <ol className="compact-list">
            {productionReadinessLadder.assetLadders.map((assetLadder) => {
              const completeStepCount = assetLadder.steps.filter((step) => step.status === "complete").length;
              return (
                <li key={assetLadder.assetId}>
                  <Typography.Text>{assetLadder.assetId}</Typography.Text>
                  <Typography.Text type="secondary">{`${completeStepCount} of ${assetLadder.steps.length} release steps complete`}</Typography.Text>
                  {assetLadder.blockers.length > 0 ? <Typography.Text type="secondary">{assetLadder.blockers.join(", ")}</Typography.Text> : null}
                </li>
              );
            })}
          </ol>
            </>
          )}
        </section>
      </div>
      </details>
    </section>
  );
}