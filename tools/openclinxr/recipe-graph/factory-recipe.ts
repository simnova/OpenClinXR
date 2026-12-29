/**
 * factory-recipe.ts — the one place a saved case's recipe is read and
 * written (F1).
 *
 * A saved case is a Scenario object fetched through the admin REST routes.
 * Its station picks live in `factoryRecipe.picks`. Compile maps those
 * picks into the same override map the built-in fixture path reads from
 * its recipe JSON (`resolveRecipeOverrides`), so every param resolves
 * through the one code path in compile.ts whether the case is built-in
 * or saved. Writes classify by where the value lives: a param the case
 * holds (its `casePointer`) edits that case field; anything else upserts
 * a pick with source "person".
 */
import { authoredScenarioContentIdentity } from "@openclinxr/case-approval";
import { caseFieldForFactoryRecipePick, caseValueHoldsFactoryRecipePick } from "@openclinxr/shared-schemas";
import type { FactoryRecipePick, Scenario } from "@openclinxr/shared-schemas";
import { WriteBackError } from "./write-back.js";

export type SavedScenario = Record<string, unknown> & {
  scenarioId: string;
  version: number;
  actors: Array<Record<string, unknown>>;
};

export type RecipeOverridesMap = Record<string, Record<string, Record<string, unknown>>>;

export function scenarioIdentityOf(scenario: Record<string, unknown>): string {
  // The one shared authored-content identity (domain, re-exported by rest):
  // a case without factoryRecipe keeps its pre-F1 identity, an edited
  // recipe moves it and needs review again.
  return authoredScenarioContentIdentity(scenario);
}

export function picksOf(scenario: Record<string, unknown>): FactoryRecipePick[] {
  const recipe = scenario["factoryRecipe"] as { picks?: unknown } | undefined;
  if (recipe === undefined || !Array.isArray(recipe.picks)) return [];
  return recipe.picks as FactoryRecipePick[];
}

/**
 * The one override resolution for both case sources: picks on a saved
 * case become the override map (existing override semantics, one to one —
 * a pick for target T, step S, param P reads as overrides[T][S][P], with
 * "room" keyed by the case's environmentId exactly as the room catalog
 * node looks it up). A built-in case passes its recipe-file overrides
 * through unchanged.
 */
export function resolveRecipeOverrides(
  scenario: Record<string, unknown>,
  fileOverrides?: RecipeOverridesMap,
): RecipeOverridesMap {
  const picks = picksOf(scenario);
  if (picks.length === 0 && fileOverrides !== undefined) return fileOverrides;
  const environmentId = (scenario["environment"] as { environmentId?: unknown } | undefined)?.environmentId;
  const out: RecipeOverridesMap = {};
  for (const pick of picks) {
    const key = pick.targetId === "room" && typeof environmentId === "string" ? environmentId : pick.targetId;
    let byStep = out[key];
    if (byStep === undefined) {
      byStep = {};
      out[key] = byStep;
    }
    let byParam = byStep[pick.stepId];
    if (byParam === undefined) {
      byParam = {};
      byStep[pick.stepId] = byParam;
    }
    byParam[pick.param] = pick.value;
  }
  if (fileOverrides !== undefined && picks.length === 0) return fileOverrides;
  return out;
}

/**
 * The one override OBJECT for a target/step, chosen object-level (first
 * step key present wins, whole object). Post-export lookup uses this so a
 * built-in recipe that sets both a stage id and its name keeps the old
 * `overrides[id] ?? overrides[name]` result: name-only params stay hidden
 * behind the id object. The full post-export key is a later fallback, so
 * saved-case picks (keyed by that full stepId) still apply when no id or
 * name object exists.
 */
export function overrideObject(
  overrides: RecipeOverridesMap,
  targetKeys: readonly string[],
  stepKeys: readonly string[],
): Record<string, unknown> | undefined {
  for (const target of targetKeys) {
    for (const step of stepKeys) {
      const obj = overrides[target]?.[step];
      if (obj !== undefined) return obj;
    }
  }
  return undefined;
}

