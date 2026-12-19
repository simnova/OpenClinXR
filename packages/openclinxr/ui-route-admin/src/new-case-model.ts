import { ENVIRONMENT_SHELL_DESCRIPTORS } from "@openclinxr/asset-registry";
import type { ActorCard, Scenario } from "@openclinxr/shared-schemas";
import {
  authoredEnvironment,
  createActorDraft,
  createEmptyScenarioDraft,
  mergeFormValuesIntoScenario,
  scenarioToFormValues,
} from "./case-authoring-model.js";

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
  environmentId?: string | undefined;
  /** Patient display name. Blank keeps the placeholder name. */
  patientName?: string;
  /** Patient age in years, stored on the patient phenotype. Optional. */
  age?: number | undefined;
  /** How the patient comes across (stage direction, not spoken words). */
  demeanor?: string;
  /** The patient's first spoken sentence. */
  openingSentence?: string;
  /** Facts the learner must elicit; stored under the draft hidden-fact policy. */
  hiddenFacts?: readonly string[];
  /** Equipment names needed in the room. */
  equipment?: readonly string[];
  /**
   * The clinician's clinical block (U6). Key presence matters on an edit:
   * passing the key (even with an empty block) replaces/clears the loaded
   * case's block; omitting it leaves the loaded block untouched.
   */
  clinical?: NewCaseClinicalAnswers;
  /**
   * "What does a good performance include?" — one line per item. Each line
   * becomes (or edits) a reviewRubric row a reviewer scores by hand. On an
   * edit, loaded rows keep their id and requiredTraceTags. When given (even
   * empty), lines the author removed remove their rows.
   */
  goodPerformance?: readonly string[];
};

