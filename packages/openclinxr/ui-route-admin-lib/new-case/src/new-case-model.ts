import { ENVIRONMENT_SHELL_DESCRIPTORS } from "@openclinxr/asset-registry";
import { factoryStationSchemas } from "@openclinxr/factory-station-core/catalog";
import {
  HAIR_COLOURS,
  HAIR_STYLE_MENU,
  hairAudienceGroupFor,
  hairStylesOfferedTo,
} from "@openclinxr/factory-stations/hair-menu";
import type { ActorCard, Scenario } from "@openclinxr/shared-schemas";
import { caseNeedsNewDraftVersion, forkScenarioAsNextDraft } from "@openclinxr/shared-schemas";

export { caseNeedsNewDraftVersion };
import {
  authoredEnvironment,
  createActorDraft,
  createEmptyScenarioDraft,
  mergeFormValuesIntoScenario,
  scenarioToFormValues,
} from "@openclinxr/case-authoring";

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
const NEW_CASE_OPENING_TRACE_TAG = "encounter_opening";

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
  /**
   * "What the patient looks like" (U9). Key presence matters on an edit:
   * passing the object replaces the SHOWN appearance fields (an undefined
   * answer clears a field the stored value maps to an option), while
   * phenotype fields this screen does not show survive untouched. Omitting
   * the key leaves the loaded appearance exactly as it was. Age is NOT here:
   * it stays the one `age` answer above, copied to phenotype.age.
   */
  appearance?: NewCaseAppearanceAnswers;
};

export type AppearanceSexAnswer = "female" | "male";
export type AppearanceBuildAnswer = "slim" | "average" | "athletic" | "heavy";
export type AppearanceClothesAnswer = "gown" | "exam_tshirt" | "casual";

