import { ENVIRONMENT_SHELL_DESCRIPTORS } from "@openclinxr/asset-registry";
import type { Scenario } from "@openclinxr/shared-schemas";
import { authoredEnvironment, createActorDraft, createEmptyScenarioDraft } from "./case-authoring-model.js";

/**
 * Plain-answers builder for a brand-new case.
 *
 * A clinician answers in ordinary words (title, objectives, where, who the
 * patient is, what the patient says first); this module turns those answers
 * into a valid `Scenario` draft. The identity is generated ONCE here: the
 * returned scenarioId is stable for the life of the case, so retitling the
 * case later (in the form, or by rebuilding with the same scenarioId option)
 * can never mint a second identity that splits one case into two saves.
 *
 * Safety boundary: the only trace tag this builder ever asserts is
 * `encounter_opening`, plus its matching opening rubric row and the
 * governance safety-critical tag inherited from the empty draft. No other
 * safety-critical action is derived from answer text — free text such as
 * "request an ECG urgently" inside an objective never becomes a required or
 * safety-critical trace tag.
 */

/** Placeholder title used by the empty draft; counts as "no title yet". */
export const NEW_CASE_PLACEHOLDER_TITLE = "New Encounter Case";
/** Placeholder patient name from the actor builder; counts as "no name yet". */
export const NEW_CASE_PLACEHOLDER_PATIENT_NAME = "New Patient";
/** Placeholder scenario id from the empty draft; counts as "no identity yet". */
export const NEW_CASE_PLACEHOLDER_SCENARIO_ID = "new_case_v1";
/** The one trace tag a new case always requires: the patient's opening. */
export const NEW_CASE_OPENING_TRACE_TAG = "encounter_opening";

export type NewCaseAnswers = {
  /** Case title as the clinician would name it. Blank keeps the placeholder title. */
  title?: string;
  /** Teaching objectives, one string per objective. Blank entries are dropped. */
  clinicalObjectives?: readonly string[];
  /** Registered environment shell id (the picker's value, e.g. "ed_exam_bay_v1"). */
  environmentId?: string;
  /** Patient display name. Blank keeps the placeholder name. */
  patientName?: string;
  /** Patient age in years, stored on the patient phenotype. Optional. */
  age?: number;
  /** How the patient comes across (stage direction, not spoken words). */
  demeanor?: string;
  /** The patient's first spoken sentence. */
  openingSentence?: string;
  /** Facts the learner must elicit; stored under the draft hidden-fact policy. */
  hiddenFacts?: readonly string[];
  /** Equipment names needed in the room. */
  equipment?: readonly string[];
};

export type NewCaseBuildOptions = {
  /**
   * Existing scenario identity to keep when rebuilding an in-progress case.
   * When given, it wins over generation — this is what makes an id stable
   * across retitles and rebuilds.
   */
  scenarioId?: string;
  /** Deterministic suffix for tests and callers that mint the id themselves. */
  randomSuffix?: string;
};

/**
 * Mint a unique, stable scenario id from a title plus a random suffix.
 * Shape follows the bank convention (`<snake_case>_v1`) and satisfies the
 * shared ScenarioSchema id rule (a non-empty string).
 */
export function generateNewCaseScenarioId(title: string, randomSuffix?: string): string {
  const suffix = cleanIdPart(randomSuffix) || randomSuffixPart();
  const slug = cleanIdPart(title).slice(0, 48).replace(/_+$/, "");
  const base = slug.length > 0 ? slug : "new_case";
  return `${base}_${suffix}_v1`;
}

/**
 * Build a valid draft Scenario from plain answers, reusing the empty-draft
 * governance, disclosure, limitations, reviewer roles, and hidden-fact
 * policy verbatim. Version 1, status draft, one patient actor with a stable
 * actor id. Empty answers still validate (placeholder title and patient
 * name) — use {@link listMissingNewCaseRequirements} to tell the clinician
 * what is still missing.
 */
