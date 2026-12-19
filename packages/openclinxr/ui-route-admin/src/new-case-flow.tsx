import { ENVIRONMENT_SHELL_DESCRIPTORS } from "@openclinxr/asset-registry";
import {
  buildDynamicEncounterFactoryPlanningProjection,
  createLearnerScenarioView,
} from "@openclinxr/scenario-fixtures";
import type { Scenario } from "@openclinxr/shared-schemas";
import { Alert, Button, Card, Input, InputNumber, Modal, Select, Space, Steps, Typography } from "antd";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { scenarioToFormValues, validateScenarioDraft } from "./case-authoring-model.js";
import { extractScenario, extractScenarioList } from "./case-authoring-io.js";
import type { CaseAuthoringApiClient } from "./case-authoring-workbench.js";
import {
  buildNewCaseScenario,
  generateNewCaseScenarioId,
  listMissingNewCaseRequirements,
  NEW_CASE_PLACEHOLDER_PATIENT_NAME,
  NEW_CASE_PLACEHOLDER_TITLE,
  type NewCaseAnswers,
} from "./new-case-model.js";

/**
 * Guided new-case flow: three plain steps in front of the advanced editor.
 * Answers live in one state object, so going back and forth never loses an
 * entry. The case identity is minted once for the life of this flow and kept
 * across rebuilds, so saving twice still saves the same case.
 */
export type NewCaseFlowProps = {
  /** Server client for save/list/load; supplied by the app shell. */
  apiClient?: CaseAuthoringApiClient;
  /** Optional case to start from (for example a resumed draft). */
  initialScenario?: Scenario;
};

type FlowAnswers = {
  title: string;
  objectives: string[];
  environmentId: string | undefined;
  patientName: string;
  age: number | undefined;
  demeanor: string;
  openingSentence: string;
  hiddenFacts: string[];
  equipment: string[];
};

type MissingField = { label: string; step: number; fieldId: string };

const MISSING_FIELDS: Readonly<Record<string, MissingField>> = {
  "Add a case title": { label: "Add a case title", step: 0, fieldId: "new-case-title" },
  "Add at least one objective": { label: "Add at least one learning objective", step: 0, fieldId: "new-case-objectives" },
  "Choose a registered room for this case": { label: "Choose a room for this case", step: 0, fieldId: "new-case-room" },
  "Add the patient's name": { label: "Add the patient's name", step: 1, fieldId: "new-case-patient-name" },
  "Write the patient's first sentence": {
    label: "Write the patient's first sentence",
    step: 1,
    fieldId: "new-case-opening-sentence",
  },
  "Add a unique case ID": { label: "Add a case title", step: 0, fieldId: "new-case-title" },
};

/** Plain wording for the preparation checks that come back from the factory planning view. */
const PLAIN_STILL_NEEDED: Readonly<Record<string, string>> = {
  multi_actor_metadata_missing: "Add the other people who should be in the room, such as a nurse or a family member.",
  dialogue_seed_metadata_missing:
    "Write what the patient says next, and how the case responds to the learner's questions.",
  traceability_metadata_incomplete: "Check that the patient's opening is covered in the marking guide.",
  environment_metadata_missing: "Choose a room for this case.",
  equipment_metadata_missing: "Add the equipment that should be in the room.",
  character_asset_need_missing: "The patient's appearance still needs to be prepared.",
  environment_asset_need_missing: "The room still needs to be prepared.",
};

const roomOptions = Object.values(ENVIRONMENT_SHELL_DESCRIPTORS).map((descriptor) => ({
  value: descriptor.environmentId,
  label: descriptor.displayName,
}));

function roomFactLine(environmentId: string | undefined): string | null {
  if (!environmentId) {
    return null;
  }
  const descriptor = ENVIRONMENT_SHELL_DESCRIPTORS[environmentId];
  if (!descriptor) {
    return null;
  }
  return `${descriptor.displayName} — ${descriptor.roomWidthMeters} m wide by ${descriptor.roomDepthMeters} m deep`;
}

function blankAnswers(): FlowAnswers {
  return {
    title: "",
    objectives: [""],
    environmentId: undefined,
    patientName: "",
    age: undefined,
    demeanor: "",
    openingSentence: "",
    hiddenFacts: [""],
    equipment: [],
  };
}