/** Clinical answers in the same shape as the stored block, lists readonly-friendly. */
export type NewCaseClinicalAnswers = {
  history?: readonly string[] | undefined;
  medications?: readonly string[] | undefined;
  allergies?: readonly string[] | undefined;
  initialVitals?:
    | {
        systolicMmHg?: number | undefined;
        diastolicMmHg?: number | undefined;
        heartRateBpm?: number | undefined;
        respiratoryRateBpm?: number | undefined;
        temperatureC?: number | undefined;
        spo2Percent?: number | undefined;
      }
    | undefined;
  examination?: readonly string[] | undefined;
  investigations?: readonly string[] | undefined;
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
/** Prefix for rubric rows minted from "What does a good performance include?" lines. */
export const GOOD_PERFORMANCE_RUBRIC_ID_PREFIX = "good_performance_";

/**
 * Clean a clinician's clinical block for storage: trim list entries, drop
 * blanks, keep only finite vital signs. An all-empty block cleans to
 * undefined — absent means not written, so clearing every field removes
 * the block rather than storing empty husks. Range checking stays with
 * validateScenario (plain-word messages), never silently clamped here.
 */
export function cleanClinicalBlock(clinical: NewCaseClinicalAnswers | undefined): Scenario["clinical"] {
  if (clinical === undefined || clinical === null) {
    return undefined;
  }
  const block: NonNullable<Scenario["clinical"]> = {};
  for (const field of ["history", "medications", "allergies", "examination", "investigations"] as const) {
    const entries = cleanStrings(clinical[field]);
    if (entries.length > 0) {
      block[field] = entries;
    }
  }
  const vitals = clinical.initialVitals;
  if (vitals) {
    const cleaned: NonNullable<NonNullable<Scenario["clinical"]>["initialVitals"]> = {};
    for (const field of [
      "systolicMmHg",
      "diastolicMmHg",
      "heartRateBpm",
      "respiratoryRateBpm",
      "temperatureC",
      "spo2Percent",
    ] as const) {
      const value = vitals[field];
      if (typeof value === "number" && Number.isFinite(value)) {
        cleaned[field] = value;
      }
    }
    if (Object.keys(cleaned).length > 0) {
      block.initialVitals = cleaned;
    }
  }
  return Object.keys(block).length > 0 ? block : undefined;
}

function mintGoodPerformanceRubricId(label: string, taken: ReadonlySet<string>): string {
  const slug = cleanIdPart(label).slice(0, 48).replace(/_+$/, "") || "row";
  const base = `${GOOD_PERFORMANCE_RUBRIC_ID_PREFIX}${slug}`;
  let candidate = base;
  let suffix = 2;
  while (taken.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function goodPerformanceRow(label: string, taken: ReadonlySet<string>): Scenario["reviewRubric"][number] {
  return { rubricId: mintGoodPerformanceRubricId(label, taken), label, requiredTraceTags: [] };
}

function rubricWords(line: string): string[] {
  return line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * True when at least half of the words match in both directions: the shared
 * words (counted with multiplicity) are at least half of the loaded line's
 * words AND at least half of the new line's words. "Request an ECG" ->
 * "Request an ECG urgently" passes; "Request an ECG" -> "Check inhaler
 * technique" (nothing shared) does not.
 */
function atLeastHalfWordsShared(before: string, after: string): boolean {
  const beforeWords = rubricWords(before);
  const afterWords = rubricWords(after);
  if (beforeWords.length === 0 || afterWords.length === 0) {
    return false;
  }
  const remaining = new Map<string, number>();
  for (const word of beforeWords) {
    remaining.set(word, (remaining.get(word) ?? 0) + 1);
  }
  let shared = 0;
  for (const word of afterWords) {
    const count = remaining.get(word) ?? 0;
    if (count > 0) {
      shared += 1;
      remaining.set(word, count - 1);
    }
  }
  return shared * 2 >= beforeWords.length && shared * 2 >= afterWords.length;
}

/**
 * Reconcile "What does a good performance include?" lines against a loaded
 * case's rubric. Opening rows (the encounter_opening row the builder owns)
 * are preserved untouched. Tags never move to a different line (U6c): a
 * loaded row keeps its id and requiredTraceTags only while its line is
 * unchanged, or when exactly one line changed at the same position, all
 * others are unchanged and at least half of its words are the same (see
 * {@link atLeastHalfWordsShared}). Otherwise the old row goes and the new
 * line is a new row without tags — tags are never derived from free text,
 * and a new line is never bound to the first unused loaded row. A removed
 * line removes its row; a brand-new line mints a manual row with an empty
 * tag list. Row order of loaded rows is preserved; new rows are appended.
 */
export function reconcileGoodPerformanceRubric(
  baseRubric: Scenario["reviewRubric"],
  linesInput: readonly string[],
): Scenario["reviewRubric"] {
  const lines = cleanStrings(linesInput);
  const openingRows = baseRubric.filter((row) => row.rubricId === NEW_CASE_OPENING_TRACE_TAG);
  const otherRows = baseRubric.filter((row) => row.rubricId !== NEW_CASE_OPENING_TRACE_TAG);
  const taken = new Set([
    ...baseRubric.map((row) => row.rubricId),
  ]);
  const assignedSource = new Map<number, number>(); // line index -> otherRows index
  const usedSources = new Set<number>();

  // Pass 1: exact label matches keep their row.
  lines.forEach((line, lineIndex) => {
    const sourceIndex = otherRows.findIndex((row, index) => !usedSources.has(index) && row.label === line);
    if (sourceIndex >= 0) {
      assignedSource.set(lineIndex, sourceIndex);
      usedSources.add(sourceIndex);
    }
  });
  // Pass 2 (U6c): the ONLY edit that keeps a loaded row's id and tags is a
  // single line changed at the same position, with every other overlapping
  // line unchanged, neither side of the change appearing as an exact line
  // elsewhere, and at least half of its words the same. Every other
  // unmatched line is a new row without tags (pass 1's exact matches and
  // trailing appends included) — there is no first-unused-row fallback, so
  // deleting "Request an ECG" and adding "Check inhaler technique" can
  // never move `ecg_request` onto the new sentence.
  const loadedLabels = otherRows.map((row) => row.label);
  const overlap = Math.min(lines.length, loadedLabels.length);
  const changedPositions: number[] = [];
  for (let index = 0; index < overlap; index += 1) {
    if (lines[index] !== loadedLabels[index]) {
      changedPositions.push(index);
    }
  }
  let editIndex = -1;
  // A shorter list means a line was deleted, so the one difference may be a
  // neighbour that moved up rather than an edit: no tags are carried over.
  if (changedPositions.length === 1 && lines.length >= loadedLabels.length) {
    const candidate = changedPositions[0] as number;
    const before = loadedLabels[candidate] as string;
    const after = lines[candidate] as string;
    if (!lines.includes(before) && !loadedLabels.includes(after) && atLeastHalfWordsShared(before, after)) {
      editIndex = candidate;
    }
  }
  if (editIndex >= 0 && !assignedSource.has(editIndex) && !usedSources.has(editIndex)) {
    assignedSource.set(editIndex, editIndex);
    usedSources.add(editIndex);
  }

  const reconciledBySource = new Map<number, Scenario["reviewRubric"][number]>();
  const appended: Scenario["reviewRubric"][number][] = [];
  lines.forEach((line, lineIndex) => {
    const sourceIndex = assignedSource.get(lineIndex);
    if (sourceIndex === undefined) {
      const row = goodPerformanceRow(line, taken);
      taken.add(row.rubricId);
      appended.push(row);
      return;
    }
    const source = otherRows[sourceIndex] as Scenario["reviewRubric"][number];
    reconciledBySource.set(sourceIndex, {
      rubricId: source.rubricId,
      label: line,
      requiredTraceTags: [...source.requiredTraceTags],
    });
  });

  const result: Scenario["reviewRubric"] = [];
  let otherIndex = 0;
  for (const row of baseRubric) {
    if (row.rubricId === NEW_CASE_OPENING_TRACE_TAG) {
      result.push({ ...row, requiredTraceTags: [...row.requiredTraceTags] });
    } else {
      const reconciled = reconciledBySource.get(otherIndex);
      if (reconciled) {
        result.push(reconciled);
      }
      otherIndex += 1;
    }
  }
  result.push(...appended);
  return result;
}

function goodPerformanceRowsForLines(
  linesInput: readonly string[] | undefined,
): Scenario["reviewRubric"] {
  const taken = new Set([NEW_CASE_OPENING_TRACE_TAG]);
  return cleanStrings(linesInput).map((line) => {
    const row = goodPerformanceRow(line, taken);
    taken.add(row.rubricId);
    return row;
  });
}

/**
 * The good-performance lines a loaded case shows in the guided flow: every
 * rubric row except the builder-owned opening row, in case order.
 */
export function goodPerformanceLinesOf(scenario: Scenario): string[] {
  return scenario.reviewRubric
    .filter((row) => row.rubricId !== NEW_CASE_OPENING_TRACE_TAG)
    .map((row) => row.label);
}

/**
 * Labels of loaded good-performance rows that carried automatic scoring
 * (a non-empty requiredTraceTags list) and no longer survive in the next
 * rubric — the author removed the line, or rewrote it past the keep-tags
 * rule in {@link reconcileGoodPerformanceRubric}. The builder-owned opening
 * row is not a good-performance line, so it never counts here.
 */
export function removedAutoScoredGoodPerformanceLabels(
  baseRubric: Scenario["reviewRubric"],
  nextRubric: Scenario["reviewRubric"],
): string[] {
  const survivingIds = new Set(nextRubric.map((row) => row.rubricId));
  return baseRubric
    .filter(
      (row) =>
        row.rubricId !== NEW_CASE_OPENING_TRACE_TAG &&
        row.requiredTraceTags.length > 0 &&
        !survivingIds.has(row.rubricId),
    )
    .map((row) => row.label);
}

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
  const clinical = "clinical" in answers ? cleanClinicalBlock(answers.clinical) : undefined;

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
      ...goodPerformanceRowsForLines(answers.goodPerformance),
    ],
    ...(environmentId.length > 0 ? { environment: authoredEnvironment(environmentId) } : {}),
    ...(equipment.length > 0 ? { equipment } : {}),
    ...(clinical ? { clinical } : {}),
  };
  return scenario;
}

/** The patient is the actor whose role is patient — never simply the first actor. */
export function patientActorOf(scenario: Scenario): ActorCard | undefined {
  return scenario.actors.find((actor) => actor.role === "patient");
}

/**
 * True when the loaded case may no longer be saved over in place: it is
 * approved or retired, or any review gate is approved or in review. Saving
 * such a case starts a new draft version instead (see
 * {@link applyNewCaseAnswersToScenario}), mirroring the lifecycle rule that
 * sealed versions are immutable and edits fork a new draft.
 */
export function caseNeedsNewDraftVersion(scenario: Scenario): boolean {
  if (scenario.status !== "draft") {
    return true;
  }
  return Object.values(scenario.review).some((gate) => gate === "approved" || gate === "in_review");
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Save an EDIT of a loaded scenario from the guided flow's plain answers.
 *
 * The loaded scenario stays the base: the answers are laid over the form
 * values derived from it and merged back with the advanced editor's own
 * merge (`mergeFormValuesIntoScenario`), so everything the guided flow does
 * not show — other actors, voices, interactions, event schedule, rubric,
 * governance — survives untouched. Members the merge normalises (an absent
 * optional list coming back as an empty array, a habitus-only actor gaining
 * an empty touch list, the patient's unshown voice/profile/body fields) are
 * restored from the base, so an unchanged answer set returns the loaded
 * case unchanged. Only fields present in `answers` change; `age` and the
 * room follow key presence, so an explicitly cleared age removes just the
 * age and a cleared room removes the loaded environment.
 *
 * Identity: a case that is still a draft keeps its loaded version, status
 * and review state. A case that is not a draft (approved, retired, or with
 * a gate approved/in review) is never saved over: the edit becomes a new
 * draft version (version + 1, status draft, every review gate back to
 * draft), because review decisions bind to one version and promotion to
 * approved happens only through the review submit path — the loaded
 * version stays exactly as it was for that review.
 */
export function applyNewCaseAnswersToScenario(base: Scenario, answers: NewCaseAnswers = {}): Scenario {
  const values = scenarioToFormValues(base);

  if (answers.title !== undefined) {
    values.title = answers.title.trim();
  }
  if (answers.clinicalObjectives !== undefined) {
    values.clinicalObjectives = [...answers.clinicalObjectives];
  }

  const baseEnvironmentId = base.environment?.environmentId ?? "";
  const requestedEnvironmentId = answers.environmentId?.trim() ?? "";
  // Key presence, not value: an explicitly cleared room (undefined or blank)
  // is an answer that removes the room, never "never asked".
  const hasEnvironmentAnswer = "environmentId" in answers;
  const environmentChanged = hasEnvironmentAnswer && requestedEnvironmentId !== baseEnvironmentId;
  if (hasEnvironmentAnswer) {
    values.environmentId = answers.environmentId;
    if (environmentChanged) {
      // A new room must not inherit the old room's authored name/description.
      values.environmentName = undefined;
      values.environmentDescription = undefined;
      values.infinigenSeed = undefined;
    }
  }

  if (answers.equipment !== undefined) {
    values.equipment = [...answers.equipment];
  }

  let patientValue = values.actors.find((actor) => actor.role === "patient");
  if (!patientValue && patientActorOf(base) === undefined) {
    const draft = createActorDraft(1, "patient");
    patientValue = { actorId: draft.actorId, role: draft.role, displayName: draft.displayName, demeanor: "", hiddenFacts: [], touchResponses: [] };
    values.actors.push(patientValue);
  }
  if (patientValue) {
    if (answers.patientName !== undefined) {
      patientValue.displayName = answers.patientName.trim();
    }
    if (answers.demeanor !== undefined) {
      patientValue.demeanor = answers.demeanor;
    }
    if (answers.openingSentence !== undefined) {
      patientValue.openingUtterance = answers.openingSentence;
    }
    if (answers.hiddenFacts !== undefined) {
      patientValue.hiddenFacts = [...answers.hiddenFacts];
    }
    if ("age" in answers) {
      const phenotype = { ...(patientValue.phenotype ?? {}) };
      if (typeof answers.age === "number" && Number.isFinite(answers.age)) {
        phenotype.age = answers.age;
      } else {
        delete phenotype.age;
      }
      patientValue.phenotype = phenotype;
    }
  }

  const merged = mergeFormValuesIntoScenario(base, values);

  // Absence restoration: the merge always emits arrays for equipment and
  // asset needs; an absent optional list must stay absent, and equipment
  // the author cleared is removed rather than stored as an empty list.
  if (answers.equipment !== undefined && cleanStrings(answers.equipment).length === 0) {
    delete merged.equipment;
  } else if (base.equipment === undefined && (merged.equipment?.length ?? 0) === 0) {
    delete merged.equipment;
  }
  if (base.assetNeeds === undefined && (merged.assetNeeds?.length ?? 0) === 0) {
    delete merged.assetNeeds;
  }

  // U6 clinical block: key presence decides. Given (even empty), the cleaned
  // block replaces the loaded one — clearing every field removes it. Omitted
  // leaves the loaded block exactly as it was (the merge spread already
  // carried it, and an unchanged answer set returns the loaded case intact).
  if ("clinical" in answers) {
    const clinical = cleanClinicalBlock(answers.clinical);
    if (clinical === undefined) {
      delete merged.clinical;
    } else {
      merged.clinical = clinical;
    }
  }

  // U6 good performance: given lines reconcile against the loaded rubric
  // (loaded rows keep id/tags unless their line was edited or removed);
  // omitted leaves the loaded rubric untouched.
  if (answers.goodPerformance !== undefined) {
    merged.reviewRubric = reconcileGoodPerformanceRubric(base.reviewRubric, answers.goodPerformance);
  }

  // An unchanged room keeps the loaded environment object exactly.
  if (!environmentChanged) {
    if (base.environment) {
      merged.environment = cloneJson(base.environment);
    } else {
      delete merged.environment;
    }
  } else if (requestedEnvironmentId.length === 0) {
    // A cleared room stays cleared: the merge keeps the base environment on
    // an empty id, so the removal must happen here.
    delete merged.environment;
  }

  // Actors the flow does not touch (everyone but the patient) come back
  // exactly as loaded; the patient's unshown members are restored too,
  // with only age taken from the merged result.
  merged.actors = merged.actors.map((actor) => {
    const baseActor = base.actors.find((candidate) => candidate.actorId === actor.actorId);
    if (!baseActor) {
      return actor;
    }
    if (actor.role !== "patient") {
      return cloneJson(baseActor);
    }
    const restored: ActorCard = { ...actor };
    if (baseActor.ttsVoice) {
      restored.ttsVoice = baseActor.ttsVoice;
    } else {
      delete restored.ttsVoice;
    }
    if (baseActor.communicationProfile) {
      restored.communicationProfile = cloneJson(baseActor.communicationProfile);
    } else {
      delete restored.communicationProfile;
    }
    if (baseActor.bodyMechanics) {
      restored.bodyMechanics = cloneJson(baseActor.bodyMechanics);
    } else {
      delete restored.bodyMechanics;
    }
    if (baseActor.placement) {
      restored.placement = cloneJson(baseActor.placement);
    } else {
      delete restored.placement;
    }
    const phenotype = baseActor.phenotype ? { ...baseActor.phenotype } : {};
    if (typeof actor.phenotype?.age === "number") {
      phenotype.age = actor.phenotype.age;
    } else {
      delete phenotype.age;
    }
    if (Object.keys(phenotype).length > 0) {
      restored.phenotype = phenotype;
    } else {
      delete restored.phenotype;
    }
    return restored;
  });

  if (caseNeedsNewDraftVersion(base)) {
    merged.version = base.version + 1;
    merged.status = "draft";
    merged.review = { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" };
  } else {
    merged.version = base.version;
    merged.status = base.status;
    merged.review = { ...base.review };
  }
  return merged;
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