export function buildNewCaseScenario(answers: NewCaseAnswers = {}, options: NewCaseBuildOptions = {}): Scenario {
  const draft = createEmptyScenarioDraft();
  const title = answers.title?.trim() ?? "";
  const scenarioId = options.scenarioId?.trim()
    ? options.scenarioId.trim()
    : generateNewCaseScenarioId(title.length > 0 ? title : draft.title, options.randomSuffix);

  const patientDraft = createActorDraft(1, "patient");
  const patientName = answers.patientName?.trim() ?? "";
  const demeanor = answers.demeanor?.trim() ?? "";
  const openingSentence = answers.openingSentence?.trim() ?? "";
  const hiddenFacts = cleanStrings(answers.hiddenFacts);
  const age = answers.age;
  const patient: Scenario["actors"][number] = {
    actorId: patientDraft.actorId,
    role: "patient",
    displayName: patientName.length > 0 ? patientName : patientDraft.displayName,
    ...(demeanor.length > 0 ? { demeanor } : {}),
    ...(openingSentence.length > 0 ? { openingUtterance: openingSentence } : {}),
    ...(hiddenFacts.length > 0 ? { hiddenFacts } : {}),
    ...(typeof age === "number" && Number.isFinite(age) ? { phenotype: { age } } : {}),
  };

  const environmentId = answers.environmentId?.trim() ?? "";
  const equipment = cleanStrings(answers.equipment);

  const scenario: Scenario = {
    ...draft,
    scenarioId,
    version: 1,
    title: title.length > 0 ? title : draft.title,
    status: "draft",
    clinicalObjectives: cleanStrings(answers.clinicalObjectives),
    actors: [patient],
    // The opening tag stays required (inherited from the empty draft) and
    // gains its matching rubric row. Nothing else is derived from text.
    requiredTraceTags: draft.requiredTraceTags.includes(NEW_CASE_OPENING_TRACE_TAG)
      ? [...draft.requiredTraceTags]
      : [NEW_CASE_OPENING_TRACE_TAG, ...draft.requiredTraceTags],
    reviewRubric: [
      {
        rubricId: NEW_CASE_OPENING_TRACE_TAG,
        label: "Patient opening",
        requiredTraceTags: [NEW_CASE_OPENING_TRACE_TAG],
      },
    ],
    ...(environmentId.length > 0 ? { environment: authoredEnvironment(environmentId) } : {}),
    ...(equipment.length > 0 ? { equipment } : {}),
  };
  return scenario;
}

/**
 * What a clinician still needs to add before this reads as a case, in plain
 * words. This is separate from schema validity: the empty draft validates
 * against ScenarioSchema yet is still missing every item below. Placeholder
 * values from the empty draft (its default title, patient name, and scenario
 * id) count as missing, not as answers.
 */
export function listMissingNewCaseRequirements(scenario: Scenario): string[] {
  const missing: string[] = [];

  if (scenario.scenarioId.trim().length === 0 || scenario.scenarioId === NEW_CASE_PLACEHOLDER_SCENARIO_ID) {
    missing.push("Add a unique case ID");
  }
  const title = scenario.title.trim();
  if (title.length === 0 || title === NEW_CASE_PLACEHOLDER_TITLE) {
    missing.push("Add a case title");
  }
  if (cleanStrings(scenario.clinicalObjectives).length === 0) {
    missing.push("Add at least one objective");
  }
  const environmentId = scenario.environment?.environmentId.trim() ?? "";
  if (environmentId.length === 0 || ENVIRONMENT_SHELL_DESCRIPTORS[environmentId] === undefined) {
    missing.push("Choose a registered room for this case");
  }

  const patient = scenario.actors.find((actor) => actor.role === "patient");
  const patientName = patient?.displayName.trim() ?? "";
  if (patientName.length === 0 || patientName === NEW_CASE_PLACEHOLDER_PATIENT_NAME) {
    missing.push("Add the patient's name");
  }
  if ((patient?.openingUtterance?.trim() ?? "").length === 0) {
    missing.push("Write the patient's first sentence");
  }

  return missing;
}

function cleanStrings(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((value) => value.trim()).filter((value) => value.length > 0);
}

function cleanIdPart(value: string | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function randomSuffixPart(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.getRandomValues === "function") {
    const bytes = new Uint8Array(4);
    cryptoObject.getRandomValues(bytes);
    return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
}