function answersFromScenario(scenario: Scenario): FlowAnswers {
  const values = scenarioToFormValues(scenario);
  const patient = values.actors[0];
  const patientName = patient?.displayName ?? "";
  return {
    title: values.title === NEW_CASE_PLACEHOLDER_TITLE ? "" : values.title,
    objectives: values.clinicalObjectives.length > 0 ? [...values.clinicalObjectives] : [""],
    environmentId: values.environmentId,
    patientName: patientName === NEW_CASE_PLACEHOLDER_PATIENT_NAME ? "" : patientName,
    age: patient?.phenotype?.age,
    demeanor: patient?.demeanor ?? "",
    openingSentence: patient?.openingUtterance ?? "",
    hiddenFacts: patient?.hiddenFacts && patient.hiddenFacts.length > 0 ? [...patient.hiddenFacts] : [""],
    equipment: [...values.equipment],
  };
}

function toNewCaseAnswers(answers: FlowAnswers): NewCaseAnswers {
  return {
    title: answers.title,
    clinicalObjectives: answers.objectives,
    ...(answers.environmentId ? { environmentId: answers.environmentId } : {}),
    patientName: answers.patientName,
    ...(typeof answers.age === "number" ? { age: answers.age } : {}),
    demeanor: answers.demeanor,
    openingSentence: answers.openingSentence,
    hiddenFacts: answers.hiddenFacts,
    equipment: answers.equipment,
  };
}

type DraftEntry = { scenarioId: string; version: number; label: string };

/** Latest version per case only: keep the highest version seen for each id. */
function draftEntriesFrom(raw: unknown): DraftEntry[] {
  const byId = new Map<string, DraftEntry>();
  for (const entry of extractScenarioList(raw)) {
    const label =
      entry.title && entry.title.trim().length > 0 ? entry.title : `Untitled case, version ${entry.version}`;
    const current = byId.get(entry.scenarioId);
    if (!current || entry.version >= current.version) {
      byId.set(entry.scenarioId, { scenarioId: entry.scenarioId, version: entry.version, label });
    }
  }
  return [...byId.values()];
}