export type NewCaseAppearanceAnswers = {
  /** Sex as the student sees the patient. */
  sex?: AppearanceSexAnswer | undefined;
  build?: AppearanceBuildAnswer | undefined;
  /** Stored skin_tone token (see PATIENT_SKIN_TONE_OPTIONS). */
  skinTone?: string | undefined;
  /** Stored hair_color token. */
  hairColor?: string | undefined;
  /** Stored hair_style token (materializer styles that exist today). */
  hairStyle?: string | undefined;
  heightCm?: number | undefined;
  clothes?: AppearanceClothesAnswer | undefined;
  /**
   * True only when the "Choose the rest for me" fill picked this case's skin
   * tone. The model then records the scenario-id seed and the note
   * "chosen at random" in the existing skin_tone_selection fields.
   */
  skinToneChosenAtRandom?: boolean | undefined;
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
  diagnosis?: readonly string[] | undefined;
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
  for (const field of ["history", "medications", "allergies", "examination", "investigations", "diagnosis"] as const) {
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
function reconcileGoodPerformanceRubric(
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
 * U9 — "What the patient looks like" vocabularies. Every value below is one
 * the asset factory can make today, sourced from the factory's own tables:
 * skin tones are the SKIN_TONE_RGB keys (materialize_mpfb_humanoid_candidate.py
 * :700-713, mirrored in refit_materials.py SKIN_TONE_RGBA; the "default"
 * fallback row is not offered); hair colours are the bank tokens the factory
 * resolves (embed_library_hair.py authored_hair_color_rgba); hair styles are
 * the materializer's HAIR_STYLE_BY_REFERENCE / HAIR_STYLE_BY_OUTPUT_STEM
 * styles; build words are the descriptors phenotype_macros.py maps to muscle
 * macros; clothes bundles are authored bank patient phenotypes.
 */
export const APPEARANCE_SEX_OPTIONS: ReadonlyArray<{ value: AppearanceSexAnswer; label: string }> = [
  { value: "female", label: "Female" },
  { value: "male", label: "Male" },
];

export const APPEARANCE_BUILD_OPTIONS: ReadonlyArray<{ value: AppearanceBuildAnswer; label: string }> = [
  { value: "slim", label: "Slim" },
  { value: "average", label: "Average" },
  { value: "athletic", label: "Athletic" },
  { value: "heavy", label: "Heavy" },
];

/** Swatches are the SKIN_TONE_RGB rows above rendered as CSS rgb(). */
export const PATIENT_SKIN_TONE_OPTIONS: ReadonlyArray<{ value: string; label: string; swatch: string }> = [
  { value: "warm_light_child", label: "Very light warm", swatch: "rgb(214,178,153)" },
  { value: "warm_light", label: "Light warm", swatch: "rgb(199,158,133)" },
  { value: "warm_medium", label: "Medium warm", swatch: "rgb(168,128,102)" },
  { value: "medium_warm", label: "Deeper warm", swatch: "rgb(148,112,92)" },
  { value: "deep_warm", label: "Deep warm", swatch: "rgb(72,43,32)" },
];

/**
 * G1: hair colour/style choices come from the hair_generate station menu
 * (the one label table in factory-stations hair_generate/menu.ts), never a
 * local list. Stored tokens keep the case-word form ("dark_brown") the
 * station's resolveHairColour accepts; "gray" is a spelling alias, dropped.
 */
export const PATIENT_HAIR_COLOR_OPTIONS: ReadonlyArray<{ value: string; label: string }> = HAIR_COLOURS.filter(
  (c) => c.name !== "gray",
).map((c) => ({ value: c.name.replaceAll(" ", "_"), label: c.label }));

export const PATIENT_HAIR_STYLE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = HAIR_STYLE_MENU.map(
  (entry) => ({ value: entry.id, label: entry.label }),
);

/** Station-menu colours for this person (children: no grey family). */
export function hairColourOptionsFor(age: number | undefined): ReadonlyArray<{ value: string; label: string }> {
  if (age !== undefined && age < 18) {
    const greyNames = new Set(HAIR_COLOURS.filter((c) => c.greyFamily).map((c) => c.name.replaceAll(" ", "_")));
    return PATIENT_HAIR_COLOR_OPTIONS.filter((option) => !greyNames.has(option.value));
  }
  return PATIENT_HAIR_COLOR_OPTIONS;
}

/** Station-menu styles offered to this person's audience group. */
export function hairStyleOptionsFor(
  age: number | undefined,
  sex: AppearanceSexAnswer | undefined,
): ReadonlyArray<{ value: string; label: string }> {
  if (age === undefined || sex === undefined) return PATIENT_HAIR_STYLE_OPTIONS;
  const group = hairAudienceGroupFor(age, sex);
  return hairStylesOfferedTo(group).map((entry) => ({ value: entry.id, label: entry.label }));
}

export const APPEARANCE_CLOTHES_OPTIONS: ReadonlyArray<{ value: AppearanceClothesAnswer; label: string }> = [
  { value: "gown", label: "Exam clothes and hospital gown" },
  { value: "exam_tshirt", label: "Soft blue exam t-shirt" },
  { value: "casual", label: "Casual top and cardigan" },
];

/** Plausible height ranges per band (cm); a height outside the range for the
 *  entered age no longer fits and is cleared when the age crosses the border. */
export const CHILD_HEIGHT_RANGE_CM: readonly [number, number] = [85, 160];
export const ADULT_HEIGHT_RANGE_CM: readonly [number, number] = [140, 210];

const CHILD_SKIN_TONES: readonly string[] = ["warm_light_child", "warm_light", "warm_medium", "medium_warm", "deep_warm"];
const ADULT_SKIN_TONES: readonly string[] = ["warm_light", "warm_medium", "medium_warm", "deep_warm"];

/**
 * G1: a style fits when the station menu offers it to this person's group
 * (age band + sex when known; both groups of the band when sex is open).
 * A style the menu withholds for the group (notOffered) never fits.
 */
function hairStyleFitsAgeBand(
  style: string,
  sex: AppearanceSexAnswer | undefined,
  band: AppearanceAgeBand,
): boolean {
  const entry = HAIR_STYLE_MENU.find((candidate) => candidate.id === style);
  if (entry === undefined) return false;
  if (band === "unknown") return true;
  const groups =
    sex !== undefined
      ? [hairAudienceGroupFor(band === "child" ? 10 : 30, sex)]
      : band === "child"
        ? (["girl", "boy"] as const)
        : (["adult-female", "adult-male"] as const);
  return groups.some((group) => entry.offeredTo.includes(group) && entry.notOffered?.[group] === undefined);
}

/** True when a height can be stored for this age; unknown ages accept any height. */
export function heightFitsAge(heightCm: number, age: number | undefined): boolean {
  return heightFitsAgeBand(heightCm, appearanceAgeBand(age));
}

function heightFitsAgeBand(heightCm: number, band: AppearanceAgeBand): boolean {
  if (band === "unknown") {
    return true;
  }
  const [min, max] = band === "child" ? CHILD_HEIGHT_RANGE_CM : ADULT_HEIGHT_RANGE_CM;
  return heightCm >= min && heightCm <= max;
}

export type AppearanceAnswerField = "sex" | "build" | "skinTone" | "hairColor" | "hairStyle" | "heightCm" | "clothes";

/**
 * U9b item 2: fit plain appearance answers to an age. The age alone decides
 * child or adult. Sex and build plain answers always still make sense (their
 * stored tokens are re-derived at save); skin tone, hair style, height and
 * clothes that no longer fit the band are cleared and named in clearedFields.
 */
export function fitAppearanceAnswersToAge(
  appearance: NewCaseAppearanceAnswers,
  age: number | undefined,
): { appearance: NewCaseAppearanceAnswers; clearedFields: AppearanceAnswerField[] } {
  const band = appearanceAgeBand(age);
  const fitted: NewCaseAppearanceAnswers = { ...appearance };
  const clearedFields: AppearanceAnswerField[] = [];
  if (band === "unknown") {
    return { appearance: fitted, clearedFields };
  }
  const allowedSkin = band === "child" ? CHILD_SKIN_TONES : ADULT_SKIN_TONES;
  if (fitted.skinTone !== undefined && !allowedSkin.includes(fitted.skinTone)) {
    fitted.skinTone = undefined;
    clearedFields.push("skinTone");
  }
  if (fitted.hairStyle !== undefined && !hairStyleFitsAgeBand(fitted.hairStyle, fitted.sex, band)) {
    fitted.hairStyle = undefined;
    clearedFields.push("hairStyle");
  }
  // G1: the station menu never offers grey-family colours to children.
  if (fitted.hairColor !== undefined && band === "child") {
    const token = fitted.hairColor.replaceAll("_", " ").toLowerCase();
    if (HAIR_COLOURS.some((c) => c.greyFamily && c.name === token)) {
      fitted.hairColor = undefined;
      clearedFields.push("hairColor");
    }
  }
  if (fitted.heightCm !== undefined && !heightFitsAgeBand(fitted.heightCm, band)) {
    fitted.heightCm = undefined;
    clearedFields.push("heightCm");
  }
  if (
    fitted.clothes !== undefined &&
    ((band === "child" && fitted.clothes === "gown") || (band === "adult" && fitted.clothes === "exam_tshirt"))
  ) {
    fitted.clothes = undefined;
    clearedFields.push("clothes");
  }
  return { appearance: fitted, clearedFields };
}

/**
 * Reconcile plain answers after an age change. A band change includes adding
 * an age where none was (unknown -> child/adult); within one band, or when
 * the age is cleared to unknown, nothing is cleared.
 */
export function reconcileAppearanceForAgeChange(
  previousAge: number | undefined,
  nextAge: number | undefined,
  appearance: NewCaseAppearanceAnswers,
): { appearance: NewCaseAppearanceAnswers; clearedFields: AppearanceAnswerField[]; bandChanged: boolean } {
  const bandChanged = appearanceAgeBand(previousAge) !== appearanceAgeBand(nextAge);
  if (!bandChanged) {
    return { appearance: { ...appearance }, clearedFields: [], bandChanged: false };
  }
  const fitted = fitAppearanceAnswersToAge(appearance, nextAge);
  return { ...fitted, bandChanged: true };
}

/** Authored bank bundles: clothing_style + garmentLayers per clothes answer. */
const CLOTHES_BUNDLES: Record<AppearanceClothesAnswer, { clothingStyle: string; garmentLayers: string[] }> = {
  gown: { clothingStyle: "clinical_exam_tshirt_chest_pain", garmentLayers: ["hospital_gown"] },
  exam_tshirt: { clothingStyle: "pediatric_soft_blue_exam_tshirt", garmentLayers: ["short_sleeve_exam_tshirt"] },
  casual: { clothingStyle: "muted_rose_guardian_cardigan", garmentLayers: ["casual_top", "open_cardigan"] },
};

export type AppearanceAgeBand = "child" | "adult" | "unknown";

export function appearanceAgeBand(age: number | undefined): AppearanceAgeBand {
  if (typeof age !== "number" || !Number.isFinite(age)) {
    return "unknown";
  }
  return age < 18 ? "child" : "adult";
}

/** The age alone decides the band (U9b): a sex answer never makes a case a
 *  child case, and a loaded "child" gender token carries no band either. */
function isChildBand(age: number | undefined, _sex?: AppearanceSexAnswer | undefined): boolean {
  void _sex;
  return appearanceAgeBand(age) === "child";
}

/** Canonical gender_presentation token. Both factory rails substring-parse
 *  female/male (phenotype_macros.py:56-60, generate_mesh.py:1544-1549), and
 *  "child" carries no sex signal there — the child band keeps the sex word
 *  so a girl/boy patient is not erased. */
function canonicalGenderPresentation(sex: AppearanceSexAnswer, age: number | undefined): string {
  if (appearanceAgeBand(age) === "child") {
    return sex === "female" ? "child_female" : "child_male";
  }
  return sex === "female" ? "adult_female" : "adult_male";
}

function canonicalBodyProfile(age: number | undefined, sex: AppearanceSexAnswer | undefined): string {
  return isChildBand(age, sex) ? "pediatric_school_age" : "adult_standard";
}

/** Build tokens carry the phenotype_macros.py muscle keywords
 *  (slender/athletic/heavy), with the bank's average_adult for adults. */
function canonicalBuild(build: AppearanceBuildAnswer, age: number | undefined): string {
  const suffix = appearanceAgeBand(age) === "child" ? "child" : "adult";
  if (build === "average") {
    return `average_${suffix}`;
  }
  if (build === "slim") {
    return `slender_${suffix}`;
  }
  return `${build}_${suffix}`;
}

function sexAnswerOfToken(token: unknown): AppearanceSexAnswer | undefined {
  if (typeof token !== "string") {
    return undefined;
  }
  const text = token.trim().toLowerCase();
  if (text.includes("female")) {
    return "female";
  }
  if (text.includes("male")) {
    return "male";
  }
  // "child" (and any token without a female/male signal) is not a sex answer:
  // the factory derives no sex from it, so the guided Sex question stays open
  // while an unchanged save keeps the stored token (see the edit overlay).
  return undefined;
}

function buildAnswerOfToken(token: unknown): AppearanceBuildAnswer | undefined {
  if (typeof token !== "string") {
    return undefined;
  }
  const text = token.trim().toLowerCase();
  if (["slender", "slim", "lean", "thin", "frail", "asthma"].some((word) => text.includes(word))) {
    return "slim";
  }
  if (["athletic", "muscular", "toned"].some((word) => text.includes(word))) {
    return "athletic";
  }
  if (["heavy", "obese", "large", "stout", "stocky"].some((word) => text.includes(word))) {
    return "heavy";
  }
  if (text.includes("average") || text.includes("standard")) {
    return "average";
  }
  return undefined;
}

function clothesAnswerOfStyle(style: unknown): AppearanceClothesAnswer | undefined {
  if (typeof style !== "string") {
    return undefined;
  }
  for (const answer of Object.keys(CLOTHES_BUNDLES) as AppearanceClothesAnswer[]) {
    if (CLOTHES_BUNDLES[answer].clothingStyle === style) {
      return answer;
    }
  }
  return undefined;
}

function knownOptionValue(options: ReadonlyArray<{ value: string }>, token: unknown): string | undefined {
  return typeof token === "string" && options.some((option) => option.value === token) ? token : undefined;
}

/**
 * The plain answers a stored phenotype shows in the guided flow. Unknown
 * stored tokens map to undefined (the select shows empty); saving unchanged
 * still preserves them (see applyNewCaseAnswersToScenario).
 */
export function appearanceAnswersOfPhenotype(
  phenotype: Scenario["actors"][number]["phenotype"] | undefined,
): NewCaseAppearanceAnswers {
  if (phenotype === undefined) {
    return {};
  }
  const record = phenotype as unknown as Record<string, unknown>;
  const heightCm = record["height_cm"];
  return {
    sex: sexAnswerOfToken(record["gender_presentation"]),
    build: buildAnswerOfToken(record["build"]),
    skinTone: knownOptionValue(PATIENT_SKIN_TONE_OPTIONS, record["skin_tone"]),
    hairColor: knownOptionValue(PATIENT_HAIR_COLOR_OPTIONS, record["hair_color"]),
    hairStyle: knownOptionValue(PATIENT_HAIR_STYLE_OPTIONS, record["hair_style"]),
    heightCm: typeof heightCm === "number" && Number.isFinite(heightCm) ? heightCm : undefined,
    clothes: clothesAnswerOfStyle(record["clothing_style"]),
    skinToneChosenAtRandom:
      typeof record["skin_tone_selection_seed"] === "string" && record["skin_tone_selection_seed"].length > 0
        ? true
        : undefined,
  };
}

type AppearanceLike = {
  age?: unknown;
  gender_presentation?: unknown;
  body_profile?: unknown;
  build?: unknown;
  skin_tone?: unknown;
  hair_color?: unknown;
  hair_style?: unknown;
  height_cm?: unknown;
  clothing_style?: unknown;
  garmentLayers?: unknown;
  bmi?: unknown;
};

/** The body-geometry-driving fields of generate_mesh.py PHENOTYPE_BODY_SHAPE_FIELDS. */
const BODY_SHAPE_FIELDS = ["age", "height_cm", "build", "bmi", "body_profile", "gender_presentation"] as const;

export type PatientAppearanceAssessment = {
  /** The factory entry chain accepts this phenotype (see assessPatientAppearance). */
  accepted: boolean;
  /** Plain phrases naming what the entry chain still needs. */
  missingEntryItems: string[];
  /** Plain phrases naming the still-open guided questions (age included). */
  openAnswers: string[];
};

/**
 * Whether the existing asset factory accepts this phenotype at its entry —
 * each clause is a real factory check, not a new gate:
 *  - the export includes only actors with a non-empty authored phenotype
 *    (actor-phenotype-export.ts: "one entry per actor that authors a
 *    non-empty phenotype"; absent means the factory refuses the case);
 *  - orchestrate_character/generate_mesh refuse a phenotype with no
 *    body-geometry-driving field (phenotype_is_sufficient);
 *  - the body_param plan requires actorId, ageYears, sex, heightCm and
 *    garmentLayers (factory-station-core catalog body_param);
 *  - the spine mac check refuses an export entry with no positive height_cm.
 * Skin tone, hair and build all have factory fallbacks, so they are reported
 * as open answers, never as entry refusals.
 */
export function assessPatientAppearance(
  phenotype: Scenario["actors"][number]["phenotype"] | undefined,
): PatientAppearanceAssessment {
  const record = (phenotype ?? {}) as unknown as AppearanceLike;
  const hasPhenotype = Object.keys(record).length > 0;
  const hasBodyShape = BODY_SHAPE_FIELDS.some((field) => record[field] !== undefined);
  const age = typeof record.age === "number" && Number.isFinite(record.age) ? record.age : undefined;
  const heightCm =
    typeof record.height_cm === "number" && Number.isFinite(record.height_cm) && record.height_cm > 0
      ? record.height_cm
      : undefined;
  const sex = sexAnswerOfToken(record.gender_presentation);
  const garmentLayers =
    Array.isArray(record.garmentLayers) && record.garmentLayers.length > 0
      ? record.garmentLayers
          .filter((layer): layer is string => typeof layer === "string" && layer.trim().length > 0)
          .join(",") || undefined
      : typeof record.clothing_style === "string" && record.clothing_style.trim().length > 0
        ? record.clothing_style
        : undefined;
  const hasClothes = garmentLayers !== undefined;

  // U9b: the plan half of "described" is the factory's own body_param schema,
  // shared with planBodyParam (which validates through this catalog via
  // planFromCatalog in factory-station-core). The actor id is present on every
  // exported actor entry, so the phenotype-side inputs are age, the sex the
  // factory derives from gender_presentation, height and a garment token.
  const planInput: Record<string, unknown> = { actorId: "patient" };
  if (age !== undefined) {
    planInput["ageYears"] = age;
  }
  if (sex !== undefined) {
    planInput["sex"] = sex;
  }
  if (heightCm !== undefined) {
    planInput["heightCm"] = heightCm;
  }
  if (garmentLayers !== undefined) {
    planInput["garmentLayers"] = garmentLayers;
  }
  const planResult = factoryStationSchemas.body_param["~standard"].validate(planInput);
  const planMissing = new Set<string>();
  if (planResult.issues !== undefined) {
    for (const issue of planResult.issues) {
      const field = issue.path?.[0];
      if (typeof field === "string") {
        planMissing.add(field);
      } else if (issue.message.startsWith("missing ")) {
        planMissing.add(issue.message.slice("missing ".length));
      }
    }
  }
  const planAccepted = planResult.issues === undefined && heightCm !== undefined;

  const missingEntryItems: string[] = [];
  if (age === undefined || planMissing.has("ageYears")) {
    missingEntryItems.push("the patient's age");
  }
  if (heightCm === undefined || planMissing.has("heightCm")) {
    missingEntryItems.push("a height");
  }
  if (sex === undefined || planMissing.has("sex")) {
    missingEntryItems.push("the patient's sex");
  }
  if (!hasClothes || planMissing.has("garmentLayers")) {
    missingEntryItems.push("clothes");
  }

  const answers = appearanceAnswersOfPhenotype(phenotype);
  const openAnswers: string[] = [];
  if (age === undefined) {
    openAnswers.push("the patient's age");
  }
  if (answers.sex === undefined) {
    openAnswers.push("the patient's sex");
  }
  if (answers.build === undefined) {
    openAnswers.push("a build");
  }
  if (answers.skinTone === undefined) {
    openAnswers.push("a skin tone");
  }
  if (answers.hairColor === undefined) {
    openAnswers.push("a hair colour");
  }
  if (answers.hairStyle === undefined) {
    openAnswers.push("a hair style");
  }
  if (answers.heightCm === undefined) {
    openAnswers.push("a height");
  }
  if (answers.clothes === undefined) {
    openAnswers.push("clothes");
  }

  return {
    accepted: hasPhenotype && hasBodyShape && planAccepted && missingEntryItems.length === 0,
    missingEntryItems,
    openAnswers,
  };
}

function humaniseToken(token: string): string {
  const words = token.replace(/_/g, " ").trim();
  return words.length > 0 ? words[0]!.toUpperCase() + words.slice(1) : words;
}

function optionLabel(options: ReadonlyArray<{ value: string; label: string }>, token: unknown): string {
  if (typeof token !== "string" || token.trim().length === 0) {
    return "Not described yet";
  }
  return options.find((option) => option.value === token)?.label ?? humaniseToken(token);
}

/** The appearance facts in plain words, for the summary, saved view and reviewer page. */
export function appearanceFactsOf(
  phenotype: Scenario["actors"][number]["phenotype"] | undefined,
): Array<{ label: string; value: string }> {
  const record = (phenotype ?? {}) as unknown as AppearanceLike;
  const sex = sexAnswerOfToken(record.gender_presentation);
  const build = buildAnswerOfToken(record.build);
  const clothes = clothesAnswerOfStyle(record.clothing_style);
  const layers = Array.isArray(record.garmentLayers)
    ? record.garmentLayers.filter((layer): layer is string => typeof layer === "string" && layer.length > 0)
    : [];
  return [
    {
      label: "Age",
      value: typeof record.age === "number" ? `${record.age} years` : "Not described yet",
    },
    {
      label: "Sex",
      value:
        sex === undefined
          ? typeof record.gender_presentation === "string" &&
              record.gender_presentation.trim().toLowerCase() === "child"
            ? "Not described yet"
            : typeof record.gender_presentation === "string" && record.gender_presentation.trim().length > 0
              ? humaniseToken(record.gender_presentation)
              : "Not described yet"
          : (APPEARANCE_SEX_OPTIONS.find((option) => option.value === sex)?.label ?? "Not described yet"),
    },
    {
      label: "Build",
      value:
        build === undefined
          ? typeof record.build === "string" && record.build.trim().length > 0
            ? humaniseToken(record.build)
            : "Not described yet"
          : (APPEARANCE_BUILD_OPTIONS.find((option) => option.value === build)?.label ?? "Not described yet"),
    },
    { label: "Skin tone", value: optionLabel(PATIENT_SKIN_TONE_OPTIONS, record.skin_tone) },
    { label: "Hair colour", value: optionLabel(PATIENT_HAIR_COLOR_OPTIONS, record.hair_color) },
    { label: "Hair style", value: optionLabel(PATIENT_HAIR_STYLE_OPTIONS, record.hair_style) },
    {
      label: "Height",
      value: typeof record.height_cm === "number" ? `${record.height_cm} cm` : "Not described yet",
    },
    {
      label: "Clothes",
      value:
        clothes !== undefined
          ? (APPEARANCE_CLOTHES_OPTIONS.find((option) => option.value === clothes)?.label ?? "Not described yet")
          : typeof record.clothing_style === "string" && record.clothing_style.trim().length > 0
            ? humaniseToken(record.clothing_style)
            : layers.length > 0
              ? layers.map(humaniseToken).join(", ")
              : "Not described yet",
    },
  ];
}

/**
 * The seeded pick: fnv1a of the seed key modulo the option count, with
 * the scenario id as the seed — same id, same choice; the patient's
 * name is never an input.
 */
function seededPickIndex(seedKey: string, modulo: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // U9b item 5: a finalizer mix so sequential scenario ids (case_0, case_1…)
  // spread over every allowed value instead of clustering by last character.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  return (hash >>> 0) % modulo;
}

function seededPick<T>(scenarioId: string, field: string, options: readonly T[]): T {
  return options[seededPickIndex(`${scenarioId}:appearance:${field}`, options.length)] as T;
}

/**
 * U9b item 5: seeded heights vary in a plausible range per sex — adult women
 * 152–179 cm, adult men 164–192 cm; a child height follows the entered age
 * (about 84 + 5.2 cm per year, ±10 cm seeded), clamped to the child range.
 */
function seededHeightCm(scenarioId: string, sex: AppearanceSexAnswer, age: number | undefined): number {
  const pick = seededPickIndex(`${scenarioId}:appearance:height_cm`, 1000);
  if (appearanceAgeBand(age) === "child" && typeof age === "number" && Number.isFinite(age)) {
    const centre = Math.min(150, Math.max(102, Math.round(84 + age * 5.2)));
    const offset = (pick % 21) - 10;
    return Math.min(CHILD_HEIGHT_RANGE_CM[1], Math.max(CHILD_HEIGHT_RANGE_CM[0], centre + offset));
  }
  if (sex === "female") {
    return 152 + (pick % 28);
  }
  return 164 + (pick % 29);
}

/**
 * "Choose the rest for me": fill every EMPTY appearance answer from the
 * scenario-id seed. Existing answers are never overwritten, choices fit the
 * age band (a child is never given an adult body, adult height or adult
 * clothes bundle) and each other (hair style fits the sex answer). Skin
 * tone is picked only from the factory's tone table — never from a name,
 * and no ancestry fields are set.
 */
export function fillAppearanceAnswersFromSeed(
  current: {
    age?: number | undefined;
    appearance?: NewCaseAppearanceAnswers | undefined;
    /**
     * The patient's name as typed in the form. Accepted so the form passes
     * what it holds into the choosing function (U9b item 6) — and never read:
     * the seed is the scenario id only, so a name can never steer the picks.
     */
    patientName?: string | undefined;
  },
  scenarioId: string,
): NewCaseAppearanceAnswers {
  void current.patientName;
  const band = appearanceAgeBand(current.age);
  const existing = current.appearance ?? {};
  const sex = existing.sex ?? seededPick(scenarioId, "sex", ["female", "male"] as const);
  const child = band === "child";
  const skinOptions =
    band === "child"
      ? CHILD_SKIN_TONES
      : band === "adult"
        ? ADULT_SKIN_TONES
        : PATIENT_SKIN_TONE_OPTIONS.map((option) => option.value);
  // G1: the seeded style comes from the station menu for this person.
  const hairStyles = hairStyleOptionsFor(current.age, sex).map((option) => option.value);
  const skinTone = existing.skinTone ?? seededPick(scenarioId, "skin_tone", skinOptions);
  return {
    sex,
    build:
      existing.build ??
      seededPick(scenarioId, "build", ["slim", "average", "athletic", "heavy"] as const),
    skinTone,
    skinToneChosenAtRandom:
      existing.skinTone === undefined ? true : existing.skinToneChosenAtRandom === true,
    hairColor:
      existing.hairColor ??
      seededPick(
        scenarioId,
        "hair_color",
        hairColourOptionsFor(current.age).map((option) => option.value),
      ),
    hairStyle: existing.hairStyle ?? seededPick(scenarioId, "hair_style", hairStyles),
    heightCm: existing.heightCm ?? seededHeightCm(scenarioId, sex, current.age),
    clothes:
      existing.clothes ??
      seededPick(scenarioId, "clothes", child ? (["exam_tshirt", "casual"] as const) : (["gown", "casual"] as const)),
  };
}

function cleanAppearanceToken(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Write the shown appearance answers onto a phenotype record (new case). */
function phenotypeFromAppearanceAnswers(
  answers: NewCaseAnswers,
  appearance: NewCaseAppearanceAnswers,
  scenarioId: string,
): Record<string, unknown> {
  const phenotype: Record<string, unknown> = {};
  const age = answers.age;
  if (typeof age === "number" && Number.isFinite(age)) {
    phenotype["age"] = age;
  }
  // U9b: answers that no longer fit the age band are not stored at all.
  appearance = fitAppearanceAnswersToAge(appearance, age).appearance;
  const sex = appearance.sex;
  if (sex !== undefined) {
    phenotype["gender_presentation"] = canonicalGenderPresentation(sex, age);
  }
  // U9b item 4: an age with no appearance answer writes NO body_profile —
  // the case keeps its pre-U9 identity (the age alone).
  const hasAppearanceAnswer =
    sex !== undefined ||
    appearance.build !== undefined ||
    cleanAppearanceToken(appearance.skinTone) !== undefined ||
    cleanAppearanceToken(appearance.hairColor) !== undefined ||
    cleanAppearanceToken(appearance.hairStyle) !== undefined ||
    appearance.heightCm !== undefined ||
    appearance.clothes !== undefined;
  if (hasAppearanceAnswer && (sex !== undefined || appearanceAgeBand(age) !== "unknown")) {
    phenotype["body_profile"] = canonicalBodyProfile(age, sex);
  }
  if (appearance.build !== undefined) {
    phenotype["build"] = canonicalBuild(appearance.build, age);
  }
  const skinTone = cleanAppearanceToken(appearance.skinTone);
  if (skinTone !== undefined) {
    phenotype["skin_tone"] = skinTone;
    if (appearance.skinToneChosenAtRandom === true) {
      phenotype["skin_tone_selection_seed"] = scenarioId;
      phenotype["skin_tone_selection_note"] = "chosen at random";
    }
  }
  const hairColor = cleanAppearanceToken(appearance.hairColor);
  if (hairColor !== undefined) {
    phenotype["hair_color"] = hairColor;
  }
  const hairStyle = cleanAppearanceToken(appearance.hairStyle);
  if (hairStyle !== undefined) {
    phenotype["hair_style"] = hairStyle;
  }
  if (typeof appearance.heightCm === "number" && Number.isFinite(appearance.heightCm)) {
    phenotype["height_cm"] = appearance.heightCm;
  }
  if (appearance.clothes !== undefined) {
    const bundle = CLOTHES_BUNDLES[appearance.clothes];
    phenotype["clothing_style"] = bundle.clothingStyle;
    phenotype["garmentLayers"] = [...bundle.garmentLayers];
  }
  return phenotype;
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
    ...(() => {
      const phenotype = phenotypeFromAppearanceAnswers(answers, answers.appearance ?? {}, scenarioId);
      return Object.keys(phenotype).length > 0
        ? { phenotype: phenotype as NonNullable<Scenario["actors"][number]["phenotype"]> }
        : {};
    })(),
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
 * `caseNeedsNewDraftVersion` lives in @openclinxr/shared-schemas (F1: the
 * recipe graph's saved-case writes share the one save rule with this form).
 * It is re-exported above so existing callers keep their import path.
 */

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
const SHOWN_APPEARANCE_KEYS = [
  "gender_presentation",
  "body_profile",
  "build",
  "skin_tone",
  "skin_tone_selection_seed",
  "skin_tone_selection_note",
  "hair_color",
  "hair_style",
  "height_cm",
  "clothing_style",
  "garmentLayers",
] as const;

/**
 * Lay the shown appearance answers over a loaded phenotype (edit path).
 * A stored token the screen cannot show (not one of its options) is kept
 * verbatim when the answer is empty, so reopening and saving unchanged
 * keeps every field; a token the screen DOES show is cleared when its
 * answer is cleared, and kept verbatim (never re-canonicalised) while its
 * answer is unchanged — unless it no longer fits the resolved age band, in
 * which case U9b re-derives or clears it (see the post-fit below). Fields
 * the screen does not show are never touched.
 */
function applyAppearanceToPhenotype(
  basePhenotype: Record<string, unknown>,
  appearance: NewCaseAppearanceAnswers,
  resolvedAge: number | undefined,
  baseAge: number | undefined,
  scenarioId: string,
): Record<string, unknown> {
  const record: Record<string, unknown> = { ...basePhenotype };

  const overlayToken = (
    key: string,
    incoming: string | undefined,
    reverseOfBase: string | undefined,
    canonical: string,
  ) => {
    if (incoming === undefined) {
      if (reverseOfBase !== undefined) {
        delete record[key];
      }
      return;
    }
    if (reverseOfBase === incoming) {
      return;
    }
    record[key] = canonical;
  };

  const baseSex = sexAnswerOfToken(record["gender_presentation"]);
  overlayToken(
    "gender_presentation",
    appearance.sex,
    baseSex,
    appearance.sex !== undefined ? canonicalGenderPresentation(appearance.sex, resolvedAge) : "",
  );
  const baseBuild = buildAnswerOfToken(record["build"]);
  overlayToken(
    "build",
    appearance.build,
    baseBuild,
    appearance.build !== undefined ? canonicalBuild(appearance.build, resolvedAge) : "",
  );
  overlayToken(
    "skin_tone",
    cleanAppearanceToken(appearance.skinTone),
    knownOptionValue(PATIENT_SKIN_TONE_OPTIONS, record["skin_tone"]),
    cleanAppearanceToken(appearance.skinTone) ?? "",
  );
  overlayToken(
    "hair_color",
    cleanAppearanceToken(appearance.hairColor),
    knownOptionValue(PATIENT_HAIR_COLOR_OPTIONS, record["hair_color"]),
    cleanAppearanceToken(appearance.hairColor) ?? "",
  );
  overlayToken(
    "hair_style",
    cleanAppearanceToken(appearance.hairStyle),
    knownOptionValue(PATIENT_HAIR_STYLE_OPTIONS, record["hair_style"]),
    cleanAppearanceToken(appearance.hairStyle) ?? "",
  );

  const baseHeight = typeof record["height_cm"] === "number" ? (record["height_cm"] as number) : undefined;
  if (appearance.heightCm === undefined) {
    if (baseHeight !== undefined) {
      // A stored height is shown (number field): clearing the answer clears it.
      delete record["height_cm"];
    }
  } else if (Number.isFinite(appearance.heightCm)) {
    record["height_cm"] = appearance.heightCm;
  }

  const baseClothes = clothesAnswerOfStyle(record["clothing_style"]);
  if (appearance.clothes === undefined) {
    if (baseClothes !== undefined) {
      delete record["clothing_style"];
      delete record["garmentLayers"];
    }
  } else if (baseClothes !== appearance.clothes) {
    const bundle = CLOTHES_BUNDLES[appearance.clothes];
    record["clothing_style"] = bundle.clothingStyle;
    record["garmentLayers"] = [...bundle.garmentLayers];
  }

  // body_profile is derived, never asked: keep the loaded value unless the
  // age band or the child/adult sex category actually changed.
  const bandChanged =
    appearanceAgeBand(resolvedAge) !== "unknown" &&
    appearanceAgeBand(baseAge) !== "unknown" &&
    appearanceAgeBand(resolvedAge) !== appearanceAgeBand(baseAge);
  // U9b item 4: an age with no appearance answer (and no stored profile)
  // gains no body_profile on edit either.
  const hasShownAppearance = [
    "gender_presentation",
    "build",
    "skin_tone",
    "hair_color",
    "hair_style",
    "height_cm",
    "clothing_style",
    "garmentLayers",
  ].some((key) => record[key] !== undefined);
  if ((record["body_profile"] === undefined && hasShownAppearance) || (bandChanged && record["body_profile"] !== undefined)) {
    const sexForProfile = appearance.sex ?? baseSex;
    if (sexForProfile !== undefined || appearanceAgeBand(resolvedAge) !== "unknown") {
      record["body_profile"] = canonicalBodyProfile(resolvedAge, sexForProfile);
    }
  }

  // U9b item 2: the age alone decides the band. Tokens that mismatch the
  // resolved age are re-derived from the plain answers (Female stays Female,
  // Average stays Average); known answers that no longer fit are cleared.
  // Unknown stored tokens the screen cannot show are left alone.
  const resolvedBand = appearanceAgeBand(resolvedAge);
  if (resolvedBand !== "unknown") {
    const plainSex = appearance.sex ?? baseSex;
    const genderToken = record["gender_presentation"];
    if (typeof genderToken === "string" && plainSex !== undefined) {
      const lowered = genderToken.trim().toLowerCase();
      const wrongPrefix = resolvedBand === "child" ? "adult_" : "child_";
      if (lowered.startsWith(wrongPrefix)) {
        record["gender_presentation"] = canonicalGenderPresentation(plainSex, resolvedAge);
      }
    }
    const plainBuild = appearance.build ?? baseBuild;
    const buildToken = record["build"];
    if (typeof buildToken === "string" && plainBuild !== undefined) {
      const lowered = buildToken.trim().toLowerCase();
      if (
        (resolvedBand === "child" && lowered.endsWith("_adult")) ||
        (resolvedBand === "adult" && lowered.endsWith("_child"))
      ) {
        record["build"] = canonicalBuild(plainBuild, resolvedAge);
      }
    }
    const profile = record["body_profile"];
    if (typeof profile === "string") {
      if (resolvedBand === "child" && profile.startsWith("adult_")) {
        record["body_profile"] = "pediatric_school_age";
      } else if (resolvedBand === "adult" && profile === "pediatric_school_age") {
        record["body_profile"] = "adult_standard";
      }
    }
    const currentHeight = record["height_cm"];
    if (typeof currentHeight === "number" && !heightFitsAgeBand(currentHeight, resolvedBand)) {
      delete record["height_cm"];
    }
    const layers = Array.isArray(record["garmentLayers"])
      ? record["garmentLayers"].filter((layer): layer is string => typeof layer === "string")
      : [];
    const currentClothes =
      clothesAnswerOfStyle(record["clothing_style"]) ??
      (layers.includes("hospital_gown")
        ? "gown"
        : layers.includes("short_sleeve_exam_tshirt")
          ? "exam_tshirt"
          : layers.includes("casual_top")
            ? "casual"
            : undefined);
    if (
      currentClothes !== undefined &&
      ((resolvedBand === "child" && currentClothes === "gown") ||
        (resolvedBand === "adult" && currentClothes === "exam_tshirt"))
    ) {
      delete record["clothing_style"];
      delete record["garmentLayers"];
    }
    const knownSkin = knownOptionValue(PATIENT_SKIN_TONE_OPTIONS, record["skin_tone"]);
    const allowedSkin = resolvedBand === "child" ? CHILD_SKIN_TONES : ADULT_SKIN_TONES;
    if (knownSkin !== undefined && !allowedSkin.includes(knownSkin)) {
      delete record["skin_tone"];
      delete record["skin_tone_selection_seed"];
      delete record["skin_tone_selection_note"];
    }
    const knownHairStyle = knownOptionValue(PATIENT_HAIR_STYLE_OPTIONS, record["hair_style"]);
    if (knownHairStyle !== undefined && !hairStyleFitsAgeBand(knownHairStyle, plainSex, resolvedBand)) {
      delete record["hair_style"];
    }
  }

  // Random-once skin provenance: recorded only for a random-filled tone;
  // choosing a different tone by hand drops the old random record.
  const incomingSkin = cleanAppearanceToken(appearance.skinTone);
  if (appearance.skinToneChosenAtRandom === true && typeof record["skin_tone"] === "string") {
    record["skin_tone_selection_seed"] = scenarioId;
    record["skin_tone_selection_note"] = "chosen at random";
  } else if (
    (incomingSkin === undefined &&
      knownOptionValue(PATIENT_SKIN_TONE_OPTIONS, basePhenotype["skin_tone"]) !== undefined) ||
    (incomingSkin !== undefined && incomingSkin !== basePhenotype["skin_tone"])
  ) {
    // U9b item 3: clearing the tone (or choosing a different one by hand)
    // removes the random-selection record with it.
    delete record["skin_tone_selection_seed"];
    delete record["skin_tone_selection_note"];
  }
  return record;
}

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
    if ("appearance" in answers && answers.appearance !== undefined) {
      const basePatient = patientActorOf(base);
      const basePhenotype = (basePatient?.phenotype ?? {}) as unknown as Record<string, unknown>;
      const baseAge = typeof basePhenotype["age"] === "number" ? (basePhenotype["age"] as number) : undefined;
      const current = (patientValue.phenotype ?? {}) as unknown as Record<string, unknown>;
      const resolvedAge =
        typeof current["age"] === "number" ? (current["age"] as number) : undefined;
      patientValue.phenotype = applyAppearanceToPhenotype(
        current,
        answers.appearance,
        resolvedAge,
        baseAge,
        base.scenarioId,
      ) as NonNullable<Scenario["actors"][number]["phenotype"]>;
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
    // U9: the shown appearance fields come from the edited form value;
    // every other phenotype field stays exactly as loaded.
    if ("appearance" in answers) {
      const overlay = phenotype as unknown as Record<string, unknown>;
      const fromActor = (actor.phenotype ?? {}) as unknown as Record<string, unknown>;
      for (const key of SHOWN_APPEARANCE_KEYS) {
        const value = fromActor[key];
        if (value !== undefined) {
          overlay[key] = Array.isArray(value) ? [...value] : value;
        } else {
          delete overlay[key];
        }
      }
    }
    if (Object.keys(phenotype).length > 0) {
      restored.phenotype = phenotype;
    } else {
      delete restored.phenotype;
    }
    return restored;
  });

  if (caseNeedsNewDraftVersion(base)) {
    // The stage and its basis were earned by the approved version. The server
    // strips them from a new draft, so sending them reads as a failed save.
    // The fork rule itself is shared with the recipe graph (draft-fork.ts).
    const forked = forkScenarioAsNextDraft({ ...merged, version: base.version });
    merged.version = forked.version;
    merged.status = forked.status;
    merged.review = forked.review;
    merged.governance = forked.governance;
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
