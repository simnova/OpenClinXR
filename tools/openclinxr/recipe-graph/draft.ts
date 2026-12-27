/**
 * draft.ts — F2: the AI first draft of a saved case's recipe.
 *
 * Server-side service beside the model gateway, with its own operation
 * (not actor dialogue): it asks an OpenAI-compatible model to fill only
 * missing, unlocked, non-clinical looks from closed station choices,
 * validates the whole answer against a per-request closed schema, and
 * records the picks in the case's own `factoryRecipe` (source "ai" plus
 * one draft record). Replay needs no model: compile resolves the saved
 * picks exactly like person picks.
 *
 * Privacy contract: the request facts are ONLY case title, learning
 * objectives, room type, and per actor role/age/sex/build/skin tone and
 * hair colour/style when given. Patient name, hidden facts, clinical
 * content, scoring and spoken text are never put in the request body.
 * The API key travels in the Authorization header only and is never
 * logged, and neither is the prompt.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

import { actorAgeYears, isChildActor } from "@openclinxr/shared-schemas";

import { licencePermissivenessRank, resolveLicencePrecedence } from "../asset-pipeline/makeclothes/licence-precedence.js";
import { packSlugFromPath } from "../asset-pipeline/makeclothes/makehuman-catalogue.js";
import { findFactoryPick, picksOf, targetIdForNode } from "./factory-recipe.js";
import { garmentChildOfferable, garmentOfferable, hospitalGownRefusal, isHospitalGownToken } from "./garment-table.js";
import type { RecipeGraph } from "./types.js";

export const RECIPE_DRAFT_TEMPLATE_VERSION = "recipe-draft-v1";
export const DRAFT_REFUSAL_MESSAGE = "The AI draft did not work. You can fill in the list yourself.";

export type DraftFactActor = {
  targetId: string;
  role: string;
  age?: number;
  sex?: string;
  build?: string;
  skinTone?: string;
  hairColor?: string;
  hairStyle?: string;
};

export type DraftFacts = {
  title: string;
  learningObjectives: string[];
  roomType?: string;
  actors: DraftFactActor[];
};

export type DraftCandidate = {
  targetId: string;
  stepId: string;
  param: string;
  choices?: Array<string | number | boolean>;
  numeric?: { min: number; max: number };
};

export type DraftPick = {
  targetId: string;
  stepId: string;
  param: string;
  value: string | number | boolean;
};

export type DraftRecord = {
  seed: string;
  model: string;
  templateVersion: string;
  inputIdentity: string;
  catalogIdentity: string;
  picks: DraftPick[];
};

export type DraftCompleteRequest = {
  facts: DraftFacts;
  candidates: DraftCandidate[];
  schema: Record<string, unknown>;
  retryError?: string;
};

export type DraftCompleteFn = (req: DraftCompleteRequest) => Promise<unknown>;

/**
 * The one allow-list (F2-2, extended F2b-3). A model may choose ONLY these
 * station params, and only when the case does not already hold the value
 * and no pick (kept, person, or earlier AI) fills it. Choices always come
 * from the compiled graph param (station parser / disk choices / catalog
 * enum), filtered for clothes by garment reality, licence, sex, age, role.
 *
 * Measured compiled params (list-graph run on the OB case, F2b): skin_tone
 * is the mpfb parser dest (closed choices in its argparse); build is the
 * phenotype field compile surfaces on the bake node; the mpfb garment
 * dests carry plain garment names from the provider cache; room mood and
 * finish preset ride the room_chain node (lighting_design / clinic-finish
 * closed enums). layoutVariant is deliberately absent: every registered
 * room recipe carries the single value "default".
 */