export function NewCaseFlow({ apiClient, initialScenario }: NewCaseFlowProps): ReactElement {
  const navigate = useNavigate();
  const [answers, setAnswers] = useState<FlowAnswers>(() =>
    initialScenario ? answersFromScenario(initialScenario) : blankAnswers(),
  );
  const [scenarioId, setScenarioId] = useState<string>(() =>
    initialScenario ? initialScenario.scenarioId : generateNewCaseScenarioId(""),
  );
  const baselineRef = useRef<FlowAnswers>(answers);
  const [step, setStep] = useState(0);
  const [attempted, setAttempted] = useState<boolean[]>([false, false, false]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedScenario, setSavedScenario] = useState<Scenario | null>(null);
  const [drafts, setDrafts] = useState<DraftEntry[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [openDraftId, setOpenDraftId] = useState<string | undefined>(undefined);
  const [pendingLeave, setPendingLeave] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  const dirty = useMemo(
    () => JSON.stringify(answers) !== JSON.stringify(baselineRef.current),
    [answers],
  );

  const previousStepRef = useRef(0);
  useEffect(() => {
    if (previousStepRef.current === step) {
      return;
    }
    previousStepRef.current = step;
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  // Warn on tab close/reload while entries are unsaved.
  useEffect(() => {
    if (!dirty) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // Warn before in-app navigation to another page while entries are unsaved.
  useEffect(() => {
    if (!dirty) {
      return;
    }
    const intercept = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) {
        return;
      }
      const href = anchor.getAttribute("href") ?? "";
      if (href.length === 0 || href.startsWith("#")) {
        return;
      }
      let url: URL;
      try {
        url = new URL(anchor.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setPendingLeave(`${url.pathname}${url.search}${url.hash}`);
    };
    document.addEventListener("click", intercept, true);
    return () => document.removeEventListener("click", intercept, true);
  }, [dirty]);

  useEffect(() => {
    if (!apiClient) {
      return;
    }
    let active = true;
    setDraftsLoading(true);
    apiClient
      .listAuthoredScenarios()
      .then((raw) => {
        if (!active) {
          return;
        }
        setDrafts(draftEntriesFrom(raw));
      })
      .catch(() => {
        if (active) {
          setDraftsError("Your saved cases could not be loaded. You can still start a new one.");
        }
      })
      .finally(() => {
        if (active) {
          setDraftsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [apiClient]);

  const builtScenario = useMemo(
    () => buildNewCaseScenario(toNewCaseAnswers(answers), { scenarioId }),
    [answers, scenarioId],
  );
  const missing: MissingField[] = useMemo(
    () =>
      listMissingNewCaseRequirements(builtScenario).map(
        (item) => MISSING_FIELDS[item] ?? { label: item, step: 0, fieldId: "new-case-title" },
      ),
    [builtScenario],
  );

  const update = (patch: Partial<FlowAnswers>) => setAnswers((current) => ({ ...current, ...patch }));

  const updateListItem = (key: "objectives" | "hiddenFacts", index: number, value: string) =>
    setAnswers((current) => ({
      ...current,
      [key]: current[key].map((item, itemIndex) => (itemIndex === index ? value : item)),
    }));

  const removeListItem = (key: "objectives" | "hiddenFacts", index: number) =>
    setAnswers((current) => {
      const next = current[key].filter((_, itemIndex) => itemIndex !== index);
      return { ...current, [key]: next.length > 0 ? next : [""] };
    });

  const populateFromScenario = (scenario: Scenario) => {
    const next = answersFromScenario(scenario);
    setAnswers(next);
    baselineRef.current = next;
    setScenarioId(scenario.scenarioId);
    setSavedScenario(null);
    setSaveError(null);
    setAttempted([false, false, false]);
    setStep(0);
  };

  const resetFlow = () => {
    const next = blankAnswers();
    setAnswers(next);
    baselineRef.current = next;
    setScenarioId(generateNewCaseScenarioId(""));
    setSavedScenario(null);
    setSaveError(null);
    setAttempted([false, false, false]);
    setStep(0);
  };

  const openDraft = async (draftScenarioId: string | undefined) => {
    if (!apiClient || !draftScenarioId) {
      return;
    }
    setOpenDraftId(draftScenarioId);
    setDraftsError(null);
    try {
      const raw = await apiClient.getAuthoredScenario(draftScenarioId);
      const scenario = extractScenario(raw);
      if (!scenario) {
        throw new Error("not_found");
      }
      populateFromScenario(scenario);
    } catch {
      setDraftsError("That saved case could not be opened. Your current entries are still here.");
    } finally {
      setOpenDraftId(undefined);
    }
  };

  const jumpToField = (field: MissingField) => {
    setAttempted((current) => current.map((value, index) => (index === field.step ? true : value)));
    setStep(field.step);
    window.setTimeout(() => {
      document.getElementById(field.fieldId)?.focus();
    }, 50);
  };

  const handleSave = async () => {
    setSaveError(null);
    if (!apiClient || missing.length > 0 || saving) {
      return;
    }
    const scenario = buildNewCaseScenario(toNewCaseAnswers(answers), { scenarioId });
    const validation = validateScenarioDraft(scenario);
    if (!validation.ok) {
      setSaveError(validation.errors.join(" "));
      return;
    }
    setSaving(true);
    try {
      await apiClient.saveAuthoredScenario(scenario);
      const raw = await apiClient.getAuthoredScenario(scenario.scenarioId);
      const reloaded = extractScenario(raw);
      if (!reloaded) {
        throw new Error(
          "The case was saved, but the server did not return it, so it cannot be shown here yet. Your entries are still here.",
        );
      }
      const reloadedAnswers = answersFromScenario(reloaded);
      setAnswers(reloadedAnswers);
      baselineRef.current = reloadedAnswers;
      setScenarioId(reloaded.scenarioId);
      setSavedScenario(reloaded);
      // The picker at the top should now offer the case that was just saved.
      void apiClient
        .listAuthoredScenarios()
        .then((listRaw) => setDrafts(draftEntriesFrom(listRaw)))
        .catch(() => undefined);
    } catch (error: unknown) {
      setSaveError(error instanceof Error ? error.message : "Saving did not work. Your entries are still here.");
    } finally {
      setSaving(false);
    }
  };

  const roomFact = roomFactLine(answers.environmentId);
  const stepTitles = ["Why this case", "The patient", "Check and save"];

  return (
    <section className="case-authoring-workbench new-case-flow" aria-label="New case">
      <div className="workbench-title-row">
        <div>
          <Typography.Title level={3} style={{ margin: "4px 0 0" }}>
            New case
          </Typography.Title>
          <Typography.Paragraph type="secondary" style={{ margin: "6px 0 0", maxWidth: 640 }}>
            Three short steps. Nothing leaves this page until you choose Save draft.
          </Typography.Paragraph>
        </div>
      </div>

      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="About these cases"
        description="These cases are synthetic, made for teaching and practice, and are not validated for grading learners."
      />

      <Card title="Open a saved draft" size="small" style={{ marginBottom: 16 }}>
        <div className="new-case-field">
          <label className="new-case-label" htmlFor="new-case-open-draft">
            Saved cases
          </label>
          <Select
            id="new-case-open-draft"
            aria-label="Open a saved draft"
            showSearch
            optionFilterProp="label"
            placeholder={draftsLoading ? "Loading saved cases…" : "Choose a saved case by title"}
            style={{ width: "100%", maxWidth: 480 }}
            value={openDraftId}
            options={drafts.map((draft) => ({ label: draft.label, value: draft.scenarioId }))}
            onChange={(value: string | undefined) => void openDraft(value)}
            disabled={!apiClient || draftsLoading || drafts.length === 0}
            allowClear
          />
          <Typography.Text type="secondary" className="new-case-help">
            {draftsError ?? "Only the latest version of each saved case is listed."}
          </Typography.Text>
        </div>
      </Card>

      <Steps
        size="small"
        style={{ marginBottom: 20 }}
        current={savedScenario ? 2 : step}
        items={stepTitles.map((title) => ({ title }))}
      />

      {savedScenario ? (
        <SavedCaseView scenario={savedScenario} onNewCase={resetFlow} />
      ) : (
        <Card size="small">
          <h3 className="new-case-step-title" tabIndex={-1} ref={headingRef}>
            {stepTitles[step]}
          </h3>
          {step === 0 ? (
            <div>
              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-title">
                  Case title
                </label>
                <Input
                  id="new-case-title"
                  aria-label="Case title"
                  value={answers.title}
                  onChange={(event) => update({ title: event.target.value })}
                  placeholder="For example: 62-year-old man with chest pain"
                />
                <Typography.Text type="secondary" className="new-case-help">
                  The name teachers and learners will see for this case.
                </Typography.Text>
                {attempted[0] && answers.title.trim().length === 0 ? (
                  <Typography.Text type="danger" role="alert" className="new-case-error">
                    Add a case title
                  </Typography.Text>
                ) : null}
              </div>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-objectives">
                  Learning objectives
                </label>
                <Typography.Text type="secondary" className="new-case-help">
                  One thing the learner should be able to do, on each line.
                </Typography.Text>
                {answers.objectives.map((value, index) => (
                  <div className="new-case-list-row" key={index}>
                    <Input
                      id={index === 0 ? "new-case-objectives" : undefined}
                      aria-label="Objective"
                      value={value}
                      onChange={(event) => updateListItem("objectives", index, event.target.value)}
                      placeholder="For example: Take a focused chest pain history"
                    />
                    <Button size="small" danger onClick={() => removeListItem("objectives", index)}>
                      Remove
                    </Button>
                  </div>
                ))}
                <Button type="dashed" onClick={() => update({ objectives: [...answers.objectives, ""] })}>
                  Add another objective
                </Button>
                {attempted[0] && answers.objectives.every((item) => item.trim().length === 0) ? (
                  <Typography.Text type="danger" role="alert" className="new-case-error">
                    Add at least one learning objective
                  </Typography.Text>
                ) : null}
              </div>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-room">
                  Room
                </label>
                <Select
                  id="new-case-room"
                  aria-label="Room"
                  placeholder="Choose a room"
                  showSearch
                  optionFilterProp="label"
                  allowClear
                  style={{ width: "100%", maxWidth: 480 }}
                  value={answers.environmentId}
                  options={roomOptions}
                  onChange={(value: string | undefined) => update({ environmentId: value })}
                />
                {roomFact ? (
                  <div aria-label="Room facts" className="new-case-room-facts">
                    <Typography.Text>{roomFact}</Typography.Text>
                  </div>
                ) : (
                  <Typography.Text type="secondary" className="new-case-help">
                    Where the learner meets the patient.
                  </Typography.Text>
                )}
                {attempted[0] && !answers.environmentId ? (
                  <Typography.Text type="danger" role="alert" className="new-case-error">
                    Choose a room for this case
                  </Typography.Text>
                ) : null}
              </div>
            </div>
          ) : null}

          {step === 1 ? (
            <div>
              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-patient-name">
                  Patient name
                </label>
                <Input
                  id="new-case-patient-name"
                  aria-label="Patient name"
                  value={answers.patientName}
                  onChange={(event) => update({ patientName: event.target.value })}
                  placeholder="For example: Robert Hayes"
                />
                {attempted[1] && answers.patientName.trim().length === 0 ? (
                  <Typography.Text type="danger" role="alert" className="new-case-error">
                    Add the patient&apos;s name
                  </Typography.Text>
                ) : null}
              </div>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-age">
                  Age
                </label>
                <InputNumber
                  id="new-case-age"
                  aria-label="Age"
                  min={0}
                  max={130}
                  value={answers.age ?? null}
                  onChange={(value) => update({ age: typeof value === "number" ? value : undefined })}
                  placeholder="Age in years, if it matters for this case"
                  style={{ width: "100%", maxWidth: 320 }}
                />
                <Typography.Text type="secondary" className="new-case-help">
                  Optional.
                </Typography.Text>
              </div>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-demeanor">
                  How they come across
                </label>
                <Input
                  id="new-case-demeanor"
                  aria-label="How they come across"
                  value={answers.demeanor}
                  onChange={(event) => update({ demeanor: event.target.value })}
                  placeholder="For example: anxious, protective of his chest"
                />
                <Typography.Text type="secondary" className="new-case-help">
                  What the learner notices first — tone and posture, in your own words. This is not spoken words.
                </Typography.Text>
              </div>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-opening-sentence">
                  First sentence they say
                </label>
                <Input.TextArea
                  id="new-case-opening-sentence"
                  aria-label="First sentence they say"
                  rows={3}
                  value={answers.openingSentence}
                  onChange={(event) => update({ openingSentence: event.target.value })}
                  placeholder="For example: It hurts right here when I breathe in."
                />
                <Typography.Text type="secondary" className="new-case-help">
                  The exact words the patient speaks when the learner arrives. Spoken words only, no stage
                  directions.
                </Typography.Text>
                {attempted[1] && answers.openingSentence.trim().length === 0 ? (
                  <Typography.Text type="danger" role="alert" className="new-case-error">
                    Write the patient&apos;s first sentence
                  </Typography.Text>
                ) : null}
              </div>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-hidden-facts">
                  Facts they only tell when asked
                </label>
                <Typography.Text type="secondary" className="new-case-help">
                  Things the learner has to ask about. Learners never see these in the preview.
                </Typography.Text>
                {answers.hiddenFacts.map((value, index) => (
                  <div className="new-case-list-row" key={index}>
                    <Input
                      id={index === 0 ? "new-case-hidden-facts" : undefined}
                      aria-label="Hidden fact"
                      value={value}
                      onChange={(event) => updateListItem("hiddenFacts", index, event.target.value)}
                      placeholder="For example: The pain started while walking upstairs."
                    />
                    <Button size="small" danger onClick={() => removeListItem("hiddenFacts", index)}>
                      Remove
                    </Button>
                  </div>
                ))}
                <Button type="dashed" onClick={() => update({ hiddenFacts: [...answers.hiddenFacts, ""] })}>
                  Add a hidden fact
                </Button>
              </div>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-equipment">
                  Equipment in the room
                </label>
                <Select
                  id="new-case-equipment"
                  aria-label="Equipment"
                  mode="tags"
                  tokenSeparators={[","]}
                  placeholder="Type equipment and press Enter"
                  style={{ width: "100%" }}
                  value={answers.equipment}
                  onChange={(value: string[]) => update({ equipment: value })}
                />
                <Typography.Text type="secondary" className="new-case-help">
                  Anything that should be in the room, such as a monitor or an ECG machine.
                </Typography.Text>
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            <div>
              <section aria-label="Case summary" className="new-case-summary">
                <Typography.Title level={4}>Case summary</Typography.Title>
                <SummaryRow label="Case title" value={answers.title.trim().length > 0 ? answers.title : "Not added yet"} />
                <div className="new-case-summary-row">
                  <Typography.Text strong>Learning objectives</Typography.Text>
                  {answers.objectives.filter((item) => item.trim().length > 0).length > 0 ? (
                    <ul className="new-case-summary-list">
                      {answers.objectives
                        .filter((item) => item.trim().length > 0)
                        .map((item, index) => (
                          <li key={index}>{item}</li>
                        ))}
                    </ul>
                  ) : (
                    <Typography.Paragraph type="secondary">Not added yet</Typography.Paragraph>
                  )}
                </div>
                <SummaryRow label="Room" value={roomFact ?? "Not chosen yet"} />
                <SummaryRow
                  label="Patient"
                  value={
                    answers.patientName.trim().length > 0
                      ? `${answers.patientName}${typeof answers.age === "number" ? `, age ${answers.age}` : ""}`
                      : "Not added yet"
                  }
                />
                <SummaryRow
                  label="How they come across"
                  value={answers.demeanor.trim().length > 0 ? answers.demeanor : "Not added yet"}
                />
                <SummaryRow
                  label="First sentence they say"
                  value={answers.openingSentence.trim().length > 0 ? answers.openingSentence : "Not added yet"}
                />
                <div className="new-case-summary-row">
                  <Typography.Text strong>Facts they only tell when asked</Typography.Text>
                  {answers.hiddenFacts.filter((item) => item.trim().length > 0).length > 0 ? (
                    <ul className="new-case-summary-list">
                      {answers.hiddenFacts
                        .filter((item) => item.trim().length > 0)
                        .map((item, index) => (
                          <li key={index}>{item}</li>
                        ))}
                    </ul>
                  ) : (
                    <Typography.Paragraph type="secondary">None added</Typography.Paragraph>
                  )}
                </div>
                <SummaryRow
                  label="Equipment in the room"
                  value={answers.equipment.length > 0 ? answers.equipment.join(", ") : "None added"}
                />
              </section>

              {missing.length > 0 ? (
                <section aria-label="What is still missing" className="new-case-missing">
                  <Typography.Title level={4}>What is still missing</Typography.Title>
                  <Typography.Paragraph type="secondary">
                    Add these before saving. Choosing one takes you back to that field.
                  </Typography.Paragraph>
                  <ul>
                    {missing.map((item) => (
                      <li key={item.label}>
                        <a
                          href={`#${item.fieldId}`}
                          onClick={(event) => {
                            event.preventDefault();
                            jumpToField(item);
                          }}
                        >
                          {item.label}
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : (
                <Alert
                  type="success"
                  showIcon
                  style={{ marginBottom: 16 }}
                  message="Everything needed to save a draft is here."
                />
              )}

              {saveError ? (
                <Alert
                  type="error"
                  showIcon
                  style={{ marginBottom: 16 }}
                  message="Saving did not work"
                  description={saveError}
                />
              ) : null}

              {!apiClient ? (
                <Typography.Paragraph type="secondary">Saving is not available on this page.</Typography.Paragraph>
              ) : null}
            </div>
          ) : null}

          <Space wrap style={{ marginTop: 20 }}>
            {step > 0 ? (
              <Button onClick={() => setStep(step - 1)}>Back</Button>
            ) : null}
            {step < 2 ? (
              <Button
                type="primary"
                onClick={() => {
                  setAttempted((current) => current.map((value, index) => (index === step ? true : value)));
                  setStep(step + 1);
                }}
              >
                Continue
              </Button>
            ) : (
              <Button
                type="primary"
                onClick={() => void handleSave()}
                loading={saving}
                disabled={!apiClient || missing.length > 0 || saving}
              >
                Save draft
              </Button>
            )}
          </Space>
        </Card>
      )}

      <Modal
        title="Leave without saving?"
        open={pendingLeave !== null}
        onCancel={() => setPendingLeave(null)}
        footer={[
          <Button key="stay" onClick={() => setPendingLeave(null)}>
            Stay here
          </Button>,
          <Button
            key="leave"
            type="primary"
            danger
            onClick={() => {
              const destination = pendingLeave;
              setPendingLeave(null);
              if (destination) {
                navigate(destination);
              }
            }}
          >
            Leave without saving
          </Button>,
        ]}
      >
        <Typography.Paragraph>
          You have entries that have not been saved yet. Leaving now will lose them.
        </Typography.Paragraph>
      </Modal>
    </section>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div className="new-case-summary-row">
      <Typography.Text strong>{label}</Typography.Text>
      <Typography.Paragraph>{value}</Typography.Paragraph>
    </div>
  );
}

function SavedCaseView({
  scenario,
  onNewCase,
}: {
  scenario: Scenario;
  onNewCase: () => void;
}): ReactElement {
  const learner = useMemo(() => createLearnerScenarioView(scenario), [scenario]);
  const patient = learner.actors.find((actor) => actor.role === "patient") ?? learner.actors[0];
  const roomFact = roomFactLine(learner.environment?.environmentId) ?? learner.environment?.name ?? "Room to be chosen";
  const equipment = learner.equipment ?? [];

  const stillNeeded = useMemo((): string[] => {
    const row = buildDynamicEncounterFactoryPlanningProjection([scenario], scenario.scenarioId).scenarios[0];
    const items: string[] = [];
    for (const blocker of row?.factoryPlanningMetadataBlockers ?? []) {
      const plain = PLAIN_STILL_NEEDED[blocker] ?? "More preparation is needed before this case can run in VR.";
      if (!items.includes(plain)) {
        items.push(plain);
      }
    }
    if (scenario.status !== "approved") {
      items.push("This case is a draft. It needs faculty review and approval before learners use it.");
    }
    return items.length > 0 ? items : ["Nothing from this check is outstanding."];
  }, [scenario]);

  return (
    <div>
      <Alert
        type="success"
        showIcon
        style={{ marginBottom: 16 }}
        message="Saved"
        description={`“${scenario.title}” — saved draft, version ${scenario.version}.`}
      />

      <Card size="small" style={{ marginBottom: 16 }}>
        <section aria-label="Learner preview">
          <Typography.Title level={4}>What the learner meets</Typography.Title>
          <div className="new-case-summary-row">
            <Typography.Text strong>Room</Typography.Text>
            <Typography.Paragraph>{roomFact}</Typography.Paragraph>
          </div>
          <div className="new-case-summary-row">
            <Typography.Text strong>The patient</Typography.Text>
            <Typography.Paragraph>
              {patient
                ? `${patient.displayName}${typeof patient.phenotype?.age === "number" ? `, age ${patient.phenotype.age}` : ""}`
                : "Patient to be added"}
            </Typography.Paragraph>
            {patient?.demeanor ? (
              <Typography.Paragraph type="secondary">How they come across: {patient.demeanor}</Typography.Paragraph>
            ) : null}
          </div>
          <div className="new-case-summary-row">
            <Typography.Text strong>First words from the patient</Typography.Text>
            <blockquote className="new-case-preview-quote">
              {patient?.openingUtterance ?? "The patient has not been given opening words yet."}
            </blockquote>
          </div>
          {equipment.length > 0 ? (
            <div className="new-case-summary-row">
              <Typography.Text strong>In the room</Typography.Text>
              <Typography.Paragraph>{equipment.join(", ")}</Typography.Paragraph>
            </div>
          ) : null}
          <Typography.Paragraph type="secondary">
            Facts the patient only tells when asked are not shown here. The learner hears them only by asking.
          </Typography.Paragraph>
        </section>
      </Card>

      <Card size="small" style={{ marginBottom: 16 }}>
        <section aria-label="Still needed before this can run in VR">
          <Typography.Title level={4}>Still needed before this can run in VR</Typography.Title>
          <ul className="new-case-summary-list">
            {stillNeeded.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      </Card>

      <Space wrap>
        <Link to="/authoring" state={{ scenario }}>
          <Button type="primary">Edit details</Button>
        </Link>
        <Button onClick={onNewCase}>New case</Button>
      </Space>
    </div>
  );
}
