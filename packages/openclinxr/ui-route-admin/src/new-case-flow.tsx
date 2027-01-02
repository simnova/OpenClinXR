import { PatientDialogue } from "./patient-dialogue.js";
import { useExamRoom } from "./use-exam-room.js";
import { ENVIRONMENT_SHELL_DESCRIPTORS } from "@openclinxr/asset-registry";
import {
  buildDynamicEncounterFactoryPlanningProjection,
  createLearnerScenarioView,
} from "@openclinxr/scenario-fixtures";
import { clinicalInitialVitalsText, scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { Scenario } from "@openclinxr/shared-schemas";
import { Alert, Button, Card, Input, InputNumber, Modal, Select, Space, Steps, Typography } from "antd";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { buildTryCaseInRoomUrl, isApprovedAndCompleteScenario } from "@ui-route-admin-lib/review-promotion";
import { extractScenario, extractScenarioList, scenarioToFormValues, validateScenarioDraft } from "@openclinxr/case-authoring";
import type { CaseAuthoringApiClient } from "./case-authoring-workbench.js";
import {
  APPEARANCE_BUILD_OPTIONS,
  APPEARANCE_CLOTHES_OPTIONS,
  APPEARANCE_SEX_OPTIONS,
  appearanceAgeBand,
  appearanceAnswersOfPhenotype,
  appearanceFactsOf,
  applyNewCaseAnswersToScenario,
  assessPatientAppearance,
  buildNewCaseScenario,
  caseNeedsNewDraftVersion,
  fillAppearanceAnswersFromSeed,
  generateNewCaseScenarioId,
  goodPerformanceLinesOf,
  heightFitsAge,
  listMissingNewCaseRequirements,
  NEW_CASE_PLACEHOLDER_PATIENT_NAME,
  NEW_CASE_PLACEHOLDER_TITLE,
  hairColourOptionsFor,
  hairStyleOptionsFor,
  PATIENT_SKIN_TONE_OPTIONS,
  reconcileAppearanceForAgeChange,
  type AppearanceAnswerField,
  type AppearanceBuildAnswer,
  type AppearanceClothesAnswer,
  type AppearanceSexAnswer,
  type NewCaseAnswers,
  removedAutoScoredGoodPerformanceLabels,
} from "@ui-route-admin-lib/new-case";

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
  /**
   * U10: room app address supplied by the app shell (apps/ui-admin reads
   * the setting). The saved-case view links to the room only for a case
   * that is approved and complete.
   */
  xrBaseUrl?: string | undefined;
};

type FlowAnswers = {
  title: string;
  objectives: string[];
  goodPerformanceText: string;
  environmentId: string | undefined;
  patientName: string;
  age: number | undefined;
  appearanceSex: AppearanceSexAnswer | undefined;
  appearanceBuild: AppearanceBuildAnswer | undefined;
  skinTone: string | undefined;
  hairColor: string | undefined;
  hairStyle: string | undefined;
  heightCm: number | undefined;
  clothes: AppearanceClothesAnswer | undefined;
  skinToneChosenAtRandom: boolean;
  demeanor: string;
  openingSentence: string;
  hiddenFacts: string[];
  equipment: string[];
  dialogue?: Scenario["dialogue"];
  clinicalHistoryText: string;
  clinicalMedicationsText: string;
  clinicalAllergiesText: string;
  clinicalExaminationText: string;
  clinicalInvestigationsText: string;
  clinicalDiagnosisText: string;
  initialVitals: {
    systolicMmHg: number | undefined;
    diastolicMmHg: number | undefined;
    heartRateBpm: number | undefined;
    respiratoryRateBpm: number | undefined;
    temperatureC: number | undefined;
    spo2Percent: number | undefined;
  };
};

/**
 * U9b item 3: fields the "Choose the rest for me" button picked in this
 * session. Display order follows the brief's example (skin tone first).
 */
const RANDOM_FIELD_ORDER: readonly AppearanceAnswerField[] = [
  "skinTone",
  "build",
  "hairColor",
  "sex",
  "hairStyle",
  "heightCm",
  "clothes",
];
const RANDOM_FIELD_LABELS: Readonly<Record<AppearanceAnswerField, string>> = {
  sex: "sex",
  build: "build",
  skinTone: "skin tone",
  hairColor: "hair colour",
  hairStyle: "hair style",
  heightCm: "height",
  clothes: "clothes",
};

function randomAppearanceLine(fields: readonly AppearanceAnswerField[]): string | null {
  const ordered = RANDOM_FIELD_ORDER.filter((field) => fields.includes(field));
  return ordered.length > 0
    ? `Chosen at random: ${ordered.map((field) => RANDOM_FIELD_LABELS[field]).join(", ")}. You can change them.`
    : null;
}

/** After a reload only what the case stores is said: the skin-tone record. */
function randomFieldsOfScenario(scenario: Scenario): AppearanceAnswerField[] {
  const patient = scenario.actors.find((actor) => actor.role === "patient");
  const phenotype = patient?.phenotype as unknown as Record<string, unknown> | undefined;
  return typeof phenotype?.["skin_tone_selection_seed"] === "string" &&
    phenotype["skin_tone_selection_seed"].length > 0
    ? ["skinTone"]
    : [];
}

type ClinicalTextField =
  | "clinicalHistoryText"
  | "clinicalMedicationsText"
  | "clinicalAllergiesText"
  | "clinicalExaminationText"
  | "clinicalInvestigationsText";