const DRAFT_ALLOWLIST: Array<{
  stepId: string;
  param: string;
  caseField: string;
  numeric?: { min: number; max: number };
  garment?: "upper" | "lower" | "shoe";
}> = [
  { stepId: "eye_texture", param: "colour", caseField: "eye_color" },
  { stepId: "strand_hair", param: "colour", caseField: "hair_color" },
  // G1: hair style is the hair_generate station's menu pick on the strand
  // step ("style-id" is its CLI dest), never the old MakeHuman bake list.
  { stepId: "strand_hair", param: "style-id", caseField: "hair_style" },
  { stepId: "mpfb_bake", param: "eyebrow_style", caseField: "eyebrow_style" },
  { stepId: "mpfb_bake", param: "lash_style", caseField: "lash_style" },
  { stepId: "mpfb_bake", param: "skin_tone", caseField: "skin_tone" },
  { stepId: "mpfb_bake", param: "build", caseField: "build" },
  { stepId: "mpfb_bake", param: "upper_mhclo", caseField: "garmentLayers", garment: "upper" },
  { stepId: "mpfb_bake", param: "lower_mhclo", caseField: "garmentLayers", garment: "lower" },
  { stepId: "mpfb_bake", param: "shoe_mhclo", caseField: "garmentLayers", garment: "shoe" },
  { stepId: "room_chain", param: "seed", caseField: "seed", numeric: { min: 0, max: 999_999 } },
  { stepId: "room_chain", param: "lightingMood", caseField: "lightingMood" },
  { stepId: "room_chain", param: "finishPreset", caseField: "finishPreset" },
  // LAY1: when the case names no support for the patient, the draft may
  // suggest one (the planner never invents it; the pick is labelled as an
  // AI suggestion for review). The param exists on the room_layout node
  // only in that case, so this entry is open only then.
  { stepId: "room_layout", param: "supportSuggestion", caseField: "supportSuggestion" },
];

/** Injectable garment reality for tests; the defaults read the provider cache. */
export type GarmentDraftDeps = {
  garmentPathForToken?: (token: string) => string | undefined;
  garmentLicencePermitted?: (path: string) => boolean;
  /** J1: offerable status from the one garment table's fifth field. */
  garmentOfferable?: (token: string) => boolean;
};

const GARMENT_CACHE_DIR = ".openclinxr-local/provider-cache/garments/sources";

function findGarmentFile(token: string): string | undefined {
  const root = join(process.cwd(), GARMENT_CACHE_DIR);
  if (!existsSync(root)) return undefined;
  const wanted = `${token}.mhclo`;
  const stack: string[] = [root];
  const seenDirs = new Set<string>();
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    try {
      const real = realpathSync(dir);
      if (seenDirs.has(real)) continue;
      seenDirs.add(real);
    } catch {
      // Unreadable dir: the readdir below reports the failure.
    }
    let entries: Array<{ name: string; isDirectory(): boolean }>;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      // Pack dirs may be symlinks into a shared cache (worktree setups);
      // a Dirent for a symlink reports neither directory nor file, so
      // follow it explicitly or those packs are invisible to the draft.
      let isDir = entry.isDirectory();
      if (!isDir && entry.name === wanted) return full;
      if (!isDir) {
        try {
          isDir = statSync(full).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (isDir) stack.push(full);
    }
  }
  return undefined;
}

/**
 * Licence rule (F2c-3, one rule in licence-precedence.ts): the file side
 * clears only when `licencePermissivenessRank` puts the declared token at
 * rank >= 2 — exactly CC0, plain CC-BY at any version, MIT and public
 * domain. CC-BY-SA/NC/ND, GPL, AGPL and unknown tokens rank below the bar.
 * The more-permissive catalogue side still governs via the precedence
 * function, as the operator ruled. Exported for the cache sweep print.
 */
export function garmentLicencePermittedDefault(path: string): boolean {
  let header = "";
  try {
    header = readFileSync(path, "utf8").slice(0, 1600);
  } catch {
    return false;
  }
  const colon = /^#\s*license:\s*(.+)$/im.exec(header)?.[1]?.trim();
  const space = /^#\s*license\s+(.+)$/im.exec(header)?.[1]?.trim();
  const anyCc =
    /\b(CC[\s_-]*BY(?:[\s_-]*(?:SA|NC|ND))?(?:\s*[0-9.]+)?|CC[\s_-]*0|MIT|public\s+domain)\b/i.exec(header)?.[1]?.trim();
  const declared = colon ?? space ?? anyCc ?? null;
  const rank = declared !== null ? licencePermissivenessRank(declared) : 0;
  const permitted = rank >= 2;
  const result = resolveLicencePrecedence({
    packSlug: packSlugFromPath(path),
    file: {
      declared,
      permitted,
      attributionRequired: rank === 2,
      refusalReason:
        declared === null
          ? "no licence line in the .mhclo header"
          : permitted
            ? null
            : `licence "${declared}" is not CC0, CC-BY, MIT or public domain`,
    },
  });
  return result.permitted;
}

type GarmentKind = "upper" | "lower" | "shoe" | "dress" | "other";