/** One read of the override map, shared by registry, catalog and post-export nodes. */
export function overrideValue(
  overrides: RecipeOverridesMap,
  targetKeys: readonly string[],
  stepKeys: readonly string[],
  dest: string,
): unknown {
  for (const target of targetKeys) {
    for (const step of stepKeys) {
      const value = overrides[target]?.[step]?.[dest];
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

/** One read of the pick behind a param, by candidate target/step keys. */
export function findFactoryPick(
  picks: readonly FactoryRecipePick[],
  targetIds: readonly string[],
  stepIds: readonly string[],
  param: string,
): FactoryRecipePick | undefined {
  return picks.find(
    (pick) =>
      targetIds.includes(pick.targetId) && stepIds.includes(pick.stepId) && pick.param === param,
  );
}

/** The pick target a node writes to: its actor, "room", or its equipment subject. */
export function targetIdForNode(node: {
  actorId?: string;
  family: string;
  nodeId: string;
  stepId: string;
}): string {
  if (node.actorId !== undefined) return node.actorId;
  if (node.family === "room") return "room";
  const equip = /^equip__(.+?)__[^_]+(?:_[^_]+)*$/.exec(node.nodeId);
  if (equip?.[1] !== undefined) return equip[1];
  throw new WriteBackError(400, `node "${node.nodeId}" has no case target to save a pick for`);
}

function cloneScenario<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function parsePointer(pointer: string): string[] {
  if (pointer === "" || pointer === "/") return [];
  if (!pointer.startsWith("/")) {
    throw new WriteBackError(400, `case pointer must start with "/": ${JSON.stringify(pointer)}`);
  }
  return pointer
    .split("/")
    .slice(1)
    .map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function setPointer(root: Record<string, unknown>, segs: string[], value: unknown): void {
  let cur: Record<string, unknown> | unknown[] = root;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const seg = segs[i] as string;
    const nextSeg = segs[i + 1] as string;
    const wantArray = /^\d+$/.test(nextSeg);
    let next: unknown;
    if (Array.isArray(cur)) {
      const index = Number(seg);
      next = cur[index];
      if (next === undefined || next === null || typeof next !== "object") {
        next = wantArray ? [] : {};
        cur[index] = next;
      }
      cur = next as Record<string, unknown> | unknown[];
    } else {
      next = (cur as Record<string, unknown>)[seg];
      if (next === undefined || next === null || typeof next !== "object") {
        next = wantArray ? [] : {};
        (cur as Record<string, unknown>)[seg] = next;
      }
      cur = next as Record<string, unknown> | unknown[];
    }
  }
  const last = segs[segs.length - 1] as string;
  if (Array.isArray(cur)) cur[Number(last)] = value;
  else (cur as Record<string, unknown>)[last] = value;
}

/**
 * Phenotype wrapper: the anny_guide `params` param carries
 * {actor_role, phenotype, ...} compiled from the case pointer
 * "/phenotype". An edit of that param (JSON text from the UI, or an
 * object) writes the phenotype object back to the actor.
 */
function phenotypeFromParamValue(value: unknown): { phenotype: Record<string, unknown>; actorRole: unknown } {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      throw new WriteBackError(400, `the phenotype value is not valid JSON; nothing was saved`);
    }
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new WriteBackError(400, `the phenotype value must be a JSON object; nothing was saved`);
  }
  const record = parsed as Record<string, unknown>;
  const inner = record["phenotype"];
  if (inner !== null && typeof inner === "object" && !Array.isArray(inner)) {
    return { phenotype: inner as Record<string, unknown>, actorRole: record["actor_role"] };
  }
  return { phenotype: record, actorRole: record["actor_role"] };
}

/**
 * Write a case-held param edit into a clone of the saved case. Pointer
 * forms follow compile's case reads: "$/..." is scenario-rooted,
 * "/phenotype[/...]" is the actor's phenotype, anything else is an
 * actor field.
 */
export function applyCasePointerEdit(
  scenario: Record<string, unknown>,
  actorId: string | undefined,
  pointer: string,
  value: unknown,
): Record<string, unknown> {
  const edited = cloneScenario(scenario);
  if (pointer.startsWith("$/")) {
    setPointer(edited, parsePointer(pointer.slice(1)), value);
    return edited;
  }
  if (actorId === undefined) {
    throw new WriteBackError(400, `this param has no actor to save the case edit for`);
  }
  const actors = edited["actors"] as Array<Record<string, unknown>>;
  const actor = actors.find((candidate) => candidate["actorId"] === actorId);
  if (actor === undefined) {
    throw new WriteBackError(404, `actor "${actorId}" is not in this case`);
  }
  if (pointer === "/phenotype") {
    const { phenotype, actorRole } = phenotypeFromParamValue(value);
    // The anny params JSON also carries actor_role, whose home is the
    // actor's role, not the phenotype. A differing actor_role is refused
    // outright (nothing saved) rather than silently dropped while the
    // phenotype half applies; an equal one is consistent and stripped.
    if (actorRole !== undefined && actorRole !== actor["role"]) {
      throw new WriteBackError(
        400,
        `the actor_role in that JSON ("${String(actorRole)}") does not match this actor's role ("${String(actor["role"])}"); nothing was saved. Change the role in the case itself.`,
      );
    }
    const clean = { ...phenotype };
    delete clean["actor_role"];
    actor["phenotype"] = clean;
    return edited;
  }
  if (pointer.startsWith("/phenotype/")) {
    if (actor["phenotype"] === undefined) actor["phenotype"] = {};
    const phenotype = actor["phenotype"] as Record<string, unknown>;
    if (typeof phenotype !== "object" || Array.isArray(phenotype)) {
      throw new WriteBackError(400, `actor "${actorId}" phenotype is not an object`);
    }
    setPointer(phenotype, parsePointer(pointer.slice("/phenotype".length)), value);
    return edited;
  }
  setPointer(actor, parsePointer(pointer), value);
  return edited;
}

/** Upsert one pick on a clone of the case. An existing pick keeps its kept flag. */
export function applyPickEdit(
  scenario: Record<string, unknown>,
  pick: FactoryRecipePick,
): Record<string, unknown> {
  if (typeof pick.value !== "string" && typeof pick.value !== "number" && typeof pick.value !== "boolean") {
    throw new WriteBackError(400, `a recipe pick value must be text, a number, or true/false; nothing was saved`);
  }
  const edited = cloneScenario(scenario);
  if (edited["factoryRecipe"] === undefined) edited["factoryRecipe"] = { version: 1, picks: [] };
  const recipe = edited["factoryRecipe"] as {
    version: number;
    picks: FactoryRecipePick[];
  };
  if (!Array.isArray(recipe.picks)) recipe.picks = [];
  if (typeof recipe.version !== "number") recipe.version = 1;
  const existing = recipe.picks.find(
    (candidate) =>
      candidate.targetId === pick.targetId && candidate.stepId === pick.stepId && candidate.param === pick.param,
  );
  if (existing === undefined) {
    recipe.picks.push({ ...pick });
  } else {
    existing.value = pick.value;
    existing.source = pick.source;
  }
  return edited;
}

/**
 * Set one pick's kept flag on a clone. With no pick yet, pressing Keep
 * creates one from the param's current scalar value (source "person").
 */
export function applyKeptEdit(
  scenario: Record<string, unknown>,
  targetId: string,
  stepId: string,
  param: string,
  kept: boolean,
  currentValue: unknown,
): Record<string, unknown> {
  const existing = findFactoryPick(picksOf(scenario), [targetId], [stepId], param);
  if (existing !== undefined) {
    const edited = applyPickEdit(scenario, { ...existing, kept });
    const picks = picksOf(edited);
    const updated = picks.find(
      (candidate) =>
        candidate.targetId === targetId && candidate.stepId === stepId && candidate.param === param,
    );
    if (updated !== undefined) updated.kept = kept;
    return edited;
  }
  if (typeof currentValue !== "string" && typeof currentValue !== "number" && typeof currentValue !== "boolean") {
    throw new WriteBackError(400, `only a single text, number, or true/false value can be kept`);
  }
  return applyPickEdit(scenario, { targetId, stepId, param, value: currentValue, source: "person", kept });
}

/**
 * F2c-4 one home, case direction: setting a case field removes every pick
 * for the same thing, whatever step it is on. Derived from the ONE table
 * validateScenario refuses by (`caseFieldForFactoryRecipePick` in
 * shared-schemas): a pick is removed when the table maps its step/param
 * to a field just set — garmentLayers, skin, build, hair, eyes, seed and
 * environment included, on any step.
 */
export function removePicksForCaseFields(
  scenario: Record<string, unknown>,
  targetId: string,
  fields: readonly string[],
): Record<string, unknown> {
  const recipe = scenario["factoryRecipe"] as { picks?: FactoryRecipePick[] } | undefined;
  if (recipe === undefined || !Array.isArray(recipe.picks) || recipe.picks.length === 0) return scenario;
  const wanted = new Set(fields);
  if (wanted.size === 0) return scenario;
  const actor = ((scenario["actors"] as Array<Record<string, unknown>> | undefined) ?? []).find(
    (candidate) => candidate["actorId"] === targetId,
  );
  const layers = (actor?.["phenotype"] as Record<string, unknown> | undefined)?.["garmentLayers"];
  const edited = cloneScenario(scenario);
  const editedRecipe = edited["factoryRecipe"] as { picks: FactoryRecipePick[] };
  editedRecipe.picks = editedRecipe.picks.filter((pick) => {
    if (pick.targetId !== targetId) return true;
    const field = caseFieldForFactoryRecipePick(pick.stepId, pick.param);
    if (!wanted.has(field)) return true;
    // CH6: clothing words the recipe cannot use leave the clothes picks alone.
    return field === "garmentLayers" && !caseValueHoldsFactoryRecipePick(field, pick.param, layers);
  });
  return edited;
}

/** Remove one exact pick (target/step/param) from a clone of the case. */
export function removePick(
  scenario: Record<string, unknown>,
  targetId: string,
  stepId: string,
  param: string,
): Record<string, unknown> {
  const recipe = scenario["factoryRecipe"] as { picks?: FactoryRecipePick[] } | undefined;
  if (recipe === undefined || !Array.isArray(recipe.picks)) return scenario;
  const edited = cloneScenario(scenario);
  const editedRecipe = edited["factoryRecipe"] as { picks: FactoryRecipePick[] };
  editedRecipe.picks = editedRecipe.picks.filter(
    (pick) => !(pick.targetId === targetId && pick.stepId === stepId && pick.param === param),
  );
  return edited;
}

export function asScenario(value: Record<string, unknown>): Scenario {
  return value as unknown as Scenario;
}
