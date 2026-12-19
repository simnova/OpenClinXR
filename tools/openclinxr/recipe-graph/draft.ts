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

import { findFactoryPick, picksOf, targetIdForNode } from "./factory-recipe.js";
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
 * The one allow-list (F2-2). A model may choose ONLY these station params,
 * and only when the case does not already hold the value and no pick
 * (kept, person, or earlier AI) fills it. Choices always come from the
 * compiled graph param (station parser / disk choices / catalog enum).
 *
 * Brief categories with no closed-choice station param in today's graph
 * are deliberately absent, so they are never offered: clothes (the
 * mpfb garment dests carry no choices in their param view), light mood
 * (lighting_design mood is closed in its own runner but no graph node
 * exposes it as a param), build if empty (build is a case phenotype
 * field the AI must never set), and decorative room variant
 * (layoutVariant is one recipe string, not a closed set). Room seed is
 * the numeric entry.
 */
const DRAFT_ALLOWLIST: Array<{
  stepId: string;
  param: string;
  caseField: string;
  numeric?: { min: number; max: number };
}> = [
  { stepId: "eye_texture", param: "colour", caseField: "eye_color" },
  { stepId: "strand_hair", param: "colour", caseField: "hair_color" },
  { stepId: "mpfb_bake", param: "hair_style", caseField: "hair_style" },
  { stepId: "room_chain", param: "seed", caseField: "seed", numeric: { min: 0, max: 999_999 } },
];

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

/**
 * Missing, unkept, allow-listed params in this graph for this case.
 * "Filled" means the case holds the field or a pick already fills the
 * param (person, earlier AI, or a kept pick); station defaults, tables
 * and recorded defaults do not count as filled — an AI pick replaces
 * them and is recorded as the pick's source.
 */
export function buildDraftCandidates(
  scenario: Record<string, unknown>,
  graph: RecipeGraph,
): DraftCandidate[] {
  const picks = picksOf(scenario);
  const candidates: DraftCandidate[] = [];
  for (const node of graph.nodes) {
    for (const entry of DRAFT_ALLOWLIST) {
      if (entry.stepId !== node.stepId) continue;
      const param = node.params.find((candidate) => candidate.dest === entry.param);
      if (param === undefined || param.source.from !== "param") continue;
      if (param.origin === "case" || param.origin === "override") continue;
      if (param.pick !== undefined) continue;
      let targetId: string;
      try {
        targetId = targetIdForNode(node);
      } catch {
        continue;
      }
      const held = caseHeldValue(scenario, targetId, entry.caseField);
      if (held !== undefined && held !== null && held !== "") continue;
      const existing = findFactoryPick(picks, [targetId], [node.stepId], entry.param);
      if (existing !== undefined) continue;
      if (entry.numeric !== undefined) {
        candidates.push({ targetId, stepId: node.stepId, param: entry.param, numeric: { ...entry.numeric } });
        continue;
      }
      const choices = param.choices;
      if (!Array.isArray(choices) || choices.length === 0) continue;
      if (!choices.every((choice) => typeof choice === "string" || typeof choice === "number" || typeof choice === "boolean")) continue;
      candidates.push({ targetId, stepId: node.stepId, param: entry.param, choices: [...choices] });
    }
  }
  return candidates;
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
    if (existing !== undefined) continue;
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
}): Promise<RecipeDraftResult> {
  const candidates = buildDraftCandidates(input.scenario, input.graph);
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
      return { scenario: applyDraftPicks(input.scenario, picks, record), applied: picks.length, record, candidates };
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

const DRAFT_SYSTEM_PROMPT = [
  "You fill in missing presentation details for a clinical teaching case.",
  "Choose only from the candidates listed, using each candidate's exact targetId, stepId, param and one of its choices (or a number inside its numeric range).",
  "Return only JSON of the form {\"picks\":[{\"targetId\":\"...\",\"stepId\":\"...\",\"param\":\"...\",\"value\":...}]} matching the schema. No other keys, no prose.",
  "Never choose age, sex, a name, anatomy, signs of illness, findings, equipment, spoken text, a file path or a command — those params are never listed.",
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
 * model-gateway/src/index.ts). OPENCLINXR_RECIPE_DRAFT_BASE_URL, when
 * set, names one sole OpenAI-compatible endpoint (local/proof use).
 */
export function draftProvidersFromEnv(env: Record<string, string | undefined>): DraftProvider[] {
  const overrideModel = env["OPENCLINXR_RECIPE_DRAFT_MODEL"]?.trim();
  const baseOverride = env["OPENCLINXR_RECIPE_DRAFT_BASE_URL"]?.trim();
  if (baseOverride !== undefined && baseOverride.length > 0) {
    const key = env["OPENCLINXR_RECIPE_DRAFT_API_KEY"]?.trim();
    return [
      {
        providerId: "recipe-draft",
        baseUrl: baseOverride,
        model: overrideModel !== undefined && overrideModel.length > 0 ? overrideModel : "recipe-draft-model",
        ...(key !== undefined && key.length > 0 ? { apiKey: key } : {}),
      },
    ];
  }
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