function garmentKindOf(token: string): GarmentKind {
  const name = token.toLowerCase();
  if (name.includes("shoe") || name.includes("boot") || name.includes("flat")) return "shoe";
  if (name.includes("gown") || name.includes("dress")) return "dress";
  if (name.includes("pant") || name.includes("trouser") || name.includes("jean") || name.includes("cargo")) return "lower";
  if (name.includes("shirt") || name.includes("sweater") || name.includes("polo") || name.includes("labcoat") || name.includes("top")) {
    return "upper";
  }
  return "other";
}

const STAFF_ROLES = new Set([
  "nurse",
  "doctor",
  "physician",
  "clinician",
  "resident",
  "surgeon",
  "midwife",
  "paramedic",
  "radiographer",
  "pharmacist",
]);

/**
 * F2b clothes fitting: plain garment names the repo really has (a file in
 * the provider cache), passing the licence rule, fitting sex, age and role
 * — patient: everyday clothes or gown; staff: scrubs.
 *
 * CH1.R4/CH2: "child" is the CH1 definition — any actor under 18 (the
 * shared `isChildActor` check, so a pediatric-profile actor with no stated
 * age counts too). A child is offered ONLY garments marked for children
 * whose tested range covers the child's age (the one marked list in
 * shared-schemas, read through garment-table.ts); a child with no stated
 * age gets none rather than an unproved one. Adults see no change.
 */