function linesFromText(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

function textFromLines(lines: readonly string[] | undefined): string {
  return (lines ?? []).join("\n");
}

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

type NextStep = { text: string; section?: "actors" | "equipment" | "environment" | "rubric" };

/**
 * Plain wording for the preparation checks from the factory planning view.
 * Steps the advanced editor can do carry its section; the rest are done by
 * the team later and stay plain text. Nothing here promises the case runs
 * anywhere once the listed steps are done.
 */
const NEXT_STEP_BY_BLOCKER: Readonly<Record<string, NextStep>> = {
  multi_actor_metadata_missing: {
    text: "Add the other people who should be in the room, such as a nurse or a family member.",
    section: "actors",
  },
  dialogue_seed_metadata_missing: { text: "Write what the patient says next.", section: "actors" },
  traceability_metadata_incomplete: {
    text: "Check that the patient's opening is covered in the marking guide.",
    section: "rubric",
  },
  environment_metadata_missing: { text: "Choose a room for this case.", section: "environment" },
  equipment_metadata_missing: { text: "Add the equipment that should be in the room.", section: "equipment" },
  equipment_unavailable: {
    text: "Some equipment in the room has no item we can show. See the equipment list below.",
    section: "equipment",
  },
  equipment_ambiguous: {
    text: "Some equipment could mean more than one item. See the equipment list below.",
    section: "equipment",
  },
  character_asset_need_missing: { text: "The patient's appearance still needs to be prepared." },
  environment_asset_need_missing: { text: "The room still needs to be prepared." },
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

function roomNameLine(environmentId: string | undefined): string | null {
  if (!environmentId) {
    return null;
  }
  return ENVIRONMENT_SHELL_DESCRIPTORS[environmentId]?.displayName ?? environmentId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The server confirms a save only by returning the id and version that were sent. */
function receiptMatches(receipt: unknown, scenario: Scenario): boolean {
  return (
    isRecord(receipt) &&
    receipt["scenarioId"] === scenario.scenarioId &&
    receipt["version"] === scenario.version
  );
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (isRecord(value)) {
    const parts = Object.keys(value)
      .sort((a, b) => Number(a > b) - Number(a < b))
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function sameScenarioContent(a: Scenario, b: Scenario): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * U10: a reopened approved case saves as a new draft version (new
 * version number, draft status, decisions and stage reset) even when nothing
 * changed. The saved fork counts as the same case only when every
 * other field is unchanged.
 */
function sameScenarioContentExceptFork(a: Scenario, b: Scenario): boolean {
  const withoutForkFields = (scenario: Scenario): Record<string, unknown> => {
    const { version: _version, status: _status, review: _review, governance, ...rest } = scenario;
    const governanceFacts: Record<string, unknown> = { ...governance };
    delete governanceFacts["validationStage"];
    delete governanceFacts["validationStageBasis"];
    return { ...rest, governance: governanceFacts };
  };
  return canonicalJson(withoutForkFields(a)) === canonicalJson(withoutForkFields(b));
}

function blankAnswers(): FlowAnswers {
  return {
    title: "",
    objectives: [""],
    goodPerformanceText: "",
    environmentId: undefined,
    patientName: "",
    age: undefined,
    appearanceSex: undefined,
    appearanceBuild: undefined,
    skinTone: undefined,
    hairColor: undefined,
    hairStyle: undefined,
    heightCm: undefined,
    clothes: undefined,
    skinToneChosenAtRandom: false,
    demeanor: "",
    openingSentence: "",
    hiddenFacts: [""],
    equipment: [],
    clinicalHistoryText: "",
    clinicalMedicationsText: "",
    clinicalAllergiesText: "",
    clinicalExaminationText: "",
    clinicalInvestigationsText: "",
    clinicalDiagnosisText: "",
    initialVitals: {
      systolicMmHg: undefined,
      diastolicMmHg: undefined,
      heartRateBpm: undefined,
      respiratoryRateBpm: undefined,
      temperatureC: undefined,
      spo2Percent: undefined,
    },
  };
}

function answersFromScenario(scenario: Scenario): FlowAnswers {
  const values = scenarioToFormValues(scenario);
  // The patient is the actor with role patient, wherever they sit in the cast.
  const patient = values.actors.find((actor) => actor.role === "patient");
  const patientName = patient?.displayName ?? "";
  const clinical = scenario.clinical;
  const appearance = appearanceAnswersOfPhenotype(patient?.phenotype);
  return {
    title: values.title === NEW_CASE_PLACEHOLDER_TITLE ? "" : values.title,
    objectives: values.clinicalObjectives.length > 0 ? [...values.clinicalObjectives] : [""],
    goodPerformanceText: goodPerformanceLinesOf(scenario).join("\n"),
    environmentId: values.environmentId,
    patientName: patientName === NEW_CASE_PLACEHOLDER_PATIENT_NAME ? "" : patientName,
    age: patient?.phenotype?.age,
    appearanceSex: appearance.sex,
    appearanceBuild: appearance.build,
    skinTone: appearance.skinTone,
    hairColor: appearance.hairColor,
    hairStyle: appearance.hairStyle,
    heightCm: appearance.heightCm,
    clothes: appearance.clothes,
    skinToneChosenAtRandom: appearance.skinToneChosenAtRandom === true,
    demeanor: patient?.demeanor ?? "",
    openingSentence: patient?.openingUtterance ?? "",
    hiddenFacts: patient?.hiddenFacts && patient.hiddenFacts.length > 0 ? [...patient.hiddenFacts] : [""],
    equipment: [...values.equipment],
    dialogue: scenario.dialogue,
    clinicalHistoryText: textFromLines(clinical?.history),
    clinicalMedicationsText: textFromLines(clinical?.medications),
    clinicalAllergiesText: textFromLines(clinical?.allergies),
    clinicalExaminationText: textFromLines(clinical?.examination),
    clinicalInvestigationsText: textFromLines(clinical?.investigations),
    clinicalDiagnosisText: textFromLines(clinical?.diagnosis),
    initialVitals: {
      systolicMmHg: clinical?.initialVitals?.systolicMmHg,
      diastolicMmHg: clinical?.initialVitals?.diastolicMmHg,
      heartRateBpm: clinical?.initialVitals?.heartRateBpm,
      respiratoryRateBpm: clinical?.initialVitals?.respiratoryRateBpm,
      temperatureC: clinical?.initialVitals?.temperatureC,
      spo2Percent: clinical?.initialVitals?.spo2Percent,
    },
  };
}

function flowInitialVitals(answers: FlowAnswers): NonNullable<NonNullable<Scenario["clinical"]>["initialVitals"]> {
  const vitals: NonNullable<NonNullable<Scenario["clinical"]>["initialVitals"]> = {};
  for (const field of [
    "systolicMmHg",
    "diastolicMmHg",
    "heartRateBpm",
    "respiratoryRateBpm",
    "temperatureC",
    "spo2Percent",
  ] as const) {
    const value = answers.initialVitals[field];
    if (typeof value === "number") {
      vitals[field] = value;
    }
  }
  return vitals;
}

function toNewCaseAnswers(answers: FlowAnswers): NewCaseAnswers {
  // Every key present, values possibly undefined: cleared room/age must be
  // visible to the edit merge as a clearing, not as "never asked".
  return {
    title: answers.title,
    clinicalObjectives: answers.objectives,
    goodPerformance: linesFromText(answers.goodPerformanceText),
    environmentId: answers.environmentId,
    patientName: answers.patientName,
    age: answers.age,
    appearance: {
      sex: answers.appearanceSex,
      build: answers.appearanceBuild,
      skinTone: answers.skinTone,
      hairColor: answers.hairColor,
      hairStyle: answers.hairStyle,
      heightCm: answers.heightCm,
      clothes: answers.clothes,
      skinToneChosenAtRandom: answers.skinToneChosenAtRandom,
    },
    demeanor: answers.demeanor,
    openingSentence: answers.openingSentence,
    hiddenFacts: answers.hiddenFacts,
    equipment: answers.equipment,
    clinical: {
      history: linesFromText(answers.clinicalHistoryText),
      medications: linesFromText(answers.clinicalMedicationsText),
      allergies: linesFromText(answers.clinicalAllergiesText),
      examination: linesFromText(answers.clinicalExaminationText),
      investigations: linesFromText(answers.clinicalInvestigationsText),
      diagnosis: linesFromText(answers.clinicalDiagnosisText),
      initialVitals: flowInitialVitals(answers),
    },
  };
}

type DraftEntry = { scenarioId: string; version: number; label: string };

type PendingConfirmation =
  | { kind: "navigate"; destination: string }
  | { kind: "open-draft"; scenarioId: string }
  | { kind: "new-case" }
  | { kind: "back" };

function shortIdTail(scenarioId: string): string {
  const parts = scenarioId.split("_").filter((part) => part.length > 0);
  if (parts.length >= 3) {
    return parts[parts.length - 2] ?? scenarioId;
  }
  return scenarioId.slice(-6);
}

/**
 * Latest version per case only. Two drafts can share a title, so the label
 * also carries the patient name and the last-saved time when the list has
 * them, otherwise the version number; labels that still collide get a
 * short id tail so every row can be told apart.
 */
function draftEntriesFrom(raw: unknown): DraftEntry[] {
  const byId = new Map<string, DraftEntry>();
  for (const entry of extractScenarioList(raw)) {
    const current = byId.get(entry.scenarioId);
    if (!current || entry.version >= current.version) {
      let label = entry.title ?? `Untitled case, version ${entry.version}`;
      if (entry.patientName) {
        label += ` — ${entry.patientName}`;
      }
      if (entry.savedAt) {
        label += ` — saved ${entry.savedAt}`;
      } else if (!entry.patientName) {
        label += `, version ${entry.version}`;
      }
      byId.set(entry.scenarioId, { scenarioId: entry.scenarioId, version: entry.version, label });
    }
  }
  const entries = [...byId.values()];
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.label, (counts.get(entry.label) ?? 0) + 1);
  }
  const disambiguated = new Set<string>();
  return entries.map((entry) => {
    if ((counts.get(entry.label) ?? 0) <= 1) {
      return entry;
    }
    let label = `${entry.label} (${shortIdTail(entry.scenarioId)})`;
    let counter = 2;
    while (disambiguated.has(label)) {
      label = `${entry.label} (${shortIdTail(entry.scenarioId)} ${counter})`;
      counter += 1;
    }
    disambiguated.add(label);
    return { ...entry, label };
  });
}

export function NewCaseFlow({ apiClient, initialScenario, xrBaseUrl }: NewCaseFlowProps): ReactElement {
  const wsUrl = useExamRoom(apiClient?.getExamRoom);
  const navigate = useNavigate();
  const [answers, setAnswers] = useState<FlowAnswers>(() =>
    initialScenario ? answersFromScenario(initialScenario) : blankAnswers(),
  );
  const [scenarioId, setScenarioId] = useState<string>(() =>
    initialScenario ? initialScenario.scenarioId : generateNewCaseScenarioId(""),
  );
  const baselineRef = useRef<FlowAnswers>(answers);
  const [step, setStep] = useState(0);
  const [attempted, setAttempted] = useState<boolean[]>([false, false, false, false]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedScenario, setSavedScenario] = useState<Scenario | null>(null);
  // U10: the case this save started from, when one was reopened. Saving
  // an approved case starts a new draft version, so the saved view
  // needs the reopened case to tell an unchanged re-save of an
  // approved case from a genuinely new draft.
  const [savedFromScenario, setSavedFromScenario] = useState<Scenario | null>(null);
  const [drafts, setDrafts] = useState<DraftEntry[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [openDraftId, setOpenDraftId] = useState<string | undefined>(undefined);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const [ageClearedNotice, setAgeClearedNotice] = useState(false);
  const [randomFields, setRandomFields] = useState<AppearanceAnswerField[]>(() =>
    initialScenario ? randomFieldsOfScenario(initialScenario) : [],
  );
  const forgetRandomField = (field: AppearanceAnswerField) =>
    setRandomFields((current) => current.filter((candidate) => candidate !== field));
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  // The loaded case is the base every save edits; null means a brand-new case.
  const [loadedScenario, setLoadedScenario] = useState<Scenario | null>(() => initialScenario ?? null);
  // Monotonic token: a slow response for an earlier choice must never
  // replace a later one.
  // The age before the author started typing; null when no age edit is open.
  const ageBeforeEditRef = useRef<{ age: number | undefined } | null>(null);
  const openSequenceRef = useRef(0);
  // Monotonic token for saved-case list requests: a list that started before
  // a save must never replace the list fetched after that save.
  const draftsListSequenceRef = useRef(0);
  const dirtyRef = useRef(false);
  const leaveConfirmedRef = useRef(false);
  const backGuardArmedRef = useRef(false);

  const dirty = useMemo(
    () => JSON.stringify(answers) !== JSON.stringify(baselineRef.current),
    [answers],
  );
  dirtyRef.current = dirty;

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

  // Browser Back guard: while entries are unsaved, a duplicate history entry
  // (the guard sentinel) sits on top of this page's entry. Back pops the
  // sentinel and lands on this page again, so the flow stays mounted, asks
  // first, and re-arms the sentinel. Confirming the leave goes back two
  // entries (sentinel + this page) to the page before this one.
  useEffect(() => {
    if (!dirty) {
      if (backGuardArmedRef.current) {
        backGuardArmedRef.current = false;
        try {
          window.history.back();
        } catch {
          // No history to pop; the popstate handler ignores a clean page.
        }
      }
      return;
    }
    if (backGuardArmedRef.current) {
      return;
    }
    try {
      window.history.pushState({ newCaseBackGuard: true }, "", window.location.href);
      backGuardArmedRef.current = true;
    } catch {
      backGuardArmedRef.current = false;
    }
  }, [dirty]);

  useEffect(() => {
    const onPopState = () => {
      if (leaveConfirmedRef.current || !dirtyRef.current) {
        return;
      }
      backGuardArmedRef.current = false;
      try {
        window.history.pushState({ newCaseBackGuard: true }, "", window.location.href);
        backGuardArmedRef.current = true;
      } catch {
        backGuardArmedRef.current = false;
      }
      setPendingConfirmation({ kind: "back" });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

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
      setPendingConfirmation({ kind: "navigate", destination: `${url.pathname}${url.search}${url.hash}` });
    };
    document.addEventListener("click", intercept, true);
    return () => document.removeEventListener("click", intercept, true);
  }, [dirty]);

  useEffect(() => {
    if (!apiClient) {
      return;
    }
    let active = true;
    const sequence = ++draftsListSequenceRef.current;
    setDraftsLoading(true);
    apiClient
      .listAuthoredScenarios()
      .then((raw) => {
        if (!active || sequence !== draftsListSequenceRef.current) {
          return;
        }
        setDrafts(draftEntriesFrom(raw));
        setDraftsError(null);
      })
      .catch(() => {
        if (active && sequence === draftsListSequenceRef.current) {
          setDraftsError("Your saved cases could not be loaded. You can still start a new one.");
        }
      })
      .finally(() => {
        if (active && sequence === draftsListSequenceRef.current) {
          setDraftsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [apiClient]);

  // A reopened case saves as an edit of the loaded scenario; a new case
  // builds from the plain answers with its minted identity.
  const builtScenario = useMemo((): Scenario => {
    const plainAnswers = toNewCaseAnswers(answers);
    const scenario = loadedScenario
      ? applyNewCaseAnswersToScenario(loadedScenario, plainAnswers)
      : buildNewCaseScenario(plainAnswers, { scenarioId });
    const { dialogue: _saved, ...rest } = scenario;
    const { seeds, utteranceFallback } = answers.dialogue ?? { seeds: [] };
    if (seeds.length === 0 && !utteranceFallback?.line.trim()) return rest;
    return {
      ...rest,
      dialogue: {
        seeds: seeds.map(seed => ({
          ...seed,
          utterancePhrases: seed.utterancePhrases.map(phrase => phrase.trim()).filter(Boolean),
        })),
        ...(utteranceFallback?.line.trim() ? { utteranceFallback } : {}),
      },
    };
  }, [answers, scenarioId, loadedScenario]);
  const patientId = builtScenario.actors.find(actor => actor.role === "patient")?.actorId;
  const missing: MissingField[] = useMemo(
    () =>
      listMissingNewCaseRequirements(builtScenario).map(
        (item) => MISSING_FIELDS[item] ?? { label: item, step: 0, fieldId: "new-case-title" },
      ),
    [builtScenario],
  );
  const loadedNeedsNewVersion = loadedScenario !== null && caseNeedsNewDraftVersion(loadedScenario);
  // U6c: say so in one plain sentence when editing removes a line that carried
  // automatic scoring — its marking tags go with the loaded row.
  const removedAutoScoredLabels = loadedScenario
    ? removedAutoScoredGoodPerformanceLabels(loadedScenario.reviewRubric, builtScenario.reviewRubric)
    : [];

  const update = (patch: Partial<FlowAnswers>) => setAnswers((current) => ({ ...current, ...patch }));

  // U9b item 2: the age alone decides child or adult. Crossing the border
  // (or adding an age) clears plain answers that no longer fit; sex and
  // build plain answers stay and their stored tokens are re-derived at save.
  // Runs when the author leaves the field: while 62 is retyped as 61 the
  // field passes through 6, which must not clear an adult's answers.
  const typeAge = (nextAge: number | undefined) => {
    ageBeforeEditRef.current ??= { age: answers.age };
    update({ age: nextAge });
  };
  const settleAge = () => {
    const before = ageBeforeEditRef.current;
    if (before === null) {
      return;
    }
    ageBeforeEditRef.current = null;
    const reconciled = reconcileAppearanceForAgeChange(before.age, answers.age, {
      sex: answers.appearanceSex,
      build: answers.appearanceBuild,
      skinTone: answers.skinTone,
      hairColor: answers.hairColor,
      hairStyle: answers.hairStyle,
      heightCm: answers.heightCm,
      clothes: answers.clothes,
      skinToneChosenAtRandom: answers.skinToneChosenAtRandom,
    });
    setAgeClearedNotice(reconciled.clearedFields.length > 0);
    if (reconciled.clearedFields.length > 0) {
      setRandomFields((current) =>
        current.filter((field) => !(reconciled.clearedFields as readonly string[]).includes(field)),
      );
    }
    const fitted = reconciled.appearance;
    setAnswers((current) => ({
      ...current,
      appearanceSex: fitted.sex,
      appearanceBuild: fitted.build,
      skinTone: fitted.skinTone,
      hairColor: fitted.hairColor,
      hairStyle: fitted.hairStyle,
      heightCm: fitted.heightCm,
      clothes: fitted.clothes,
      skinToneChosenAtRandom:
        fitted.skinTone === undefined ? false : current.skinToneChosenAtRandom,
    }));
  };

  // U9: fill every still-empty appearance answer from the scenario-id seed.
  // Answers already given are never overwritten, and the choices fit the
  // age already entered (see fillAppearanceAnswersFromSeed).
  const chooseRestForMe = () => {
    const filled = fillAppearanceAnswersFromSeed(
      {
        age: answers.age,
        patientName: answers.patientName,
        appearance: {
          sex: answers.appearanceSex,
          build: answers.appearanceBuild,
          skinTone: answers.skinTone,
          hairColor: answers.hairColor,
          hairStyle: answers.hairStyle,
          heightCm: answers.heightCm,
          clothes: answers.clothes,
          skinToneChosenAtRandom: answers.skinToneChosenAtRandom,
        },
      },
      scenarioId,
    );
    update({
      appearanceSex: filled.sex,
      appearanceBuild: filled.build,
      skinTone: filled.skinTone,
      hairColor: filled.hairColor,
      hairStyle: filled.hairStyle,
      heightCm: filled.heightCm,
      clothes: filled.clothes,
      skinToneChosenAtRandom: filled.skinToneChosenAtRandom === true,
    });
    // U9b item 3: remember every field this click actually picked (the ones
    // that were empty); a field the author later changes leaves the list.
    const wasEmpty: ReadonlyArray<readonly [AppearanceAnswerField, unknown, unknown]> = [
      ["sex", answers.appearanceSex, filled.sex],
      ["build", answers.appearanceBuild, filled.build],
      ["skinTone", answers.skinTone, filled.skinTone],
      ["hairColor", answers.hairColor, filled.hairColor],
      ["hairStyle", answers.hairStyle, filled.hairStyle],
      ["heightCm", answers.heightCm, filled.heightCm],
      ["clothes", answers.clothes, filled.clothes],
    ];
    const picked = wasEmpty
      .filter(([, before, after]) => before === undefined && after !== undefined)
      .map(([field]) => field);
    if (picked.length > 0) {
      setRandomFields((current) => [...new Set([...current, ...picked])]);
    }
  };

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
    // No sequence bump here: this runs as the successful end of the open
    // that holds the current sequence, whose finally must still clear the
    // picker selection — otherwise re-choosing the same draft never fires.
    const next = answersFromScenario(scenario);
    setAnswers(next);
    baselineRef.current = next;
    setRandomFields(randomFieldsOfScenario(scenario));
    setLoadedScenario(scenario);
    setScenarioId(scenario.scenarioId);
    setSavedScenario(null);
    setSavedFromScenario(null);
    setSaveError(null);
    setAgeClearedNotice(false);
    setAttempted([false, false, false, false]);
    setStep(0);
  };

  const resetFlow = () => {
    openSequenceRef.current += 1;
    const next = blankAnswers();
    setAnswers(next);
    baselineRef.current = next;
    setRandomFields([]);
    setLoadedScenario(null);
    setScenarioId(generateNewCaseScenarioId(""));
    setSavedScenario(null);
    setSavedFromScenario(null);
    setSaveError(null);
    setAgeClearedNotice(false);
    setAttempted([false, false, false, false]);
    setStep(0);
  };

  const requestNewCase = () => {
    if (saving) {
      return;
    }
    if (dirty) {
      setPendingConfirmation({ kind: "new-case" });
      return;
    }
    resetFlow();
  };

  const openDraft = async (draftScenarioId: string | undefined, options?: { confirmed?: boolean }) => {
    if (!apiClient || !draftScenarioId || saving) {
      return;
    }
    if (dirty && !options?.confirmed) {
      setPendingConfirmation({ kind: "open-draft", scenarioId: draftScenarioId });
      return;
    }
    const sequence = ++openSequenceRef.current;
    setOpenDraftId(draftScenarioId);
    setDraftsError(null);
    try {
      const raw = await apiClient.getAuthoredScenario(draftScenarioId);
      if (sequence !== openSequenceRef.current) {
        return;
      }
      const scenario = extractScenario(raw);
      if (!scenario) {
        throw new Error("not_found");
      }
      populateFromScenario(scenario);
    } catch {
      if (sequence === openSequenceRef.current) {
        setDraftsError("That saved case could not be opened. Your current entries are still here.");
      }
    } finally {
      if (sequence === openSequenceRef.current) {
        setOpenDraftId(undefined);
      }
    }
  };

  const cancelPending = () => {
    leaveConfirmedRef.current = false;
    setPendingConfirmation(null);
  };

  const confirmPending = () => {
    const pending = pendingConfirmation;
    setPendingConfirmation(null);
    if (!pending) {
      return;
    }
    if (pending.kind === "back") {
      leaveConfirmedRef.current = true;
      const wasArmed = backGuardArmedRef.current;
      backGuardArmedRef.current = false;
      if (wasArmed) {
        window.history.go(-2);
      } else {
        void navigate(-1);
      }
    } else if (pending.kind === "navigate") {
      leaveConfirmedRef.current = true;
      void navigate(pending.destination);
    } else if (pending.kind === "new-case") {
      resetFlow();
    } else {
      void openDraft(pending.scenarioId, { confirmed: true });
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
    const scenario = builtScenario;
    if (scenario.dialogue?.seeds.some(seed => !seed.caption.trim() || !seed.utterancePhrases.length)) {
      setSaveError("Add a question and a patient reply to each dialogue entry or remove it.");
      return;
    }
    const validation = validateScenarioDraft(scenario);
    if (!validation.ok) {
      setSaveError(validation.errors.join(" "));
      return;
    }
    // Any list request that started before this save is now stale, even if
    // it resolves while the save is in flight.
    draftsListSequenceRef.current += 1;
    setSaving(true);
    try {
      const receipt: unknown = await apiClient.saveAuthoredScenario(scenario);
      if (!receiptMatches(receipt, scenario)) {
        const returned = isRecord(receipt)
          ? `${typeof receipt["scenarioId"] === "string" ? receipt["scenarioId"] : "another case"} version ${String(receipt["version"] ?? "?")}`
          : "no confirmation";
        throw new Error(
          `Saving was not confirmed: the server returned ${returned} instead of case ${scenario.scenarioId} version ${scenario.version}. Your entries are still here.`,
        );
      }
      const raw = await apiClient.getAuthoredScenario(scenario.scenarioId);
      const reloaded = extractScenario(raw);
      if (!reloaded) {
        throw new Error(
          "The case was saved, but the server did not return it, so it cannot be shown here yet. Your entries are still here.",
        );
      }
      if (
        reloaded.scenarioId !== scenario.scenarioId ||
        reloaded.version !== scenario.version ||
        !sameScenarioContent(reloaded, scenario)
      ) {
        throw new Error(
          "The case saved on the server does not match what was sent, so it is not shown as saved. Your entries are still here.",
        );
      }
      const reloadedAnswers = answersFromScenario(reloaded);
      setAnswers(reloadedAnswers);
      baselineRef.current = reloadedAnswers;
      setRandomFields(randomFieldsOfScenario(reloaded));
      setSavedFromScenario(loadedScenario);
      setLoadedScenario(reloaded);
      setScenarioId(reloaded.scenarioId);
      setSavedScenario(reloaded);
      // The draft picker should now offer the case that was just saved.
      const listSequence = ++draftsListSequenceRef.current;
      void apiClient
        .listAuthoredScenarios()
        .then((listRaw) => {
          if (listSequence !== draftsListSequenceRef.current) {
            return;
          }
          setDrafts(draftEntriesFrom(listRaw));
          setDraftsError(null);
        })
        .catch(() => {
          if (listSequence === draftsListSequenceRef.current) {
            setDraftsError("Your saved cases could not be loaded. You can still start a new one.");
          }
        });
    } catch (error: unknown) {
      setSaveError(error instanceof Error ? error.message : "Saving did not work. Your entries are still here.");
    } finally {
      setSaving(false);
    }
  };

  const loadedChildSexOpen =
    answers.appearanceSex === undefined &&
    ((loadedScenario?.actors.find((actor) => actor.role === "patient")?.phenotype as unknown as
      | Record<string, unknown>
      | undefined)?.["gender_presentation"] as string | undefined)?.trim().toLowerCase() === "child";
  const roomFact = roomFactLine(answers.environmentId);
  const stepTitles = ["Why this case", "The patient", "Clinical details", "Check and save"];

  return (
    <section className="case-authoring-workbench new-case-flow" aria-label="New case">
      <div className="workbench-title-row">
        <div>
          <Typography.Title level={3} style={{ margin: "4px 0 0" }}>
            New case
          </Typography.Title>
          <Typography.Text type="secondary" style={{ display: "block", marginTop: 6, fontSize: 13 }}>
            These cases are synthetic, made for teaching and practice, and are not validated for grading learners.
          </Typography.Text>
          {loadedNeedsNewVersion && loadedScenario ? (
            <Typography.Text type="secondary" style={{ display: "block", marginTop: 4, fontSize: 13 }}>
              This saved case is {loadedScenario.status === "draft" ? "in review" : loadedScenario.status}, so
              saving here starts a new draft version. The saved version stays unchanged.
            </Typography.Text>
          ) : null}
        </div>
      </div>

      <Steps
        size="small"
        style={{ marginBottom: 20 }}
        current={savedScenario ? 3 : step}
        items={stepTitles.map((title) => ({ title, disabled: saving }))}
      />

      {savedScenario ? (
        <SavedCaseView scenario={savedScenario} reopenedScenario={savedFromScenario} xrBaseUrl={xrBaseUrl} wsUrl={wsUrl} onNewCase={requestNewCase} />
      ) : (
        <Card size="small">
          <h3 className="new-case-step-title" tabIndex={-1} ref={headingRef}>
            {stepTitles[step]}
          </h3>
          {step === 0 ? (
            <div>
              {draftsError ? (
                <Typography.Text type="danger" role="alert" className="new-case-error">
                  {draftsError}
                </Typography.Text>
              ) : null}
              {drafts.length > 0 ? (
                <div className="new-case-draft-row">
                  <label className="new-case-label" htmlFor="new-case-open-draft">
                    Open a saved draft
                  </label>
                  <Select
                    id="new-case-open-draft"
                    aria-label="Open a saved draft"
                    showSearch
                    optionFilterProp="label"
                    placeholder={draftsLoading ? "Loading saved cases…" : "Choose a saved case by title"}
                    value={openDraftId ?? null}
                    options={drafts.map((draft) => ({ label: draft.label, value: draft.scenarioId }))}
                    onChange={(value: string | undefined) => void openDraft(value)}
                    disabled={!apiClient || draftsLoading || drafts.length === 0 || saving}
                    allowClear
                  />
                  {loadedScenario ? (
                    <Button type="text" size="small" onClick={requestNewCase} disabled={saving}>
                      New case
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-title">
                  Case title
                </label>
                <Input
                  id="new-case-title"
                  aria-label="Case title"
                  value={answers.title}
                  disabled={saving}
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
                      disabled={saving}
                      onChange={(event) => updateListItem("objectives", index, event.target.value)}
                      placeholder="For example: Take a focused chest pain history"
                    />
                    {!(answers.objectives.length === 1 && value.trim().length === 0) ? (
                      <Button type="text" size="small" disabled={saving} onClick={() => removeListItem("objectives", index)}>
                        Remove
                      </Button>
                    ) : null}
                  </div>
                ))}
                <Button type="dashed" disabled={saving} onClick={() => update({ objectives: [...answers.objectives, ""] })}>
                  Add another objective
                </Button>
                {attempted[0] && answers.objectives.every((item) => item.trim().length === 0) ? (
                  <Typography.Text type="danger" role="alert" className="new-case-error">
                    Add at least one learning objective
                  </Typography.Text>
                ) : null}
              </div>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-good-performance">
                  What does a good performance include?
                </label>
                <Typography.Text type="secondary" className="new-case-help">
                  One thing per line, in your own words. A reviewer scores these by hand. Optional.
                </Typography.Text>
                <Input.TextArea
                  id="new-case-good-performance"
                  aria-label="What does a good performance include?"
                  rows={3}
                  value={answers.goodPerformanceText}
                  disabled={saving}
                  onChange={(event) => update({ goodPerformanceText: event.target.value })}
                  placeholder={"For example: Asks about inhaler use and triggers\nRequests a peak flow and acts on the result"}
                />
                {removedAutoScoredLabels.length > 0 ? (
                  <Typography.Text type="warning" role="status" className="new-case-help">
                    A line with automatic scoring was removed, so its marking tags are gone.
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
                  disabled={saving}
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
                  disabled={saving}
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
                  disabled={saving}
                  min={0}
                  max={130}
                  value={answers.age ?? null}
                  onChange={(value) => typeAge(typeof value === "number" ? value : undefined)}
                  onBlur={settleAge}
                  placeholder="Age in years, if it matters for this case"
                  style={{ width: "100%", maxWidth: 320 }}
                />
                <Typography.Text type="secondary" className="new-case-help">
                  Optional.
                </Typography.Text>
                {ageClearedNotice ? (
                  <Typography.Text type="warning" role="status" className="new-case-help">
                    Some answers were cleared because the age changed.
                  </Typography.Text>
                ) : null}
              </div>

              <section aria-label="What the patient looks like" className="new-case-appearance">
                <Typography.Title level={4} style={{ margin: "4px 0 8px" }}>
                  What the patient looks like
                </Typography.Title>
                <Typography.Text type="secondary" className="new-case-help" style={{ marginBottom: 12 }}>
                  Everything here is optional. Anything you leave blank stays open — you can still save, and the
                  case will say what is still open.
                </Typography.Text>
                <div className="new-case-appearance-grid">
                  <div className="new-case-field">
                    <label className="new-case-label" htmlFor="new-case-sex">
                      Sex (as the student sees the patient)
                    </label>
                    <Select
                      id="new-case-sex"
                      aria-label="Sex"
                      placeholder="Not described yet"
                      allowClear
                      disabled={saving}
                      style={{ width: "100%" }}
                      value={answers.appearanceSex}
                      options={[...APPEARANCE_SEX_OPTIONS]}
                      onChange={(value: AppearanceSexAnswer | undefined) => { forgetRandomField("sex"); update({ appearanceSex: value }); }}
                    />
                    {loadedChildSexOpen ? (
                      <Typography.Text type="secondary" className="new-case-help">
                        Sex is still open for this case.
                      </Typography.Text>
                    ) : null}
                  </div>

                  <div className="new-case-field">
                    <label className="new-case-label" htmlFor="new-case-build">
                      Build
                    </label>
                    <Select
                      id="new-case-build"
                      aria-label="Build"
                      placeholder="Not described yet"
                      allowClear
                      disabled={saving}
                      style={{ width: "100%" }}
                      value={answers.appearanceBuild}
                      options={[...APPEARANCE_BUILD_OPTIONS]}
                      onChange={(value: AppearanceBuildAnswer | undefined) => { forgetRandomField("build"); update({ appearanceBuild: value }); }}
                    />
                  </div>

                  <div className="new-case-field">
                    <label className="new-case-label" htmlFor="new-case-skin-tone">
                      Skin tone
                    </label>
                    <Select
                      id="new-case-skin-tone"
                      aria-label="Skin tone"
                      placeholder="Not described yet"
                      allowClear
                      disabled={saving}
                      style={{ width: "100%" }}
                      value={answers.skinTone}
                      options={PATIENT_SKIN_TONE_OPTIONS.filter(
                        (option) => appearanceAgeBand(answers.age) !== "adult" || option.value !== "warm_light_child",
                      ).map((option) => ({ value: option.value, label: option.label }))}
                      optionRender={(option) => {
                        const swatch = PATIENT_SKIN_TONE_OPTIONS.find((tone) => tone.value === option.value)?.swatch;
                        return (
                          <span>
                            <span
                              aria-hidden="true"
                              style={{
                                display: "inline-block",
                                width: 14,
                                height: 14,
                                borderRadius: 3,
                                border: "1px solid rgba(0,0,0,0.25)",
                                backgroundColor: swatch,
                                marginRight: 8,
                                verticalAlign: "-2px",
                              }}
                            />
                            {option.label}
                          </span>
                        );
                      }}
                      labelRender={(props) => {
                        const swatch = PATIENT_SKIN_TONE_OPTIONS.find((tone) => tone.value === props.value)?.swatch;
                        return (
                          <span>
                            <span
                              aria-hidden="true"
                              style={{
                                display: "inline-block",
                                width: 14,
                                height: 14,
                                borderRadius: 3,
                                border: "1px solid rgba(0,0,0,0.25)",
                                backgroundColor: swatch,
                                marginRight: 8,
                                verticalAlign: "-2px",
                              }}
                            />
                            {props.label}
                          </span>
                        );
                      }}
                      onChange={(value: string | undefined) => {
                        forgetRandomField("skinTone");
                        update({ skinTone: value, skinToneChosenAtRandom: false });
                      }}
                    />
                  </div>

                  <div className="new-case-field">
                    <label className="new-case-label" htmlFor="new-case-hair-color">
                      Hair colour
                    </label>
                    <Select
                      id="new-case-hair-color"
                      aria-label="Hair colour"
                      placeholder="Not described yet"
                      allowClear
                      disabled={saving}
                      style={{ width: "100%" }}
                      value={answers.hairColor}
                      options={[...hairColourOptionsFor(answers.age)]}
                      onChange={(value: string | undefined) => { forgetRandomField("hairColor"); update({ hairColor: value }); }}
                    />
                  </div>

                  <div className="new-case-field">
                    <label className="new-case-label" htmlFor="new-case-hair-style">
                      Hair style
                    </label>
                    <Select
                      id="new-case-hair-style"
                      aria-label="Hair style"
                      placeholder="Not described yet"
                      allowClear
                      disabled={saving}
                      style={{ width: "100%" }}
                      value={answers.hairStyle}
                      options={[...hairStyleOptionsFor(answers.age, answers.appearanceSex)]}
                      onChange={(value: string | undefined) => { forgetRandomField("hairStyle"); update({ hairStyle: value }); }}
                    />
                  </div>

                  <div className="new-case-field">
                    <label className="new-case-label" htmlFor="new-case-height">
                      Height (cm)
                    </label>
                    <InputNumber
                      id="new-case-height"
                      aria-label="Height"
                      disabled={saving}
                      min={0}
                      max={250}
                      value={answers.heightCm ?? null}
                      onChange={(value) => { forgetRandomField("heightCm"); update({ heightCm: typeof value === "number" ? value : undefined }); }}
                      placeholder="Height in centimetres"
                      style={{ width: "100%" }}
                    />
                    {answers.heightCm !== undefined && !heightFitsAge(answers.heightCm, answers.age) ? (
                      <Typography.Text type="warning" role="status" className="new-case-help">
                        This height does not fit the age, so it will not be saved.
                      </Typography.Text>
                    ) : null}
                  </div>

                  <div className="new-case-field">
                    <label className="new-case-label" htmlFor="new-case-clothes">
                      Clothes
                    </label>
                    <Select
                      id="new-case-clothes"
                      aria-label="Clothes"
                      placeholder="Not described yet"
                      allowClear
                      disabled={saving}
                      style={{ width: "100%" }}
                      value={answers.clothes}
                      options={APPEARANCE_CLOTHES_OPTIONS.filter((option) =>
                        appearanceAgeBand(answers.age) === "child"
                          ? option.value !== "gown"
                          : appearanceAgeBand(answers.age) === "adult"
                            ? option.value !== "exam_tshirt"
                            : true,
                      )}
                      onChange={(value: AppearanceClothesAnswer | undefined) => { forgetRandomField("clothes"); update({ clothes: value }); }}
                    />
                  </div>
                </div>
                <Space wrap>
                  <Button disabled={saving} onClick={chooseRestForMe}>
                    Choose the rest for me
                  </Button>
                  {randomAppearanceLine(randomFields) ? (
                    <Typography.Text type="secondary">{randomAppearanceLine(randomFields)}</Typography.Text>
                  ) : answers.skinToneChosenAtRandom ? (
                    <Typography.Text type="secondary">Skin tone was chosen at random.</Typography.Text>
                  ) : null}
                </Space>
              </section>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-demeanor">
                  How they come across
                </label>
                <Input
                  id="new-case-demeanor"
                  aria-label="How they come across"
                  value={answers.demeanor}
                  disabled={saving}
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
                  disabled={saving}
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
                  Things the patient knows but only says when the learner asks. Learners never see these in the preview.
                </Typography.Text>
                {answers.hiddenFacts.map((value, index) => (
                  <div className="new-case-list-row" key={index}>
                    <Input
                      id={index === 0 ? "new-case-hidden-facts" : undefined}
                      aria-label="Hidden fact"
                      value={value}
                      disabled={saving}
                      onChange={(event) => updateListItem("hiddenFacts", index, event.target.value)}
                      placeholder="For example: The pain started while walking upstairs."
                    />
                    {!(answers.hiddenFacts.length === 1 && value.trim().length === 0) ? (
                      <Button type="text" size="small" disabled={saving} onClick={() => removeListItem("hiddenFacts", index)}>
                        Remove
                      </Button>
                    ) : null}
                  </div>
                ))}
                <Button type="dashed" disabled={saving} onClick={() => update({ hiddenFacts: [...answers.hiddenFacts, ""] })}>
                  Add a hidden fact
                </Button>
              </div>

              <div className="new-case-field">
                <label className="new-case-label" htmlFor="new-case-clinical-diagnosis">
                  Diagnosis
                </label>
                <Typography.Text type="secondary" className="new-case-help">
                  What is really wrong, for the learner to work out. The patient does not know it, so nobody in the
                  case can say it. Add each name for it on its own line, and leave out conditions the patient already
                  knows they have. Learners do not see this.
                </Typography.Text>
                <Input.TextArea
                  id="new-case-clinical-diagnosis"
                  value={answers.clinicalDiagnosisText}
                  disabled={saving}
                  autoSize={{ minRows: 2 }}
                  onChange={(event) => update({ clinicalDiagnosisText: event.target.value })}
                  placeholder={"For example: Burst appendix\nAppendicitis"}
                />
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
                  disabled={saving}
                  style={{ width: "100%" }}
                  value={answers.equipment}
                  onChange={(value: string[]) => update({ equipment: value })}
                />
                <Typography.Text type="secondary" className="new-case-help">
                  Anything that should be in the room, such as a monitor or an ECG machine.
                </Typography.Text>
              </div>
              {patientId && (
                <PatientDialogue patientId={patientId} value={answers.dialogue} disabled={saving}
                  castIds={builtScenario.actors.map(actor => actor.actorId)}
                  hasShippedReplies={scenarioDialogueSeedBank.some(entry => entry.scenarioId === builtScenario.scenarioId)}
                  onChange={dialogue => update({ dialogue })} />
              )}
            </div>
          ) : null}

          {step === 2 ? (
            <div>
              <Typography.Paragraph type="secondary">
                The clinical content a reviewer reads before approving this case. Everything here is optional —
                leave blank anything you have not written yet, and nothing on this step stops you saving.
                Learners do not see these details.
              </Typography.Paragraph>
              {(
                [
                  ["clinicalHistoryText", "History", "new-case-clinical-history", "For example: Wheeze overnight; blue inhaler not helping"],
                  ["clinicalMedicationsText", "Medicines", "new-case-clinical-medications", "For example: Salbutamol reliever inhaler, used twice last night"],
                  ["clinicalAllergiesText", "Allergies", "new-case-clinical-allergies", "For example: Penicillin — rash"],
                ] as const
              ).map(([field, label, fieldId, placeholder]) => (
                <div className="new-case-field" key={field}>
                  <label className="new-case-label" htmlFor={fieldId}>
                    {label}
                  </label>
                  <Typography.Text type="secondary" className="new-case-help">
                    One item per line. Optional.
                  </Typography.Text>
                  <Input.TextArea
                    id={fieldId}
                    aria-label={label}
                    rows={3}
                    value={answers[field as ClinicalTextField]}
                    disabled={saving}
                    onChange={(event) => update({ [field]: event.target.value } as Partial<FlowAnswers>)}
                    placeholder={placeholder}
                  />
                </div>
              ))}

              <div className="new-case-field">
                <Typography.Text strong className="new-case-label">
                  First vital signs
                </Typography.Text>
                <Typography.Text type="secondary" className="new-case-help">
                  The first set of observations, if you have them. Each field is optional — anything left blank
                  stays “not charted”.
                </Typography.Text>
                <div className="new-case-vitals-grid">
                  {(
                    [
                      ["systolicMmHg", "Systolic blood pressure (mmHg)", "new-case-systolic"],
                      ["diastolicMmHg", "Diastolic blood pressure (mmHg)", "new-case-diastolic"],
                      ["heartRateBpm", "Heart rate (bpm)", "new-case-heart-rate"],
                      ["respiratoryRateBpm", "Breathing rate (breaths/min)", "new-case-breathing-rate"],
                      ["temperatureC", "Temperature (°C)", "new-case-temperature"],
                      ["spo2Percent", "Oxygen saturation (%)", "new-case-spo2"],
                    ] as const
                  ).map(([field, label, fieldId]) => (
                    <div className="new-case-vital-field" key={field}>
                      <label className="new-case-label" htmlFor={fieldId}>
                        {label}
                      </label>
                      <InputNumber
                        id={fieldId}
                        aria-label={label}
                        disabled={saving}
                        min={0}
                        step={field === "temperatureC" ? 0.1 : 1}
                        value={answers.initialVitals[field] ?? null}
                        onChange={(value) =>
                          update({
                            initialVitals: {
                              ...answers.initialVitals,
                              [field]: typeof value === "number" ? value : undefined,
                            },
                          })
                        }
                        style={{ width: "100%" }}
                      />
                    </div>
                  ))}
                </div>
              </div>

              {(
                [
                  ["clinicalExaminationText", "Examination findings", "new-case-clinical-examination", "For example: Fine crackles at both bases"],
                  ["clinicalInvestigationsText", "Test results", "new-case-clinical-investigations", "For example: ECG requested — sinus tachycardia"],
                ] as const
              ).map(([field, label, fieldId, placeholder]) => (
                <div className="new-case-field" key={field}>
                  <label className="new-case-label" htmlFor={fieldId}>
                    {label}
                  </label>
                  <Typography.Text type="secondary" className="new-case-help">
                    One item per line. Optional.
                  </Typography.Text>
                  <Input.TextArea
                    id={fieldId}
                    aria-label={label}
                    rows={3}
                    value={answers[field as ClinicalTextField]}
                    disabled={saving}
                    onChange={(event) => update({ [field]: event.target.value } as Partial<FlowAnswers>)}
                    placeholder={placeholder}
                  />
                </div>
              ))}
            </div>
          ) : null}

          {step === 3 ? (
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
                <SummaryRow label="Room" value={roomNameLine(answers.environmentId) ?? "Not chosen yet"} />
                <SummaryRow
                  label="Patient"
                  value={
                    answers.patientName.trim().length > 0
                      ? `${answers.patientName}${typeof answers.age === "number" ? `, age ${answers.age}` : ""}`
                      : "Not added yet"
                  }
                />
                <AppearanceFactRows
                  phenotype={builtScenario.actors.find((actor) => actor.role === "patient")?.phenotype}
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
                <DialogueSummary scenario={builtScenario} />
                <SummaryListRow label="History" items={builtScenario.clinical?.history} />
                <SummaryListRow label="Medicines" items={builtScenario.clinical?.medications} />
                <SummaryListRow label="Allergies" items={builtScenario.clinical?.allergies} />
                <SummaryRow
                  label="First vital signs"
                  value={clinicalInitialVitalsText(builtScenario.clinical?.initialVitals) ?? "Not written yet"}
                />
                <SummaryListRow label="Examination findings" items={builtScenario.clinical?.examination} />
                <SummaryListRow label="Test results" items={builtScenario.clinical?.investigations} />
                <SummaryListRow label="Diagnosis" items={builtScenario.clinical?.diagnosis} />
                <SummaryListRow
                  label="What does a good performance include?"
                  items={goodPerformanceLinesOf(builtScenario)}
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
                          aria-disabled={saving || undefined}
                          onClick={(event) => {
                            event.preventDefault();
                            if (!saving) {
                              jumpToField(item);
                            }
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
              <Button disabled={saving} onClick={() => setStep(step - 1)}>
                Back
              </Button>
            ) : null}
            {step < 3 ? (
              <Button
                type="primary"
                disabled={saving}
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
        open={pendingConfirmation !== null}
        onCancel={cancelPending}
        footer={[
          <Button key="stay" onClick={cancelPending}>
            Stay here
          </Button>,
          <Button key="leave" type="primary" danger onClick={confirmPending}>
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

function AppearanceFactRows({
  phenotype,
  heading = false,
}: {
  phenotype: Scenario["actors"][number]["phenotype"];
  heading?: boolean;
}): ReactElement {
  const facts = appearanceFactsOf(phenotype);
  return (
    <div className="new-case-summary-row">
      {heading ? (
        <Typography.Title level={4} style={{ margin: "4px 0 8px" }}>
          What the patient looks like
        </Typography.Title>
      ) : (
        <Typography.Text strong>What the patient looks like</Typography.Text>
      )}
      <ul className="new-case-summary-list">
        {facts.map((fact) => (
          <li key={fact.label}>
            {fact.label}: {fact.value}
          </li>
        ))}
      </ul>
    </div>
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

function SummaryListRow({ label, items }: { label: string; items: readonly string[] | undefined }): ReactElement {
  const present = (items ?? []).filter((item) => item.trim().length > 0);
  return (
    <div className="new-case-summary-row">
      <Typography.Text strong>{label}</Typography.Text>
      {present.length > 0 ? (
        <ul className="new-case-summary-list">
          {present.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      ) : (
        <Typography.Paragraph type="secondary">Not written yet</Typography.Paragraph>
      )}
    </div>
  );
}

/** Fallback words for a row that arrived without its list label. */
function equipmentItemName(id: string): string {
  return id.replace(/_equipment$/u, "").replaceAll("_", " ");
}

function SavedCaseView({
  scenario,
  reopenedScenario,
  xrBaseUrl,
  wsUrl,
  onNewCase,
}: {
  scenario: Scenario;
  /** U10: the case reopened to make this save, when there was one. */
  reopenedScenario?: Scenario | null;
  xrBaseUrl?: string | undefined;
  wsUrl?: string | null | undefined;
  onNewCase: () => void;
}): ReactElement {
  const learner = useMemo(() => createLearnerScenarioView(scenario), [scenario]);
  const patient = learner.actors.find((actor) => actor.role === "patient");
  const roomName =
    roomNameLine(learner.environment?.environmentId) ?? learner.environment?.name ?? "Room to be chosen";
  const equipment = learner.equipment ?? [];

  // U10: the room link is for an approved, complete case. Saving a
  // reopened approved case starts a new draft version, so an unchanged
  // re-save of that approved case keeps the link too — the room opens
  // the approved version of the same case.
  const savedApprovedComplete = isApprovedAndCompleteScenario(scenario);
  const reopenedApprovedCompleteUnchanged =
    reopenedScenario != null &&
    reopenedScenario.scenarioId === scenario.scenarioId &&
    isApprovedAndCompleteScenario(reopenedScenario) &&
    sameScenarioContentExceptFork(reopenedScenario, scenario);
  const tryCaseInRoomUrl =
    savedApprovedComplete || reopenedApprovedCompleteUnchanged
      ? buildTryCaseInRoomUrl(xrBaseUrl, scenario.scenarioId, wsUrl)
      : null;
  const showTryAfterReviewLine = !savedApprovedComplete && !reopenedApprovedCompleteUnchanged;

  // One projection row carries both the blockers below and the per-phrase
  // equipment binding shown in the learner preview.
  const planningRow = useMemo(
    () => buildDynamicEncounterFactoryPlanningProjection([scenario], scenario.scenarioId).scenarios[0],
    [scenario],
  );

  const nextSteps = useMemo((): { links: NextStep[]; team: string[]; reviewHref: string | null } => {
    const row = planningRow;
    const links: NextStep[] = [];
    const team: string[] = [];
    for (const blocker of row?.factoryPlanningMetadataBlockers ?? []) {
      // U9: the appearance line below is worded from the factory entry
      // assessment of the saved phenotype, not from the asset-need blocker.
      if (blocker === "character_asset_need_missing") {
        continue;
      }
      const step = NEXT_STEP_BY_BLOCKER[blocker];
      if (step?.section) {
        if (!links.some((item) => item.text === step.text)) {
          links.push(step);
        }
      } else {
        const plain = step?.text ?? "More preparation is needed for this case.";
        if (!team.includes(plain)) {
          team.push(plain);
        }
      }
    }
    const reviewHref =
      scenario.status !== "approved"
        ? `/scenarios/${scenario.scenarioId}?version=${scenario.version}#faculty-review`
        : null;
    const savedPatient = scenario.actors.find((actor) => actor.role === "patient");
    const appearanceAssessment = assessPatientAppearance(savedPatient?.phenotype);
    const appearanceLine = appearanceAssessment.accepted
      ? "The patient's appearance is described; the team still has to build it"
      : `The patient's appearance still needs to be described: missing ${appearanceAssessment.missingEntryItems.join(", ")}.`;
    return { links, team: [appearanceLine, ...team], reviewHref };
  }, [planningRow, scenario]);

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
            <Typography.Paragraph>{roomName}</Typography.Paragraph>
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
              {/* One line per authored phrase, in the author's own words:
                  found, found but not placed in this room, more than one
                  possible item, not available, or deliberately left out.
                  Item words come from the room equipment list label on the
                  row, never from the item id. Nothing is dropped silently. */}
              <ul className="new-case-summary-list" aria-label="Equipment in the room">
                {(planningRow?.equipmentBindingRows ?? []).map((row) => (
                  <li key={row.authoredPhrase}>
                    {row.authoredPhrase}:{" "}
                    {row.status === "found"
                      ? `found (${row.boundEquipmentLabel ?? equipmentItemName(row.boundEquipmentId ?? "")})`
                      : row.status === "found_not_placed"
                        ? `in the app, but this case does not add it to the room yet (${row.boundEquipmentLabel ?? equipmentItemName(row.boundEquipmentId ?? "")})`
                        : row.status === "ambiguous"
                          ? `more than one possible item (${row.candidateEquipmentLabels.map((label, index) => label ?? equipmentItemName(row.candidateEquipmentIds[index] ?? "")).join(", ")})`
                          : row.status === "intentionally_absent"
                            ? "deliberately left out"
                            : "not available"}
                  </li>
                ))}
              </ul>
              {(planningRow?.equipmentBindingWarnings ?? []).length > 0 ? (
                <Typography.Text type="warning" role="status">
                  Some equipment phrases have no item yet:{" "}
                  {(planningRow?.equipmentBindingWarnings ?? []).join(", ")}.
                </Typography.Text>
              ) : null}
            </div>
          ) : null}
          <Typography.Paragraph type="secondary">
            Facts the patient only tells when asked are not shown here. Kept out of the learner&apos;s view. The
            clinical details below are also kept out of the learner&apos;s view.
          </Typography.Paragraph>
        </section>
      </Card>

      <Card size="small" style={{ marginBottom: 16 }}>
        <section aria-label="What the patient looks like">
          <AppearanceFactRows
            heading
            phenotype={scenario.actors.find((actor) => actor.role === "patient")?.phenotype}
          />
          {typeof scenario.actors.find((actor) => actor.role === "patient")?.phenotype?.skin_tone_selection_seed ===
          "string" ? (
            <Typography.Paragraph type="secondary">Skin tone was chosen at random.</Typography.Paragraph>
          ) : null}
        </section>
      </Card>

      <Card size="small" style={{ marginBottom: 16 }}>
        <section aria-label="Clinical details and good performance">
          <Typography.Title level={4}>Clinical details and good performance</Typography.Title>
          <Typography.Paragraph type="secondary">
            For you and the reviewer — not part of what the learner meets above.
          </Typography.Paragraph>
          <DialogueSummary scenario={scenario} />
          <SummaryListRow label="History" items={scenario.clinical?.history} />
          <SummaryListRow label="Medicines" items={scenario.clinical?.medications} />
          <SummaryListRow label="Allergies" items={scenario.clinical?.allergies} />
          <SummaryRow
            label="First vital signs"
            value={clinicalInitialVitalsText(scenario.clinical?.initialVitals) ?? "Not written yet"}
          />
          <SummaryListRow label="Examination findings" items={scenario.clinical?.examination} />
          <SummaryListRow label="Test results" items={scenario.clinical?.investigations} />
          <SummaryListRow label="Diagnosis" items={scenario.clinical?.diagnosis} />
          <SummaryListRow
            label="What does a good performance include?"
            items={goodPerformanceLinesOf(scenario)}
          />
        </section>
      </Card>

      <Card size="small" style={{ marginBottom: 16 }}>
        <section aria-label="Next steps for this case">
          <Typography.Title level={4}>Next steps for this case</Typography.Title>
          <ol className="new-case-summary-list">
            <li>Faculty review.</li>
            <li>The team prepares the patient&apos;s appearance and the room.</li>
            <li>Students can use it.</li>
          </ol>
          {tryCaseInRoomUrl !== null ? (
            <Typography.Paragraph>
              <a href={tryCaseInRoomUrl} target="_blank" rel="noopener">
                Try this case in the room
              </a>
            </Typography.Paragraph>
          ) : null}
          <Typography.Paragraph>
            <Link to={`/recipe/${scenario.scenarioId}/check`}>Check the recipe</Link>
          </Typography.Paragraph>
          {showTryAfterReviewLine ? (
            <Typography.Paragraph type="secondary">You can try this case in the room after faculty review.</Typography.Paragraph>
          ) : null}
          {nextSteps.links.length > 0 || nextSteps.reviewHref ? (
            <ul className="new-case-summary-list">
              {nextSteps.links.map((item) => (
                <li key={item.text}>
                  <Link to="/authoring" state={{ scenario, section: item.section }}>
                    {item.text}
                  </Link>
                </li>
              ))}
              {nextSteps.reviewHref ? (
                <li>
                  <Link to={nextSteps.reviewHref}>Send to faculty review</Link>
                  {" — this case is a draft and needs faculty review and approval before learners use it."}
                </li>
              ) : null}
            </ul>
          ) : null}
          {nextSteps.team.length > 0 ? (
            <>
              <Typography.Text strong>Done by the team later</Typography.Text>
              <ul className="new-case-summary-list">
                {nextSteps.team.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}
          {nextSteps.links.length === 0 && nextSteps.team.length === 0 && !nextSteps.reviewHref ? (
            <Typography.Paragraph type="secondary">Nothing from this check is outstanding.</Typography.Paragraph>
          ) : null}
        </section>
      </Card>

      <Space wrap>
        <Link to="/authoring" state={{ scenario }}>
          <Button type="primary">Add more detail</Button>
        </Link>
        <Button onClick={onNewCase}>New case</Button>
      </Space>
    </div>
  );
}

function DialogueSummary({ scenario }: { scenario: Scenario }) {
  const dialogue = scenario.dialogue;
  if (!dialogue) return null;
  return (
    <SummaryListRow label="Room dialogue" items={[
      ...dialogue.seeds.map(seed => `${seed.utterancePhrases.join(" / ")} → ${seed.caption}`),
      ...(dialogue.utteranceFallback ? [`No match → ${dialogue.utteranceFallback.line}`] : []),
    ]} />
  );
}