function filterGarmentChoices(
  tokens: string[],
  destKind: "upper" | "lower" | "shoe",
  actor: Record<string, unknown> | undefined,
  scenario: Record<string, unknown>,
  deps: GarmentDraftDeps,
): string[] {
  const phenotype = (actor?.["phenotype"] as Record<string, unknown> | undefined) ?? {};
  const child = actor !== undefined && isChildActor(actor, scenario);
  const childAge = child ? actorAgeYears(actor) : undefined;
  const role = typeof actor?.["role"] === "string" ? (actor["role"] as string).toLowerCase() : "";
  const sex = sexOf(phenotype);
  const isStaff = STAFF_ROLES.has(role);
  const isPatient = role === "patient";
  const pathFor = deps.garmentPathForToken ?? findGarmentFile;
  const permitted = deps.garmentLicencePermitted ?? garmentLicencePermittedDefault;
  const offerable = deps.garmentOfferable ?? garmentOfferable;
  return tokens.filter((token) => {
    if (typeof token !== "string") return false;
    // J1-1: only "pass" rows of the garment table's fifth field are offered;
    // failed rows and lab coats (worn over a scrub top) never are.
    if (!offerable(token)) return false;
    // CH2/CH2b: a child sees only child-marked garments covering this age
    // and tested on this child's sex. The injected `offerable` in tests
    // replaces the table's pass check only; the child mark + range + sex
    // always read the real garment table.
    const childSex = sex === "female" || sex === "male" ? sex : undefined;
    const childMarked = child && garmentChildOfferable(token, childAge, childSex);
    if (child && !childMarked) return false;
    // K4 gown pose gate: the AI draft can never pick the hospital gown
    // for a patient who does not lie on a bed/stretcher/exam table
    // (seated on a chair, or standing/walking), even when a compiled
    // graph's choices still list it. The gate reads the same placement
    // supportSurface fact compile uses.
    if (isHospitalGownToken(token) && hospitalGownRefusal(actor) !== null) return false;
    const lower = token.toLowerCase();
    const kind = garmentKindOf(token);
    if (destKind === "upper" && kind !== "upper" && !(isPatient && kind === "dress")) return false;
    if (destKind === "lower" && kind !== "lower" && kind !== "dress") return false;
    if (destKind === "shoe" && kind !== "shoe") return false;
    // Name-based sex words are the adult heuristic; for a child the
    // mark's tested sexes (childMarked above) already decided — e.g. the
    // classic jeans are now tested on girls too (CH2b), male name or not.
    if (!childMarked && lower.includes("female") && sex !== "female") return false;
    if (!childMarked && !lower.includes("female") && lower.includes("male") && sex !== "male") return false;
    if (isStaff) {
      if (destKind !== "shoe" && !lower.includes("scrub")) return false;
    } else {
      if (lower.includes("scrub") || lower.includes("labcoat")) return false;
      if (kind === "dress" && !isPatient) return false;
    }
    const path = pathFor(token);
    return path !== undefined && permitted(path);
  });
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function sexOf(phenotype: Record<string, unknown>): string | undefined {
  const direct = stringOf(phenotype["sex"]);
  if (direct === "female" || direct === "male") return direct;
  const presentation = stringOf(phenotype["gender_presentation"])?.toLowerCase();
  if (presentation === undefined) return undefined;
  if (presentation.includes("female")) return "female";
  if (presentation.includes("male")) return "male";
  return undefined;
}

/** The only facts a draft request may carry (F2-1). Built field by field. */
export function buildDraftFacts(scenario: Record<string, unknown>): DraftFacts {
  const actors: DraftFactActor[] = [];
  for (const raw of (scenario["actors"] as unknown[] | undefined) ?? []) {
    const actor = recordOf(raw);
    if (actor === undefined) continue;
    const phenotype = recordOf(actor["phenotype"]) ?? {};
    const fact: DraftFactActor = {
      targetId: String(actor["actorId"] ?? ""),
      role: String(actor["role"] ?? ""),
    };
    if (typeof phenotype["age"] === "number") fact.age = phenotype["age"];
    const sex = sexOf(phenotype);
    if (sex !== undefined) fact.sex = sex;
    const build =
      stringOf(phenotype["build"]) ??
      stringOf(phenotype["body_profile"]) ??
      stringOf(recordOf(actor["bodyMechanics"])?.["habitus"]);
    if (build !== undefined) fact.build = build;
    const skinTone = stringOf(phenotype["skin_tone"]);
    if (skinTone !== undefined) fact.skinTone = skinTone;
    const hairColor = stringOf(phenotype["hair_color"]);
    if (hairColor !== undefined) fact.hairColor = hairColor;
    const hairStyle = stringOf(phenotype["hair_style"]);
    if (hairStyle !== undefined) fact.hairStyle = hairStyle;
    actors.push(fact);
  }
  const environment = recordOf(scenario["environment"]);
  const roomType = stringOf(environment?.["environmentId"]);
  return {
    title: String(scenario["title"] ?? ""),
    learningObjectives: ((scenario["clinicalObjectives"] as unknown[] | undefined) ?? []).filter(
      (entry): entry is string => typeof entry === "string",
    ),
    ...(roomType !== undefined ? { roomType } : {}),
    actors,
  };
}

function caseHeldValue(
  scenario: Record<string, unknown>,
  targetId: string,
  caseField: string,
): unknown {
  if (targetId === "room") return recordOf(scenario["environment"])?.[caseField];
  const actors = (scenario["actors"] as Array<Record<string, unknown>> | undefined) ?? [];
  const actor = actors.find((candidate) => candidate["actorId"] === targetId);
  if (actor === undefined) return undefined;
  if (caseField === "role") return actor["role"];
  return recordOf(actor["phenotype"])?.[caseField];
}

export type DraftNothingToChoose = { targetId: string; stepId: string; param: string };

export type DraftOpenItems = {
  /** Missing looks the draft can fill (the candidates offered to the model). */
  open: DraftCandidate[];
  /** Allow-listed lines present but with no choices to offer (no param, no
   * graph choices, or every choice filtered out — e.g. a child actor's
   * clothes, when no child-marked garment covers the child's age). */
  nothingToChoose: DraftNothingToChoose[];
};

/**
 * F2c-1: THE one "still to fill" decision. Missing, unkept, allow-listed
 * params in this graph for this case, with the draft's own choices and
 * garment filters. "Filled" means the case holds the field or a pick
 * already fills the param (person, earlier AI, or a kept pick); station
 * defaults, tables and recorded defaults do not count as filled — an AI
 * pick replaces them and is recorded as the pick's source. The draft
 * offers `open` to the model, the server returns both lists to the
 * checklist page, and the page's button and words read only these lists:
 * an actor with no bake node, a child without clothes in the store, and a
 * room seed the case holds are never open, so they never block the button.
 */
export function buildOpenItems(
  scenario: Record<string, unknown>,
  graph: RecipeGraph,
  garmentDeps: GarmentDraftDeps = {},
): DraftOpenItems {
  const picks = picksOf(scenario);
  const open: DraftCandidate[] = [];
  const nothingToChoose: DraftNothingToChoose[] = [];
  const actors = (scenario["actors"] as Array<Record<string, unknown>> | undefined) ?? [];
  for (const node of graph.nodes) {
    for (const entry of DRAFT_ALLOWLIST) {
      if (entry.stepId !== node.stepId) continue;
      let targetId: string;
      try {
        targetId = targetIdForNode(node);
      } catch {
        continue;
      }
      const held = caseHeldValue(scenario, targetId, entry.caseField);
      const heldByCase =
        held !== undefined && held !== null && held !== "" && !(Array.isArray(held) && held.length === 0);
      const existing = findFactoryPick(picks, [targetId], [node.stepId], entry.param);
      const param = node.params.find((candidate) => candidate.dest === entry.param);
      if (param === undefined) {
        // No control for this look on this node (e.g. no build view when
        // there is no bake param): nothing to choose, unless the case or a
        // pick already fills it.
        if (!heldByCase && existing === undefined) nothingToChoose.push({ targetId, stepId: node.stepId, param: entry.param });
        continue;
      }
      // The synthetic build view is param-sourced like the rest; a
      // case-bound param whose case value is absent (skin tone on a case
      // that does not hold it) is still a missing look worth offering.
      // G1: a saved pick compile marked chooseAgain (old MakeHuman hair
      // style, fixed colour hex) is not filled — the draft offers it again
      // and applying replaces that pick. A case-held old value is edited
      // in the case itself from the page (one home), never by a new pick.
      const chooseAgain = param.chooseAgain === true;
      const replaceOldPick = chooseAgain && existing !== undefined && !heldByCase;
      const hasValue = param.value !== null && param.value !== undefined && param.value !== "";
      if (!replaceOldPick && (param.origin === "case" || param.origin === "override") && hasValue) continue;
      if (!replaceOldPick && param.pick !== undefined) continue;
      if (!replaceOldPick && heldByCase) continue;
      if (!replaceOldPick && existing !== undefined) continue;
      if (entry.numeric !== undefined) {
        open.push({ targetId, stepId: node.stepId, param: entry.param, numeric: { ...entry.numeric } });
        continue;
      }
      const choices = param.choices;
      if (!Array.isArray(choices) || choices.length === 0) {
        nothingToChoose.push({ targetId, stepId: node.stepId, param: entry.param });
        continue;
      }
      if (!choices.every((choice) => typeof choice === "string" || typeof choice === "number" || typeof choice === "boolean")) {
        nothingToChoose.push({ targetId, stepId: node.stepId, param: entry.param });
        continue;
      }
      if (entry.garment !== undefined) {
        const actor = actors.find((candidate) => candidate["actorId"] === targetId);
        const filtered = filterGarmentChoices(
          choices.filter((choice): choice is string => typeof choice === "string"),
          entry.garment,
          actor,
          scenario,
          garmentDeps,
        );
        if (filtered.length === 0) {
          nothingToChoose.push({ targetId, stepId: node.stepId, param: entry.param });
          continue;
        }
        open.push({ targetId, stepId: node.stepId, param: entry.param, choices: filtered });
        continue;
      }
      open.push({ targetId, stepId: node.stepId, param: entry.param, choices: [...choices] });
    }
  }
  return { open, nothingToChoose };
}

/** The draft's candidates are exactly the open items (F2c-1). */
export function buildDraftCandidates(
  scenario: Record<string, unknown>,
  graph: RecipeGraph,
  garmentDeps: GarmentDraftDeps = {},
): DraftCandidate[] {
  return buildOpenItems(scenario, graph, garmentDeps).open;
}

/** Closed schema built per request from this request's candidates. */
export function buildDraftSchema(candidates: readonly DraftCandidate[]): Record<string, unknown> {
  const pickSchemas = candidates.map((candidate) => ({
    type: "object",
    additionalProperties: false,
    required: ["targetId", "stepId", "param", "value"],
    properties: {
      targetId: { const: candidate.targetId },
      stepId: { const: candidate.stepId },
      param: { const: candidate.param },
      value:
        candidate.choices !== undefined
          ? { enum: candidate.choices }
          : { type: "integer", minimum: candidate.numeric?.min ?? 0, maximum: candidate.numeric?.max ?? 0 },
    },
  }));
  return {
    type: "object",
    additionalProperties: false,
    required: ["picks"],
    properties: {
      picks: {
        type: "array",
        items: {
          anyOf:
            pickSchemas.length > 0
              ? pickSchemas
              : [
                  {
                    type: "object",
                    additionalProperties: false,
                    required: ["targetId", "stepId", "param", "value"],
                    properties: {
                      targetId: { type: "string", enum: [] },
                      stepId: { type: "string", enum: [] },
                      param: { type: "string", enum: [] },
                      value: { type: "string", enum: [] },
                    },
                  },
                ],
        },
      },
    },
  };
}

function refusal(reason: string): Error {
  return new Error(`draft refused: ${reason}`);
}

/**
 * Validate a whole model answer against the candidates (F2-3). Any
 * defect refuses the whole answer: unknown keys, a value outside the
 * choices, a kept/filled/non-candidate param, an unknown target, a
 * duplicate, or a non-scalar value. Nothing is partially applied.
 */
export function validateDraftAnswer(answer: unknown, candidates: readonly DraftCandidate[]): DraftPick[] {
  const root = recordOf(answer);
  if (root === undefined) throw refusal("the answer is not a JSON object");
  for (const key of Object.keys(root)) {
    if (key !== "picks") throw refusal(`unknown key "${key}"`);
  }
  if (!("picks" in root)) throw refusal('the answer has no "picks" key');
  if (!Array.isArray(root["picks"])) throw refusal('"picks" is not a list');
  const seen = new Set<string>();
  const picks: DraftPick[] = [];
  for (const raw of root["picks"] as unknown[]) {
    const pick = recordOf(raw);
    if (pick === undefined) throw refusal("a pick is not a JSON object");
    for (const key of Object.keys(pick)) {
      if (!["targetId", "stepId", "param", "value"].includes(key)) {
        throw refusal(`a pick has the unknown key "${key}"`);
      }
    }
    const targetId = pick["targetId"];
    const stepId = pick["stepId"];
    const param = pick["param"];
    const value = pick["value"];
    if (typeof targetId !== "string" || targetId.length === 0) throw refusal("a pick has no targetId");
    if (typeof stepId !== "string" || stepId.length === 0) throw refusal(`pick for ${targetId} has no stepId`);
    if (typeof param !== "string" || param.length === 0) throw refusal(`pick for ${targetId}/${stepId} has no param`);
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw refusal(`pick ${targetId}/${stepId}/${param} value is not text, a number, or true/false`);
    }
    const key = `${targetId}/${stepId}/${param}`;
    if (seen.has(key)) throw refusal(`pick ${key} appears twice`);
    seen.add(key);
    const candidate = candidates.find(
      (entry) => entry.targetId === targetId && entry.stepId === stepId && entry.param === param,
    );
    if (candidate === undefined) {
      throw refusal(`pick ${key} is not one of the missing choices offered (it may be kept, already filled, unknown, or never allowed)`);
    }
    if (candidate.choices !== undefined) {
      if (!candidate.choices.some((choice) => choice === value)) {
        throw refusal(`pick ${key} value ${JSON.stringify(value)} is outside the choices for that param`);
      }
    } else if (candidate.numeric !== undefined) {
      if (typeof value !== "number" || !Number.isInteger(value) || value < candidate.numeric.min || value > candidate.numeric.max) {
        throw refusal(`pick ${key} value ${JSON.stringify(value)} is outside ${candidate.numeric.min}..${candidate.numeric.max}`);
      }
    }
    picks.push({ targetId, stepId, param, value });
  }
  return picks;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Apply validated AI picks to a clone of the case: each becomes a
 * factoryRecipe pick with source "ai" (never overwriting an existing
 * pick), and the draft record is appended inside the same factoryRecipe.
 */
export function applyDraftPicks(
  scenario: Record<string, unknown>,
  picks: readonly DraftPick[],
  record: DraftRecord,
  candidates?: readonly DraftCandidate[],
): Record<string, unknown> {
  const edited = clone(scenario);
  if (edited["factoryRecipe"] === undefined) edited["factoryRecipe"] = { version: 1, picks: [] };
  const recipe = edited["factoryRecipe"] as {
    version: number;
    picks: Array<Record<string, unknown>>;
    drafts?: DraftRecord[];
  };
  if (!Array.isArray(recipe.picks)) recipe.picks = [];
  if (typeof recipe.version !== "number") recipe.version = 1;
  for (const pick of picks) {
    const existing = recipe.picks.find(
      (candidate) => candidate["targetId"] === pick.targetId && candidate["stepId"] === pick.stepId && candidate["param"] === pick.param,
    );
    if (existing !== undefined) {
      // G1: a draft pick offered for a chooseAgain param replaces the old
      // pick (its value is outside the candidate choices); a filled pick
      // is never overwritten.
      const candidate = candidates?.find(
        (entry) => entry.targetId === pick.targetId && entry.stepId === pick.stepId && entry.param === pick.param,
      );
      const oldValueOutsideChoices =
        candidate?.choices !== undefined && !candidate.choices.some((choice) => choice === existing["value"]);
      if (!oldValueOutsideChoices) continue;
      existing["value"] = pick.value;
      existing["source"] = "ai";
      continue;
    }
    recipe.picks.push({ ...pick, source: "ai", kept: false });
  }
  if (!Array.isArray(recipe.drafts)) recipe.drafts = [];
  recipe.drafts.push(clone(record));
  return edited;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export type RecipeDraftResult = {
  scenario: Record<string, unknown>;
  applied: number;
  record: DraftRecord | null;
  candidates: DraftCandidate[];
};

/**
 * One draft run: ask the model, validate the whole answer, and on a
 * refusal ask once more with the error. A second refusal (or a model
 * failure) throws the one plain message — never a stand-in value.
 */
export async function performRecipeDraft(input: {
  scenario: Record<string, unknown>;
  graph: RecipeGraph;
  complete: DraftCompleteFn;
  model: string;
  garmentDeps?: GarmentDraftDeps;
}): Promise<RecipeDraftResult> {
  const candidates = buildDraftCandidates(input.scenario, input.graph, input.garmentDeps ?? {});
  if (candidates.length === 0) {
    return { scenario: clone(input.scenario), applied: 0, record: null, candidates };
  }
  const facts = buildDraftFacts(input.scenario);
  const schema = buildDraftSchema(candidates);
  const inputIdentity = sha256(JSON.stringify(facts));
  const catalogIdentity = sha256(JSON.stringify(candidates));
  let retryError: string | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = await input.complete({
        facts,
        candidates,
        schema,
        ...(retryError !== undefined ? { retryError } : {}),
      });
      // The real client wraps its answer with the provider that actually
      // answered (failover may have moved past the first configured
      // provider); test fakes return the bare answer. The draft record
      // must name the answering model, not the configured first choice.
      const wrapped = recordOf(raw);
      const isWrapped =
        wrapped !== undefined &&
        "answer" in wrapped &&
        "modelUsed" in wrapped &&
        Object.keys(wrapped).every((key) => key === "answer" || key === "modelUsed");
      const answer = isWrapped ? wrapped["answer"] : raw;
      const modelUsed =
        isWrapped && typeof wrapped["modelUsed"] === "string" && (wrapped["modelUsed"] as string).length > 0
          ? (wrapped["modelUsed"] as string)
          : input.model;
      const picks = validateDraftAnswer(answer, candidates);
      const record: DraftRecord = {
        seed: sha256(`${inputIdentity}:${catalogIdentity}:${modelUsed}`).slice(0, 16),
        model: modelUsed,
        templateVersion: RECIPE_DRAFT_TEMPLATE_VERSION,
        inputIdentity,
        catalogIdentity,
        picks,
      };
      return { scenario: applyDraftPicks(input.scenario, picks, record, candidates), applied: picks.length, record, candidates };
    } catch (err) {
      retryError = err instanceof Error ? err.message : String(err);
      if (attempt === 1) throw new Error(DRAFT_REFUSAL_MESSAGE);
    }
  }
  throw new Error(DRAFT_REFUSAL_MESSAGE);
}

export type DraftProvider = {
  providerId: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
};

export const DRAFT_SYSTEM_PROMPT = [
  "You fill in missing presentation details for a clinical teaching case.",
  "Fill every candidate listed, exactly once each.",
  "Choose only from the candidates listed, using each candidate's exact targetId, stepId, param and one of its choices (or a number inside its numeric range).",
  "Do not derive skin tone, build, or hair colour or style from the illness or the role; vary them by the seed (the facts given), not by the diagnosis or the job.",
  "Return only JSON of the form {\"picks\":[{\"targetId\":\"...\",\"stepId\":\"...\",\"param\":\"...\",\"value\":...}]} matching the schema. No other keys, no prose.",
  "Never choose age, sex, a name, anatomy, signs of illness, findings, spoken text, a file path or a command — those params are never listed.",
  "CH1 child safety: for an actor under 18 (a pediatric profile counts), never choose adult makeup, an adult hair style, or an adult skin-photo look; clothes offered for a child are only garments marked for children, so choose nothing adult in their place.",
  "supportSuggestion, when listed, is where the patient rests; choose one of its choices as a suggestion for review.",
].join("\n");

function thinkingFields(provider: DraftProvider): Record<string, unknown> {
  // Same rung-specific fields as the actor-dialogue gateway adapter.
  if (provider.providerId === "muse-spark-contributor" || provider.model.toLowerCase().includes("muse-spark")) return {};
  if (provider.providerId === "deepseek-actor-dialogue" || provider.baseUrl.includes("api.deepseek.com")) {
    return { thinking: { type: "disabled" } };
  }
  if (provider.providerId === "local-llama") return { chat_template_kwargs: { enable_thinking: false } };
  return {};
}

function extractContent(payload: unknown): unknown {
  const message = recordOf((recordOf(payload)?.["choices"] as Array<Record<string, unknown>> | undefined)?.[0])?.["message"];
  const messageRecord = recordOf(message);
  const candidates = [messageRecord?.["content"], messageRecord?.["reasoning"]];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || candidate.trim().length === 0) continue;
    const stripped = candidate
      .replace(/<think>[\s\S]*?<\/think>\s*/g, "")
      .replace(/<think(?:\s|>)[\s\S]*$/g, "")
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "");
    try {
      return JSON.parse(stripped) as unknown;
    } catch {
      throw new Error("the model answer was not JSON");
    }
  }
  throw new Error("the model answer had no content");
}

/**
 * The real OpenAI-compatible draft client (its own operation, separate
 * from generateActorResponse). Providers are tried in order, exactly
 * like the gateway's failover; the key goes in the Authorization header
 * only, and errors carry a status, never the request or the key.
 */
export function createOpenAiDraftClient(input: {
  providers: readonly DraftProvider[];
  fetchImpl?: typeof fetch;
}): { complete: DraftCompleteFn; schemaFor: (candidates: readonly DraftCandidate[]) => Record<string, unknown>; providers: readonly DraftProvider[] } {
  const fetchImpl = input.fetchImpl ?? fetch.bind(globalThis);
  const complete: DraftCompleteFn = async (req) => {
    let lastError: unknown;
    for (const provider of input.providers) {
      try {
        const body = {
          model: provider.model,
          messages: [
            { role: "system", content: DRAFT_SYSTEM_PROMPT },
            {
              role: "user",
              content: JSON.stringify({
                facts: req.facts,
                candidates: req.candidates,
                schema: req.schema,
                ...(req.retryError !== undefined ? { retryError: req.retryError } : {}),
              }),
            },
          ],
          ...thinkingFields(provider),
          max_tokens: 512,
        };
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (provider.apiKey !== undefined && provider.apiKey.trim().length > 0) {
          headers["Authorization"] = `Bearer ${provider.apiKey.trim()}`;
        }
        const response = await fetchImpl(`${provider.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) {
          throw new Error(`model provider ${provider.providerId} failed with status ${response.status}`);
        }
        return { answer: extractContent(await response.json()), modelUsed: provider.model };
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("no model provider is configured for drafting");
  };
  return { complete, schemaFor: buildDraftSchema, providers: input.providers };
}

/**
 * Provider settings from the same environment the model gateway reads
 * (OPENROUTER_API_KEY / DEEPSEEK_API_KEY, same base URLs). The model
 * name comes from OPENCLINXR_RECIPE_DRAFT_MODEL when set, else the
 * cheapest model the gateway config already names first:
 * meta/muse-spark-1.3-contributor on OpenRouter (DEFAULT_MUSE_MODEL in
 * model-gateway/src/index.ts).
 *
 * F2b-6: there is no second recipe-draft key or base URL. F2's
 * OPENCLINXR_RECIPE_DRAFT_API_KEY / OPENCLINXR_RECIPE_DRAFT_BASE_URL
 * override (a sole local endpoint for the fake-provider proof) is
 * removed — the gateway key is enough, and tests inject a fake client
 * instead of a fake endpoint.
 */
export function draftProvidersFromEnv(env: Record<string, string | undefined>): DraftProvider[] {
  const overrideModel = env["OPENCLINXR_RECIPE_DRAFT_MODEL"]?.trim();
  const providers: DraftProvider[] = [];
  const openRouterKey = env["OPENROUTER_API_KEY"]?.trim();
  if (openRouterKey !== undefined && openRouterKey.length > 0) {
    providers.push({
      providerId: "muse-spark-contributor",
      baseUrl: "https://openrouter.ai/api/v1",
      model: overrideModel !== undefined && overrideModel.length > 0 ? overrideModel : "meta/muse-spark-1.3-contributor",
      apiKey: openRouterKey,
    });
  }
  const deepseekKey = env["DEEPSEEK_API_KEY"]?.trim();
  if (deepseekKey !== undefined && deepseekKey.length > 0) {
    providers.push({
      providerId: "deepseek-actor-dialogue",
      baseUrl: "https://api.deepseek.com",
      model:
        overrideModel !== undefined && overrideModel.length > 0 && (openRouterKey === undefined || openRouterKey.length === 0)
          ? overrideModel
          : "deepseek-v4-flash",
      apiKey: deepseekKey,
    });
  }
  return providers;
}
