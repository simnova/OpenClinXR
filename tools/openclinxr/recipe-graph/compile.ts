/**
 * compile.ts — compile a case blueprint (scenario fixture actor) to a recipe graph.
 *
 * Nodes = station steps; edges = artifact flow. Parameter schemas are never
 * declared here: every param view starts from the station tool's own parser
 * (describeTool), and a step definition only wires what the parser cannot
 * know (case fields, upstream artifacts, output paths).
 *
 * Scenario source is the fixture TS under tsx (not dist, not the committed
 * export), so an edited case file is seen by a fresh process.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { factoryStationSchemas } from "@openclinxr/factory-station-core/catalog";
import type { ProductionStationId } from "@openclinxr/factory-station-core/catalog";
import type {
  StationJsonSchema,
} from "@openclinxr/factory-station-core/runner";
import { findEquipmentSubject, planEquipmentGenerate, resolveExistingViewPaths } from "@openclinxr/factory-stations";
import {
  HAIR_COLOURS,
  HAIR_STYLE_MENU,
  hairAudienceGroupFor,
  hairStylesOfferedTo,
  resolveHairColour,
} from "@openclinxr/factory-stations/hair-menu";
import { occlusionExcludesParam, roomChainRecipeFor } from "@openclinxr/room-building/room-chain";
import { planRoomLayout, roomLayoutCoordinates, type RoomLayoutCaseInput } from "@openclinxr/room-building/room-layout";
import { globSync } from "tinyglobby";
import { equipmentGeneratePayloadFromSpec } from "../factory/plan-equipment-would-invoke.js";
import { describeTool, REPO, stepToolSha256 } from "./describe.js";
import { findFactoryPick, overrideObject, overrideValue, picksOf, resolveRecipeOverrides, scenarioIdentityOf } from "./factory-recipe.js";
import { actorAgeYears, caseAgeClassification, childSafetyProblems, isChildActor } from "@openclinxr/shared-schemas";
import { bindScenarioEquipment } from "@openclinxr/equipment-binding";

import { garmentChildOfferable, garmentRowForToken, HOSPITAL_GOWN_TOKEN, hospitalGownRefusal, isHospitalGownToken } from "./garment-table.js";
import type { FactoryRecipePick } from "@openclinxr/shared-schemas";
import { annotateNodeStates, type Stamp } from "./node-state.js";
import { annyGuideStep } from "./steps/anny-guide.js";
import { caseSkinStep, childCaseSkinStep } from "./steps/case-skin.js";
import { castBindCheckStep } from "./steps/cast-bind-check.js";
import { equipmentGenerateStep } from "./steps/equipment-generate.js";
import { eyeTextureStep } from "./steps/eye-texture.js";
import { garmentRefitStep } from "./steps/garment-refit.js";
import { GOWN_HOST_TOP_TOKEN, gownFitStep } from "./steps/gown-fit.js";
import { humanoidLodStep } from "./steps/humanoid-lod.js";
import { mpfbBakeStep } from "./steps/mpfb-bake.js";
import { measureRoomLayoutSizes } from "./room-layout-measure.js";
import { restingPoseStep } from "./steps/resting-pose.js";
import { skinHighStep } from "./steps/skin-high.js";
import { roomChainStep } from "./steps/room-chain.js";
import { roomLayoutStep } from "./steps/room-layout.js";
import { hairGenerateStep, strandHairStep } from "./steps/strand-hair.js";
import { teethSwapStep } from "./steps/teeth-swap.js";
import type {
  ArgparseDescription,
  ArgparseParam,
  RecipeEdge,
  RecipeGraph,
  RecipeNode,
  RecipeParamView,
  RecipeStepDef,
} from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));

export type RecipeOverrides = {
  schema: "openclinxr.recipe-overrides.v1";
  actors: Record<string, Record<string, Record<string, unknown>>>;
};

export type CompileOptions = {
  runDir?: string;
  overrides?: RecipeOverrides;
  /**
   * F1: a saved case object (fetched through the admin REST routes).
   * Compiles the case as given — its actor phenotypes, environment and
   * factoryRecipe picks — instead of looking the id up in the fixture
   * bank. Absent: the built-in fixture path, unchanged.
   */
  scenario?: Record<string, unknown>;
};

/** Registry steps in pipeline order: each consumes the previous GLB. */
const ACTOR_STEPS: RecipeStepDef[] = [
  annyGuideStep,
  mpfbBakeStep,
  caseSkinStep,
  garmentRefitStep,
  teethSwapStep,
  eyeTextureStep,
  strandHairStep,
  castBindCheckStep,
  humanoidLodStep,
];

/**
 * G1: a saved case's actor is its own supplied person (no cast list, no
 * shipped body). Same chain, but hair comes from the hair_generate station
 * instead of the legacy groom-finish step; build entry is mpfb_bake (the
 * anny node stays as the phenotype display the checklist reads).
 */
const SUPPLIED_ACTOR_STEPS: RecipeStepDef[] = ACTOR_STEPS.flatMap((step) => {
  if (step.stepId === "strand_hair") return [hairGenerateStep];
  return step.stepId === "eye_texture" ? [step, skinHighStep] : [step];
});

/**
 * K5: true when this actor's recipe picks the hospital gown -- the
 * mpfb_bake upper_mhclo pick/override is the gown token, or the phenotype
 * garmentLayers carry it. Reads the one resolved override map (saved-case
 * picks land there too) plus the case phenotype, the same two homes
 * applyGarmentChoiceRules reads.
 */
export function actorAsksHospitalGown(
  overrides: Record<string, Record<string, Record<string, unknown>>>,
  actorId: string,
  phenotype: Record<string, unknown>,
): boolean {
  if (isHospitalGownToken(overrideValue(overrides, [actorId], ["mpfb_bake"], "upper_mhclo"))) return true;
  const layers = phenotype["garmentLayers"];
  return Array.isArray(layers) && layers.some((layer) => isHospitalGownToken(layer));
}

/**
 * K5: the actor chain with the gown fit inserted between the bake and
 * case_skin (case_skin then reads the gown GLB, never the bake directly).
 * Without a gown pick the base step list is returned unchanged, so the
 * compiled graph, commands and stamps stay byte-identical.
 */
function stepsForActor(
  base: readonly RecipeStepDef[],
  asksGown: boolean,
  skinUnavailable = false,
): RecipeStepDef[] {
  // CH2/CH3: when skinUnavailable (a refused child -- see
  // childSkinUnavailableReason), the node stays in the graph marked
  // unavailable and garment_refit reads the bake (or gown fit) directly so
  // body and clothes stay buildable without a skin. A child whose skin may
  // run gets the child step swapped in by the loops below and refit reads
  // case_skin.glb as usual. Adults keep the base chain.
  const refitSource = asksGown ? "gown_fit.glb" : "mpfb_bake.glb";
  const withSkinRule = (steps: RecipeStepDef[]): RecipeStepDef[] =>
    skinUnavailable
      ? steps.map((step) =>
          step.stepId === "garment_refit"
            ? { ...step, bind: { ...step.bind, glb: { from: "artifact", ref: refitSource } } }
            : step,
        )
      : steps;
  if (!asksGown) return withSkinRule([...base]);
  return withSkinRule(
    base.flatMap((step): RecipeStepDef[] => {
      if (step.stepId === "mpfb_bake") return [step, gownFitStep];
      if (step.stepId === "case_skin") {
        return [{ ...step, bind: { ...step.bind, glb: { from: "artifact", ref: "gown_fit.glb" } } }];
      }
      return [step];
    }),
  );
}

/** CH3 plain sentence for a child case_skin step that must not run. */
export const CHILD_SKIN_REFUSED_PREFIX = "Case skin is refused for this child.";

/**
 * CH3: why this child's case_skin step must not run, or undefined when the
 * computed child route may run. The child route runs only when the one age
 * decision (shared-schemas caseAgeClassification) says child (6 to under
 * 18) AND childSafetyProblems allows the whole case; missing/unusable ages
 * and under-6 stay refused here, and any safety problem refuses skin (the
 * body and clothes steps keep their own stamps). Adults never reach this:
 * their case_skin step is unchanged.
 */
export function childSkinUnavailableReason(
  scenario: Record<string, unknown>,
  phenotype: Record<string, unknown>,
): string | undefined {
  const ageClass = caseAgeClassification(phenotype["age"]);
  if (ageClass === "under_6") {
    return `${CHILD_SKIN_REFUSED_PREFIX} This child is under 6, and child skin builds only ages 6 to 17.`;
  }
  if (ageClass === "invalid") {
    return `${CHILD_SKIN_REFUSED_PREFIX} This child's age is not a usable number of years, so no skin is built. State the age in years.`;
  }
  if (ageClass === "missing") {
    return `${CHILD_SKIN_REFUSED_PREFIX} The case does not state their age in years, so no skin is built.`;
  }
  const problems = childSafetyProblems(scenario);
  if (problems.length > 0) {
    return `${CHILD_SKIN_REFUSED_PREFIX} ${problems.join(" ")}`;
  }
  return undefined;
}
/** CH4 plain sentence for a child strand_hair step that must not run. */
export const CHILD_HAIR_REFUSED_PREFIX = "Hair is refused for this child.";

/**
 * CH4: why this child's strand_hair step must not run, or undefined when
 * the hair station may run. Mirrors the CH3 skin gate: a 6-to-under-18
 * child on a case that breaks child-safety rules (CH1.R5: the child's own
 * hair sources only) gets no hair build, with the rule sentences verbatim.
 * Under-6 and unusable ages keep their bake-node refusal (the body does
 * not exist, so hair cannot run), and a safe case gets no refusal.
 */
export function childHairUnavailableReason(
  scenario: Record<string, unknown>,
  phenotype: Record<string, unknown>,
): string | undefined {
  if (caseAgeClassification(phenotype["age"]) !== "child") return undefined;
  const problems = childSafetyProblems(scenario);
  if (problems.length > 0) {
    return `${CHILD_HAIR_REFUSED_PREFIX} ${problems.join(" ")}`;
  }
  return undefined;
}
export const CHILD_UNDER_6_UNAVAILABLE =
  "This child is under 6, so no body is built. Children aged 6 to 17 can be built.";
export const CHILD_AGE_INVALID_UNAVAILABLE =
  "This child's age is not a usable number of years, so no body is built. State the age in years (children under 6 are not built at all).";

/** G1: own stem from case id, version and actor id (file-safe). */
export function suppliedStemFor(scenarioId: string, version: unknown, actorId: string): string {
  const v = typeof version === "number" && Number.isFinite(version) ? Math.trunc(version) : 1;
  const slug = (s: string): string => s.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return `${slug(scenarioId)}__v${v}__${slug(actorId)}`;
}

/** G1: sex the hair station needs, from the phenotype words the case uses. */
export function hairSexOf(phenotype: Record<string, unknown>): "female" | "male" | undefined {
  const direct = phenotype["sex"];
  if (direct === "female" || direct === "male") return direct;
  const presentation = phenotype["gender_presentation"];
  if (typeof presentation !== "string") return undefined;
  const text = presentation.toLowerCase();
  if (text.includes("female")) return "female";
  if (text.includes("male")) return "male";
  return undefined;
}

function nonEmptyValue(v: unknown): boolean {
  return v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0);
}

/** G1: deterministic hair seed per case+actor (same groom shape per person). */
export function hairSeedFor(scenarioId: string, actorId: string): number {
  const digest = createHash("sha256").update(`${scenarioId}:${actorId}`).digest();
  return digest.readUInt32BE(0) % 100000;
}

/** Manifest solved fields the anny guide may record (exposed when present). */
const ANNY_SOLVED_FIELDS = ["pregnancySolve", "breastSolve", "weightSolve", "ageSolve"] as const;

type ActorRecord = {
  actorId: string;
  role: string;
  [k: string]: unknown;
};

function fail(msg: string): never {
  throw new Error(`compile: ${msg}`);
}

function equalJSON(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** JSON-pointer get with ~0/~1 unescape; undefined when any segment misses. */
function pointerGet(root: unknown, pointer: string): unknown {
  if (pointer === "" || pointer === "/") return root;
  if (!pointer.startsWith("/")) return undefined;
  let cur: unknown = root;
  for (const raw of pointer.split("/").slice(1)) {
    const seg = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (typeof cur !== "object" || cur === null || !(seg in (cur as Record<string, unknown>))) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function resolveCasePointer(actor: ActorRecord, scenario: Record<string, unknown>, phenotype: Record<string, unknown>, pointer: string): unknown {
  if (pointer.startsWith("$/")) return pointerGet(scenario, pointer.slice(1));
  if (pointer === "/phenotype") return phenotype;
  if (pointer.startsWith("/phenotype/")) return pointerGet(phenotype, pointer.slice("/phenotype".length));
  return pointerGet(actor, pointer);
}

/** The --params JSON for generate_mesh: the case phenotype plus the top-level
 * fields generate_mesh.parse_params reads (age/body_profile/pose live inside
 * authored phenotypes; actor_role comes from the case actor). */
export function annyParamsFor(actor: ActorRecord, phenotype: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { actor_role: actor.role, phenotype: { ...phenotype } };
  for (const k of ["age", "body_profile", "pose"]) {
    if (phenotype[k] !== undefined) out[k] = phenotype[k];
  }
  return out;
}

/** Every bind dest must exist in the tool's own parser: a bind naming a flag
 * the parser lacks is a stale recipe and fails closed here, not at bake time. */
export function assertBindDests(step: RecipeStepDef, desc: ArgparseDescription): void {
  const known = new Set(desc.args.map((a) => a.dest));
  for (const dest of Object.keys(step.bind)) {
    if (!known.has(dest)) {
      fail(`step ${step.stepId} binds unknown dest ${JSON.stringify(dest)} (tool ${step.tool} declares: ${[...known].join(", ")})`);
    }
  }
}

type BuiltOutput = RecipeNode["outputs"][number];

type Ctx = {
  scenario: Record<string, unknown>;
  scenarioId: string;
  runDir: string;
  overrides: Record<string, Record<string, Record<string, unknown>>>;
  nodes: RecipeNode[];
  edges: RecipeEdge[];
  /** stepId -> node, for the stem currently being built (artifact refs). */
  byStep: Map<string, RecipeNode>;
  /** Most recent node output carrying a .glb (post-export {in} target). */
  lastGlb: { nodeId: string; output: string; path: string } | null;
  /** stem -> shipped GLB path (published runtime artifact, exists on disk). */
  shippedByStem: Map<string, string>;
  /** F1: true when compiling a saved case object rather than a fixture. */
  savedMode: boolean;
  /** F1: picks on the saved case (empty on the built-in path). */
  picks: FactoryRecipePick[];
  /** G1: the supplied person currently being built (null on cast route). */
  currentSupplied: { phenotypeFile: string; age: unknown } | null;
};

function substituteVars(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(v);
  return out;
}

function commandFor(
  runKind: RecipeStepDef["runKind"],
  toolAbs: string,
  args: ArgparseParam[],
  views: RecipeParamView[],
  opts: { savedRoute?: boolean } = {},
): string[] {
  const head =
    runKind === "python"
      ? ["mise", "exec", "--", "python3", toolAbs]
      : runKind === "blender"
        ? // G2-5e: the Blender 5.3 env override applies only on the saved-case
          // route. Reading it for shipped people changed their command hashes
          // whenever the recipe server filled its default.
          [
            opts.savedRoute === true ? (process.env["OPENCLINXR_BLENDER_53"] ?? "blender") : "blender",
            "--background",
            "--python-exit-code",
            "1",
            "--python",
            toolAbs,
            "--",
          ]
        : extname(toolAbs) === ".mjs" || extname(toolAbs) === ".js" || extname(toolAbs) === ".cjs"
          ? ["node", toolAbs]
          : ["pnpm", "exec", "tsx", toolAbs];
  const byDest = new Map(views.map((v) => [v.dest, v]));
  const cmd = [...head];
  for (const a of args) {
    const view = byDest.get(a.dest);
    const v = view?.value;
    if (v === undefined || v === null) continue;
    // D1: table and parser defaults are shown in the view but never emitted;
    // only case values, explicit overrides, and step wiring reach argv.
    if (view?.origin === "table" || view?.origin === "default") continue;
    if (view?.suppressedBy !== undefined) continue;
    if (equalJSON(v, a.default)) continue;
    if (a.type === "boolean") {
      if (v === true) cmd.push(a.flags[0] as string);
      continue;
    }
    const render = (x: unknown): string => (typeof x === "string" ? x : typeof x === "number" || typeof x === "boolean" ? String(x) : JSON.stringify(x));
    if (a.positional) {
      if (Array.isArray(v)) for (const item of v) cmd.push(render(item));
      else cmd.push(render(v));
      continue;
    }
    const flag = a.flags[0] as string | undefined;
    if (a.repeatable && Array.isArray(v)) {
      if (flag === undefined) continue;
      for (const item of v) cmd.push(flag, render(item));
      continue;
    }
    // Catalog view-only fields name no CLI flag and are never emitted.
    if (flag === undefined) continue;
    cmd.push(flag, render(v));
  }
  return cmd;
}

/**
 * The last recorded invocation of step.tool in the actor's provenance sidecar,
 * as dest -> value. Flags are matched against the tool's own parser; output
 * flags (dests the step binds to an output) and "{...}" placeholders are
 * skipped. Missing or unreadable sidecar -> empty map.
 */
export function recordedArgvValues(step: RecipeStepDef, desc: ArgparseDescription, vars: Record<string, string>): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (step.recordedArgv === undefined) return out;
  const file = substituteVars(step.recordedArgv.sidecar, vars);
  if (!existsSync(file)) return out;
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    return out;
  }
  let argv: unknown[] | undefined;
  const walk = (o: unknown): void => {
    if (Array.isArray(o)) {
      for (const v of o) walk(v);
      return;
    }
    if (o === null || typeof o !== "object") return;
    const rec = o as Record<string, unknown>;
    if (rec["tool"] === step.tool && Array.isArray(rec["argv"])) argv = rec["argv"] as unknown[];
    for (const v of Object.values(rec)) walk(v);
  };
  walk(doc);
  if (argv === undefined) return out;
  const byFlag = new Map<string, ArgparseParam>();
  for (const a of desc.args) for (const f of a.flags) byFlag.set(f, a);
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (typeof tok !== "string") continue;
    const a = byFlag.get(tok);
    if (a === undefined) continue;
    if (a.type === "boolean") {
      out.set(a.dest, true);
      continue;
    }
    const raw = argv[i + 1];
    i += 1;
    if (typeof raw !== "string" || /^\{.*\}$/.test(raw)) continue;
    if (step.bind[a.dest]?.from === "output") continue;
    const num = Number(raw);
    out.set(a.dest, (a.type === "number" || a.type === "integer") && raw.trim() !== "" && Number.isFinite(num) ? num : raw);
  }
  return out;
}

function tableDefault(step: RecipeStepDef, dest: string, desc: ArgparseDescription, reference: unknown, outputStem: string): unknown {
  for (const { table, key } of step.tableDefaults?.[dest] ?? []) {
    const t = desc.tables?.[table] as Record<string, unknown> | undefined;
    if (!t) continue;
    // Mirror the tool's own lookup keys: raw reference (None arrives as the
    // JSON "None" key, matching dict.get(args.reference)), then "" (matching
    // dict.get(args.reference or "")), or the node's own output stem.
    const keys = key === "reference"
      ? [reference === null || reference === undefined ? "None" : String(reference), ...(reference === null || reference === undefined ? [""] : [])]
      : [outputStem];
    for (const k of keys) {
      if (Object.hasOwn(t, k)) return t[k];
    }
  }
  return undefined;
}

/**
 * G2 input fallback: an artifact input whose upstream output does not exist
 * on disk resolves to the actor's shipped GLB (when the stem has one).
 * The edge is marked seed "shipped"; once the upstream output exists, the
 * edge uses it again. Without a shipped GLB the upstream path is kept and
 * the run fails at copyBefore with the missing source named.
 */
function resolveArtifactInput(ctx: Ctx, dirStem: string, upstreamPath: string): { path: string; seeded: boolean } {
  if (existsSync(upstreamPath)) return { path: upstreamPath, seeded: false };
  const shipped = ctx.shippedByStem.get(dirStem);
  if (shipped !== undefined) return { path: shipped, seeded: true };
  return { path: upstreamPath, seeded: false };
}

/**
 * G3 dropdown choices: read from disk when the tool's own parser declares
 * none. glob resolves against the repo root (absolute globs pass through);
 * capture is a regex applied to each matched path whose single group gives
 * the value. A capture of the form "json:<key>" instead parses each matched
 * JSON file (flat object of objects) and collects distinct string <key>s.
 * Parser-declared choices always win; disk fills only the null case.
 */
export function choicesFromDisk(glob: string, capture: string): unknown[] {
  if (capture.startsWith("json:")) {
    const key = capture.slice("json:".length);
    const out = new Set<string>();
    for (const f of globSync(glob, { cwd: REPO, absolute: true }).sort((a, b) => Number(a > b) - Number(a < b))) {
      if (!f.endsWith(".json")) continue;
      let doc: unknown;
      try {
        doc = JSON.parse(readFileSync(f, "utf8")) as unknown;
      } catch {
        continue;
      }
      if (doc === null || typeof doc !== "object" || Array.isArray(doc)) continue;
      for (const v of Object.values(doc as Record<string, unknown>)) {
        if (v !== null && typeof v === "object" && typeof (v as Record<string, unknown>)[key] === "string") {
          out.add((v as Record<string, unknown>)[key] as string);
        }
      }
    }
    return [...out].sort((a, b) => Number(a > b) - Number(a < b));
  }
  const re = new RegExp(capture);
  const out = new Set<string>();
  // Absolute matches: the capture sees the absolute path, so an absolute
  // glob yields absolute choice values (valid groom dir paths).
  for (const p of globSync(glob, { cwd: REPO, absolute: true }).sort((a, b) => Number(a > b) - Number(a < b))) {
    const m = re.exec(p);
    if (m?.[1] !== undefined) out.add(m[1]);
  }
  return [...out].sort((a, b) => Number(a > b) - Number(a < b));
}

function identityFor(
  step: RecipeStepDef,
  params: RecipeParamView[],
  outByName: Map<string, { resolvedPath: string }>,
): { identityWhen?: RecipeNode["identityWhen"] } {
  const rule = step.identityWhen;
  if (rule === undefined) return {};
  const from = params.find((p) => p.dest === rule.input)?.value;
  const report = outByName.get(rule.report)?.resolvedPath;
  const to = outByName.get(rule.output)?.resolvedPath;
  if (typeof from !== "string" || report === undefined || to === undefined) {
    fail(`step ${step.stepId}: identityWhen names an unknown input/report/output`);
  }
  return { identityWhen: { report, pointer: rule.pointer, equals: rule.equals, from, to } };
}

/** F2b: a plain garment name (`.mhclo` basename) to its cached file; shortest path wins. */
export function resolveGarmentToken(token: string): string | undefined {
  const matches = globSync(`.openclinxr-local/provider-cache/garments/sources/**/${token}.mhclo`, {
    cwd: REPO,
    absolute: true,
  }).sort((a, b) => a.length - b.length);
  return matches[0];
}

/** Marks every emitted dest after the first in each `exclusive` group as suppressed. */
export function applyExclusive(step: RecipeStepDef, params: RecipeParamView[]): void {
  for (const group of step.exclusive ?? []) {
    let winner: string | undefined;
    for (const dest of group) {
      const view = params.find((p) => p.dest === dest);
      if (view === undefined || view.value === null || view.value === undefined) continue;
      if (view.origin === "table" || view.origin === "default") continue;
      if (view.type === "boolean" && view.value !== true) continue;
      if (winner === undefined) winner = dest;
      else view.suppressedBy = winner;
    }
  }
}

export function applyChoicesFrom(step: RecipeStepDef, params: RecipeParamView[]): void {
  const specs = step.choicesFrom;
  if (specs === undefined) return;
  for (const [dest, spec] of Object.entries(specs)) {
    const view = params.find((p) => p.dest === dest);
    if (view === undefined || view.choices != null) continue;
    try {
      view.choices = choicesFromDisk(spec.glob, spec.capture);
    } catch {
      /* a bad glob/capture leaves choices null, never fails the compile */
    }
  }
}

/**
 * G1/J1 garment choices: keep only offerable ("pass") rows of the fifth
 * field and label them from GARMENTS_BY_FILE (garment-table.ts, the one repo
 * table). Failed rows and lab coats ("worn over a scrub top") are never
 * offered as a top choice -- the recipe page reads these compiled choices.
 * A describe failure leaves choices untouched rather than failing compile.
 *
 * K4 gown pose gate: the hospital gown (pass lying/standing, fail seated/
 * walking in its table row) has no .mhclo in the disk globs, so compile
 * adds it to the upper choices only when this patient lies on a bed,
 * stretcher or exam table (placement supportSurface), and never offers
 * it otherwise. A recipe that asks for the gown for a patient who does
 * not lie on a support -- including after the room/placement changed
 * under an earlier choice -- is refused here with the table's plain
 * sentence, never baked silently.
 */
export function applyGarmentChoiceRules(
  step: RecipeStepDef,
  params: RecipeParamView[],
  actor?: ActorRecord,
  phenotype?: Record<string, unknown>,
): void {
  if (step.stepId !== "mpfb_bake") return;
  const upper = params.find((candidate) => candidate.dest === "upper_mhclo");
  // CH2/CH2b: a child (under 18, per the one age decision in
  // shared-schemas — 17.5 is a child, NaN/text ages never read as adults)
  // is offered only garments marked for children whose tested range
  // covers this child's age and that were tested on this child's sex
  // (garment-table.ts, the one marked list). Adults skip this entirely:
  // their choices are unchanged. The age may live on the actor (saved
  // case) or the entries phenotype (built-in path), so read both homes.
  const phenotypeAgeClass = caseAgeClassification(phenotype?.["age"]);
  const phenotypeAge =
    phenotypeAgeClass === "child" || phenotypeAgeClass === "adult"
      ? (phenotype?.["age"] as number)
      : undefined;
  const childAge = actorAgeYears(actor) ?? phenotypeAge;
  const child = childAge !== undefined ? childAge < 18 : actor !== undefined && isChildActor(actor);
  const actorPhenotype =
    phenotype ??
    (actor?.["phenotype"] !== null && typeof actor?.["phenotype"] === "object"
      ? (actor["phenotype"] as Record<string, unknown>)
      : undefined);
  const childSex = actorPhenotype === undefined ? undefined : hairSexOf(actorPhenotype);
  const gownRefusal = hospitalGownRefusal(actor);
  const asksGown =
    isHospitalGownToken(upper?.value) ||
    (Array.isArray(phenotype?.["garmentLayers"]) &&
      (phenotype["garmentLayers"] as unknown[]).some((layer) => isHospitalGownToken(layer)));
  // CH2b (review): a child hospital gown is refused in compile too,
  // including a stored pick — a gown over a top and shorts is a later card.
  if (asksGown && child) {
    fail(
      "The hospital gown is not offered to a child. A child gown would only ever be worn over a marked child top and bottoms, which is a later step; choose a marked child top instead.",
    );
  }
  if (asksGown && gownRefusal !== null) fail(gownRefusal);
  for (const dest of ["upper_mhclo", "lower_mhclo", "shoe_mhclo"]) {
    const view = params.find((candidate) => candidate.dest === dest);
    if (view === undefined || !Array.isArray(view.choices)) continue;
    try {
      const labels: Record<string, string> = {};
      const kept = view.choices.filter((choice) => {
        if (typeof choice !== "string") return false;
        const row = garmentRowForToken(choice);
        if (row === undefined || !row.offerable) return false;
        if (child && !garmentChildOfferable(choice, childAge, childSex)) return false;
        if (dest === "upper_mhclo" && isHospitalGownToken(choice) && gownRefusal !== null) return false;
        labels[choice] = row.plain;
        return true;
      });
      view.choices = kept;
      if (Object.keys(labels).length > 0) view.choiceLabels = labels;
    } catch {
      /* labels are presentation; the bake still refuses unknown garments */
    }
  }
  // K4: offer the gown (no .mhclo on disk) only where it passes: patient
  // lying. The row is the one garment table's pass row, labelled there.
  // CH2: never to a child — the gown is not child-marked, and a child gown
  // would only ever be worn over a top and bottoms anyway.
  if (upper !== undefined && Array.isArray(upper.choices) && gownRefusal === null
    && actor?.role === "patient" && !child) {
    try {
      const row = garmentRowForToken(HOSPITAL_GOWN_TOKEN);
      if (row?.offerable === true && !upper.choices.includes(HOSPITAL_GOWN_TOKEN)) {
        upper.choices = [...upper.choices, HOSPITAL_GOWN_TOKEN];
        upper.choiceLabels = { ...(upper.choiceLabels ?? {}), [HOSPITAL_GOWN_TOKEN]: row.plain };
      }
    } catch {
      /* labels are presentation; the bake still refuses unknown garments */
    }
  }
}

/**
 * G1 supplied-person rules on compiled views (saved case, own stem):
 * the body bakes no second hair (`--hair-style none`); table/default
 * garments never stand in for a missing pick; a dress upper carries no
 * trousers; garment_refit uses neutral poses, not the cast poses file;
 * eye colour has no station default stand-in; strand hair choices are
 * the station menu for this person, with old values marked chooseAgain.
 */
export function applySuppliedRules(
  ctx: Ctx,
  step: RecipeStepDef,
  actor: ActorRecord,
  phenotype: Record<string, unknown>,
  params: RecipeParamView[],
): void {
  if (ctx.currentSupplied === null) return;
  const viewOf = (dest: string): RecipeParamView | undefined => params.find((p) => p.dest === dest);
  const nonEmpty = (v: unknown): boolean =>
    v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0);

  if (step.stepId === "mpfb_bake") {
    const hair = viewOf("hair_style");
    if (hair !== undefined) {
      hair.value = "none";
      hair.origin = "bind";
      delete hair.chooseAgain;
    }
    for (const dest of ["upper_mhclo", "lower_mhclo", "shoe_mhclo"]) {
      const view = viewOf(dest);
      if (view !== undefined && (view.origin === "table" || view.origin === "default")) view.value = null;
    }
    const upper = viewOf("upper_mhclo");
    if (typeof upper?.value === "string") {
      try {
        if (garmentRowForToken(upper.value)?.klass === "dress") {
          const lower = viewOf("lower_mhclo");
          if (lower !== undefined) lower.value = null;
        }
      } catch {
        /* garment table unavailable: the bake's own refusal still applies */
      }
    }
    return;
  }
  if (step.stepId === "garment_refit") {
    const poses = viewOf("poses");
    if (poses !== undefined) poses.value = null;
    return;
  }
  if (step.stepId === "eye_texture") {
    const colour = viewOf("colour");
    const pick = findFactoryPick(ctx.picks, [actor.actorId], ["eye_texture"], "colour");
    if (colour !== undefined && pick === undefined && !nonEmpty(phenotype["eye_color"])) colour.value = null;
    return;
  }
  if (step.stepId === "strand_hair" && step.tool.includes("hair-station-cli")) {
    const age = typeof phenotype["age"] === "number" ? phenotype["age"] : undefined;
    const sex = hairSexOf(phenotype);
    const styleView = viewOf("style-id");
    if (styleView !== undefined) {
      const choices =
        age !== undefined && sex !== undefined
          ? hairStylesOfferedTo(hairAudienceGroupFor(age, sex)).map((entry) => entry.id)
          : HAIR_STYLE_MENU.map((entry) => entry.id);
      styleView.choices = choices;
      const current = styleView.value;
      if (typeof current === "string" && choices.includes(current)) {
        delete styleView.chooseAgain;
      } else {
        if (nonEmpty(current)) styleView.chooseAgain = true;
        styleView.value = null;
      }
    }
    const colourView = viewOf("colour");
    if (colourView !== undefined) {
      const choices = HAIR_COLOURS.filter(
        (c) => c.name !== "gray" && !(age !== undefined && age < 18 && c.greyFamily),
      ).map((c) => c.name);
      colourView.choices = choices;
      const current = colourView.value;
      const resolved = typeof current === "string" ? resolveHairColour(current) : null;
      if (resolved?.name != null && choices.includes(resolved.name)) {
        colourView.value = resolved.name;
        delete colourView.chooseAgain;
      } else {
        if (nonEmpty(current)) colourView.chooseAgain = true;
        colourView.value = null;
      }
    }
    const seedView = viewOf("seed");
    if (seedView !== undefined && seedView.origin !== "override") {
      seedView.value = hairSeedFor(ctx.scenarioId, String(actor.actorId));
      seedView.origin = "bind";
    }
    const sexView = viewOf("sex");
    if (sexView !== undefined) {
      sexView.value = sex ?? null;
      if (sex !== undefined) sexView.origin = "bind";
    }
  }
}

function buildRegistryNode(
  ctx: Ctx,
  step: RecipeStepDef,
  actor: ActorRecord,
  phenotype: Record<string, unknown>,
  stem: string | null,
): RecipeNode {
  const desc = describeTool(step.tool);
  assertBindDests(step, desc);
  const nodeId = stem ? `${stem}__${step.stepId}` : `${actor.actorId}__${step.stepId}`;
  const dirStem = stem ?? actor.actorId;
  const baseVars: Record<string, string> = {
    runDir: ctx.runDir,
    stem: dirStem,
    actorId: String(actor.actorId),
    scenarioId: ctx.scenarioId,
    repo: REPO,
  };
  const recorded = recordedArgvValues(step, desc, baseVars);
  // Resolve the reference-family value first: table defaults key off it.
  const refOverride = overrideValue(ctx.overrides, [actor.actorId], [step.stepId], "reference");
  const refDesc = desc.args.find((a) => a.dest === "reference");
  const reference = refOverride ?? recorded.get("reference") ?? refDesc?.default ?? null;

  // First pass: resolve every artifact input to its real file. G2: an
  // upstream output that does not exist on disk resolves to the actor's
  // shipped GLB (the edge carries seed "shipped"); once the upstream
  // output exists, the edge uses it again.
  const artifactPaths = new Map<string, string>();
  const seededRefs = new Set<string>();
  for (const [dest, src] of Object.entries(step.bind)) {
    if (src.from !== "artifact") continue;
    const [refStep, refOut] = src.ref.split(".");
    const srcNode = ctx.byStep.get(refStep as string);
    const srcOut = srcNode?.outputs.find((o) => o.name === refOut);
    if (!srcNode || !srcOut) fail(`step ${step.stepId}: unknown artifact ref ${JSON.stringify(src.ref)}`);
    const resolved = resolveArtifactInput(ctx, dirStem, (srcOut as { resolvedPath: string }).resolvedPath);
    artifactPaths.set(dest, resolved.path);
    if (resolved.seeded) seededRefs.add(src.ref);
  }
  const firstArtifactDest = Object.entries(step.bind).find(([, s]) => s.from === "artifact")?.[0];
  const upstreamPath = firstArtifactDest !== undefined ? (artifactPaths.get(firstArtifactDest) as string) : null;
  // D2: in-place steps own a copy under their own stage dir. The flag points
  // at the copy, run-nodes.ts seeds it from the upstream edge's output before
  // spawning, and downstream edges read the copy — re-runs stay idempotent.
  let copyBefore: { from: string; to: string } | undefined;
  let inBase = upstreamPath;
  if (step.inPlace !== undefined) {
    const inSrc = step.bind[step.inPlace.dest];
    if (inSrc === undefined || inSrc.from !== "artifact") {
      fail(`step ${step.stepId}: inPlace dest ${JSON.stringify(step.inPlace.dest)} must bind an artifact ref`);
    }
    const inPath = artifactPaths.get(step.inPlace.dest);
    if (inPath === undefined) {
      fail(`step ${step.stepId}: inPlace dest ${JSON.stringify(step.inPlace.dest)} has unknown artifact ref`);
    }
    const owned = join(ctx.runDir, dirStem, step.stepId, basename(inPath));
    copyBefore = { from: inPath, to: owned };
    inBase = owned;
  }
  const inVars: Record<string, string> = inBase
    ? { in: inBase, inDir: dirname(inBase), inStem: basename(inBase).replace(/\.[^.]+$/, "") }
    : {};
  const vars = { ...baseVars, ...inVars };

  const outputs: BuiltOutput[] = step.outputs.map((o) => {
    const resolvedPath = substituteVars(o.path, vars);
    return { ...o, resolvedPath, exists: existsSync(resolvedPath) };
  });
  const outByName = new Map(outputs.map((o) => [o.name, o]));
  const primaryStem = outputs.length > 0 ? basename(outputs[0]!.resolvedPath).replace(/\.[^.]+$/, "") : dirStem;

  const params: RecipeParamView[] = [];
  for (const a of desc.args) {
    if (step.hide?.includes(a.dest)) continue;
    const src = step.bind[a.dest] ?? { from: "param" as const };
    let value: unknown;
    let origin: RecipeParamView["origin"];
    if (src.from === "case") {
      // F2b: on a saved case, a factoryRecipe pick for this dest wins over
      // the case field beneath it (one home: the pick is how the value is
      // shown and edited until a person sets the case field itself).
      const savedPick =
        ctx.savedMode && src.pointer !== "/phenotype"
          ? findFactoryPick(ctx.picks, [actor.actorId], [step.stepId], a.dest)
          : undefined;
      if (savedPick !== undefined) {
        value = savedPick.value;
        origin = "override";
      } else {
        value = src.pointer === "/phenotype" ? annyParamsFor(actor, phenotype) : resolveCasePointer(actor, ctx.scenario, phenotype, src.pointer);
        origin = "case";
      }
      // G1: a recorded fallback (provenance sidecar, tool docstring, repo
      // data file) fills required args the case does not author. The value
      // is emitted (origin bind), never invented.
      if ((value === null || value === undefined) && src.fallback !== undefined) {
        value = src.fallback;
        origin = "bind";
      }
    } else if (src.from === "artifact") {
      value = artifactPaths.get(a.dest);
      if (value === undefined) fail(`step ${step.stepId}: unknown artifact ref for dest ${JSON.stringify(a.dest)}`);
      origin = "bind";
      // In-place dests run against the owned copy, not the upstream file.
      if (step.inPlace?.dest === a.dest && copyBefore !== undefined) value = copyBefore.to;
    } else if (src.from === "output") {
      const out = outByName.get(src.name);
      if (!out) fail(`step ${step.stepId}: unknown output ${JSON.stringify(src.name)}`);
      value = out.resolvedPath;
      origin = "bind";
    } else if (src.from === "const") {
      value = src.value;
      origin = "bind";
    } else if (src.from === "phenotypeFile") {
      // G1: supplied route only; null on the cast route (flag omitted).
      value = ctx.currentSupplied?.phenotypeFile ?? null;
      origin = "bind";
    } else if (src.from === "stem") {
      value = ctx.currentSupplied !== null ? dirStem : null;
      origin = "bind";
    } else if (src.from === "suppliedConst") {
      const age = phenotype["age"];
      const adultOnlyBlocked = src.adultOnly === true && !(typeof age === "number" && age >= 18);
      value =
        ctx.currentSupplied !== null && !adultOnlyBlocked
          ? typeof src.value === "string"
            ? substituteVars(src.value, { repo: REPO })
            : src.value
          : null;
      origin = "bind";
    } else {
      // Param resolution order: explicit override, case pointer the step
      // declares (stays case-first for authoring scenarios while the bind
      // stays override-routed), recorded step default, tool table, parser
      // default. Overrides and recorded defaults are emitted; table and
      // parser defaults are shown but left for the tool to resolve.
      const override = overrideValue(ctx.overrides, [actor.actorId], [step.stepId], a.dest);
      const casePointer = step.paramCaseRead?.[a.dest];
      const cased = casePointer !== undefined ? resolveCasePointer(actor, ctx.scenario, phenotype, casePointer) : undefined;
      if (override !== undefined) {
        value = override;
        origin = "override";
      } else if (cased !== null && cased !== undefined) {
        value = cased;
        origin = "case";
      } else if (recorded.has(a.dest)) {
        value = recorded.get(a.dest);
        origin = "recorded";
      } else if (step.paramDefaults !== undefined && Object.hasOwn(step.paramDefaults, a.dest) && step.paramDefaults[a.dest] !== undefined) {
        value = step.paramDefaults[a.dest];
        origin = "bind";
      } else {
        const tabled = tableDefault(step, a.dest, desc, reference, primaryStem);
        if (tabled !== undefined) {
          value = tabled;
          origin = "table";
        } else {
          value = a.default;
          origin = "default";
        }
      }
    }
    const pickView =
      ctx.savedMode && origin === "override"
        ? findFactoryPick(ctx.picks, [actor.actorId], [step.stepId], a.dest)
        : undefined;
    // One home (F2-0.3): a param shown from a pick never also exposes the
    // case pointer beneath it, so an edit cannot land in both places.
    const casePointerView =
      pickView !== undefined
        ? undefined
        : src.from === "case"
          ? src.pointer
          : origin === "case"
            ? step.paramCaseRead?.[a.dest]
            : undefined;
    params.push({
      ...a,
      source: src,
      value: value ?? null,
      origin,
      editable: src.from === "case" || src.from === "param",
      ...(casePointerView !== undefined ? { casePointer: casePointerView } : {}),
      ...(pickView !== undefined
        ? { pick: { targetId: pickView.targetId, stepId: pickView.stepId, param: pickView.param, source: pickView.source, kept: pickView.kept } }
        : {}),
    });
  }

  applyChoicesFrom(step, params);
  applyExclusive(step, params);

  // F2b: build is a phenotype field with no mpfb parser dest of its own.
  // Show it as a param view on the bake node (view only: the value reaches
  // the tools through the merged phenotype above, never through argv).
  if (step.stepId === "mpfb_bake" && !params.some((candidate) => candidate.dest === "build")) {
    const buildPick = ctx.savedMode ? findFactoryPick(ctx.picks, [actor.actorId], ["mpfb_bake"], "build") : undefined;
    const buildValue = buildPick !== undefined ? buildPick.value : (phenotype["build"] ?? null);
    params.push({
      dest: "build",
      flags: [],
      positional: false,
      type: "string",
      required: false,
      default: null,
      choices: ["slender", "average", "athletic", "heavy"],
      nargs: null,
      repeatable: false,
      help: "phenotype build (case field; draft fills it as a pick)",
      source: { from: "param" },
      value: buildValue,
      origin: buildPick !== undefined ? "override" : buildValue !== null && buildValue !== undefined ? "case" : "default",
      editable: true,
      ...(buildPick === undefined && buildValue !== null && buildValue !== undefined
        ? { casePointer: "/phenotype/build" }
        : {}),
      ...(buildPick !== undefined
        ? {
            pick: {
              targetId: buildPick.targetId,
              stepId: buildPick.stepId,
              param: buildPick.param,
              source: buildPick.source,
              kept: buildPick.kept,
            },
          }
        : {}),
    });
  }

  // F2b clothes: picks store plain garment names; the bake argv needs the
  // real .mhclo file. Resolve a plain name to its cached file here.
  if (step.stepId === "mpfb_bake") {
    for (const dest of ["upper_mhclo", "lower_mhclo", "shoe_mhclo"]) {
      const view = params.find((candidate) => candidate.dest === dest);
      if (view === undefined || typeof view.value !== "string" || view.value.includes("/")) continue;
      const resolved = resolveGarmentToken(view.value);
      if (resolved !== undefined) view.value = resolved;
    }
  }

  // G1: garment choices keep only fit-tested rows (labelled from the one
  // garment table); supplied-person rules remove stand-ins and validate
  // station hair values before the command is frozen.
  applyGarmentChoiceRules(step, params, actor, phenotype);
  applySuppliedRules(ctx, step, actor, phenotype, params);

  // K5 gown fit: its two library garments are fixed by the step (plain
  // tokens); resolve them to their cached files for the argv, as above.
  if (step.stepId === "gown_fit") {
    for (const dest of ["top_mhclo", "skirt_mhclo"]) {
      const view = params.find((candidate) => candidate.dest === dest);
      if (view === undefined || typeof view.value !== "string" || view.value.includes("/")) continue;
      const resolved = resolveGarmentToken(view.value);
      if (resolved !== undefined) view.value = resolved;
    }
  }

  // K5: the gown pick never reaches the bake argv (it has no .mhclo: the
  // bake would look for a garment file that does not exist). The bake
  // carries the fixed host top instead -- crudegown, a passing dress row
  // worn with no trousers, whose mesh slot gown_fit replaces fully -- and
  // no lower garment. The view keeps the picked token, so the page shows
  // "Hospital gown"; the substitution itself is recorded by the gown_fit
  // node's own top/skirt params and by this command. The shoe is untouched.
  const gownBake =
    step.stepId === "mpfb_bake" && actorAsksHospitalGown(ctx.overrides, String(actor.actorId), phenotype);
  let gownDisplay: { value: unknown; origin: RecipeParamView["origin"] } | undefined;
  if (gownBake) {
    const upper = params.find((candidate) => candidate.dest === "upper_mhclo");
    if (upper !== undefined) {
      gownDisplay = { value: upper.value, origin: upper.origin };
      upper.value = resolveGarmentToken(GOWN_HOST_TOP_TOKEN) ?? GOWN_HOST_TOP_TOKEN;
      upper.origin = "bind";
    }
    const lower = params.find((candidate) => candidate.dest === "lower_mhclo");
    if (lower !== undefined) {
      lower.value = null;
      lower.origin = "bind";
    }
  }

  const toolAbs = resolve(REPO, step.tool);
  const command = commandFor(step.runKind, toolAbs, desc.args.filter((a) => !step.hide?.includes(a.dest)), params, {
    savedRoute: ctx.savedMode,
  });

  if (gownBake && gownDisplay !== undefined) {
    const upper = params.find((candidate) => candidate.dest === "upper_mhclo");
    if (upper !== undefined) {
      upper.value = gownDisplay.value;
      upper.origin = gownDisplay.origin;
    }
  }

  const node: RecipeNode = {
    nodeId,
    stepId: step.stepId,
    title: step.title,
    family: step.family,
    actorId: String(actor.actorId),
    ...(typeof actor["displayName"] === "string" && (actor["displayName"] as string).length > 0
      ? { actorName: actor["displayName"] as string }
      : {}),
    ...(stem ? { stem } : {}),
    tool: step.tool,
    toolSha256: stepToolSha256(desc.toolSha256, step.helperFiles),
    runKind: step.runKind,
    params,
    outputs,
    copyBefore,
    ...identityFor(step, params, outByName),
    command,
    state: { kind: "cached", reason: "compiled", commandHash: "" },
  };

  // Anny solved fields: a previous run's manifest records them; surface the
  // keys the manifest actually carries (absent on a fresh run).
  if (step.stepId === "anny_guide") {
    const manifest = outByName.get("manifest");
    if (manifest && existsSync(manifest.resolvedPath)) {
      try {
        const prev = JSON.parse(readFileSync(manifest.resolvedPath, "utf8")) as Record<string, unknown>;
        for (const k of ANNY_SOLVED_FIELDS) {
          if (prev[k] !== undefined && !outByName.has(k)) {
            node.outputs.push({ name: k, kind: "json", path: manifest.path, resolvedPath: manifest.resolvedPath, exists: true });
          }
        }
      } catch {
        /* a half-written manifest is not a recipe input */
      }
    }
  }

  for (const o of outputs) {
    if (o.resolvedPath.endsWith(".glb")) ctx.lastGlb = { nodeId, output: o.name, path: o.resolvedPath };
  }

  // Seeded picks from the case.
  if (step.seededPicks) {
    const picks = step.seededPicks
      .map((s) => ({
        pointer: s.pointer,
        value: resolveCasePointer(actor, ctx.scenario, phenotype, s.pointer),
        seed: resolveCasePointer(actor, ctx.scenario, phenotype, s.seedPointer),
        note: s.note,
      }))
      .filter((p) => p.value !== undefined || p.seed !== undefined);
    if (picks.length > 0) node.seededPicks = picks;
  }

  ctx.nodes.push(node);
  if (stem) ctx.byStep.set(step.stepId, node);
  for (const [dest, src] of Object.entries(step.bind)) {
    if (src.from !== "artifact") continue;
    const [fromStep, fromOut] = (src.ref as string).split(".");
    const from = ctx.byStep.get(fromStep as string);
    if (!from) fail(`step ${step.stepId}: edge from unknown node ${JSON.stringify(fromStep)}`);
    ctx.edges.push({
      edgeId: `${from.nodeId}::${nodeId}::${dest}`,
      from: from.nodeId,
      fromOutput: fromOut as string,
      to: nodeId,
      toInput: dest,
      ...(seededRefs.has(src.ref) ? { seed: "shipped" as const } : {}),
    });
  }
  // D3: --reference is an anny manifest id resolved from a tracked directory
  // by the materializer. When the reference is set (override, case, or the
  // shipped GLB's recorded argv), draw the provenance edge anny_guide.manifest ->
  // mpfb_bake.reference; the flag value itself stays the id. The materializer
  // reads the TRACKED apps/ui-xr/public manifest for that id, never this run's
  // anny_guide output, so the edge is shipped-seeded: an unbuilt or re-run
  // guide does not make the bake stale.
  if (step.stepId === "mpfb_bake") {
    const refView = node.params.find((p) => p.dest === "reference");
    if (refView !== undefined && refView.value !== null && refView.value !== undefined &&
      (refView.origin === "override" || refView.origin === "case" || refView.origin === "recorded")) {
      const anny = ctx.byStep.get("anny_guide");
      const manifest = anny?.outputs.find((o) => o.name === "manifest");
      if (anny !== undefined && manifest !== undefined) {
        ctx.edges.push({
          edgeId: `${anny.nodeId}::${nodeId}::reference`,
          from: anny.nodeId,
          fromOutput: "manifest",
          to: nodeId,
          toInput: "reference",
          seed: "shipped",
        });
      }
    }
  }
  return node;
}

type ManifestStage = {
  id: string;
  name: string;
  tool: string;
  kind: "node" | "python" | "blender";
  argv: string[];
  inputs?: Array<{ name: string; gitRef?: string; path?: string; sha256: string }>;
};

function stagePlaceholders(template: string, vars: Record<string, string>): string {
  return substituteVars(template, vars);
}

function buildPostExportNode(ctx: Ctx, actor: ActorRecord, stem: string, stage: ManifestStage): RecipeNode {
  const nodeId = `${stem}__post_export_${stage.id}_${stage.name}`;
  const hasIn = stage.argv.some((a) => a.includes("{in}"));
  const hasOut = stage.argv.some((a) => a.includes("{out}"));
  const prev = ctx.nodes[ctx.nodes.length - 1];
  let inPath: string;
  let fromNode: RecipeNode | null = null;
  // Both shapes read the latest GLB in the chain: a previous node's first
  // output can be a directory (humanoid_lod's catalog), which copy-first
  // cannot copy (ENOTSUP) and no GLB tool can read.
  if (hasIn || ctx.lastGlb) {
    if (!ctx.lastGlb) fail(`post-export stage ${stage.id}: no GLB output to feed {in}`);
    inPath = ctx.lastGlb.path;
    fromNode = ctx.nodes.find((n) => n.nodeId === ctx.lastGlb!.nodeId) ?? null;
  } else {
    // In-place stage (names {out} but not {in}): copy-first from the previous node.
    const primary = prev?.outputs[0];
    if (!prev || !primary) fail(`post-export stage ${stage.id}: no previous output to feed {out}`);
    inPath = primary.resolvedPath;
    fromNode = prev;
  }
  const outDir = join(ctx.runDir, stem, "post_export");
  const out = hasOut ? join(outDir, `${stage.id}-${stage.name}.glb`) : inPath;
  const vars = {
    in: inPath,
    out,
    outdir: outDir,
    inBase: basename(inPath).replace(/\.glb$/i, ""),
  };
  const command: string[] =
    stage.kind === "node"
      ? ["pnpm", "exec", "tsx", resolve(REPO, stage.tool.split("#")[0] as string), ...stage.argv.map((a) => stagePlaceholders(a, vars))]
      : stage.kind === "python"
        ? ["mise", "exec", "--", "python3", resolve(REPO, stage.tool.split("#")[0] as string), ...stage.argv.map((a) => stagePlaceholders(a, vars))]
        : ["blender", "--background", "--python-exit-code", "1", "--python", resolve(REPO, stage.tool.split("#")[0] as string), "--", ...stage.argv.map((a) => stagePlaceholders(a, vars))];

  // Params from the tool's own parser where it has one; tools that hand-roll
  // argv parsing (no parseArgs call) get no params — the stage argv above is
  // already the recipe. G1: the stage argv IS the invocation, so map its
  // substituted tokens back onto parser dests — a required dest naming a
  // flag the argv carries (e.g. --in {in}) resolves to that real value
  // (origin bind) instead of the parser default null.
  let params: RecipeParamView[] = [];
  let toolSha256 = "";
  try {
    const desc = describeTool(stage.tool.split("#")[0] as string);
    toolSha256 = desc.toolSha256;
    const stepKeys = [stage.id, stage.name, `post_export_${stage.id}_${stage.name}`];
    // Object-level lookup (F2-0.4): the old built-in result chose one whole
    // override object (`overrides[id] ?? overrides[name]`); per-dest lookup
    // across keys would newly apply name-only params it hid.
    const stepOverride = overrideObject(ctx.overrides, [actor.actorId], stepKeys);
    const substituted = stage.argv.map((a) => stagePlaceholders(a, vars));
    const flagValues = new Map<string, string>();
    const positionals: string[] = [];
    const booleanDests = new Set(desc.args.filter((a) => a.type === "boolean").flatMap((a) => a.flags));
    for (let i = 0; i < substituted.length; i++) {
      const tok = substituted[i] as string;
      if (tok.startsWith("--") && tok.length > 2) {
        const eq = tok.indexOf("=");
        if (eq >= 0) {
          flagValues.set(tok.slice(0, eq), tok.slice(eq + 1));
        } else if (booleanDests.has(tok)) {
          flagValues.set(tok, "true");
        } else if (i + 1 < substituted.length && !(substituted[i + 1] as string).startsWith("--")) {
          flagValues.set(tok, substituted[i + 1] as string);
          i++;
        } else {
          flagValues.set(tok, "");
        }
      } else if (tok.length > 0) {
        positionals.push(tok);
      }
    }
    const positionalArgs = desc.args.filter((a) => a.positional);
    params = desc.args.map((a) => {
      const override = stepOverride?.[a.dest];
      if (override !== undefined) {
        const pickView = ctx.savedMode ? findFactoryPick(ctx.picks, [actor.actorId], stepKeys, a.dest) : undefined;
        return {
          ...a,
          source: { from: "param" as const },
          value: override,
          origin: "override" as RecipeParamView["origin"],
          editable: true,
          ...(pickView !== undefined
            ? { pick: { targetId: pickView.targetId, stepId: pickView.stepId, param: pickView.param, source: pickView.source, kept: pickView.kept } }
            : {}),
        };
      }
      const flag = a.flags.find((f) => flagValues.has(f));
      if (flag !== undefined) {
        const raw = flagValues.get(flag) as string;
        return {
          ...a,
          source: { from: "param" as const },
          value: a.type === "boolean" ? true : raw,
          origin: "bind" as RecipeParamView["origin"],
          editable: true,
        };
      }
      if (a.positional) {
        const idx = positionalArgs.findIndex((p) => p.dest === a.dest);
        if (idx >= 0 && idx < positionals.length) {
          return {
            ...a,
            source: { from: "param" as const },
            value: positionals[idx],
            origin: "bind" as RecipeParamView["origin"],
            editable: true,
          };
        }
      }
      return {
        ...a,
        source: { from: "param" as const },
        value: a.default,
        origin: "default" as RecipeParamView["origin"],
        editable: true,
      };
    });
  } catch {
    try {
      toolSha256 = readFileSync(resolve(REPO, stage.tool.split("#")[0] as string)).length.toString(16);
    } catch {
      fail(`post-export stage ${stage.id}: tool missing: ${stage.tool}`);
    }
  }

  const outputs: BuiltOutput[] = hasOut
    ? [{ name: "glb", kind: "glb", path: `{runDir}/${stem}/post_export/${stage.id}-${stage.name}.glb`, resolvedPath: out, exists: existsSync(out) }]
    : [];
  // In-place post-export stages (no {in}, e.g. the viseme coupler editing its
  // single positional): the tool runs against its own output path, seeded by
  // copyBefore from the previous node's GLB.
  const copyBefore = !hasIn && hasOut ? { from: inPath, to: out } : undefined;
  // Repo-path inputs are staged to {outdir}/.inputs/<name>, where the stage argv
  // expects them (run-chain.ts does the same). gitRef inputs are not staged.
  const stageInputs = (stage.inputs ?? [])
    .filter((inp): inp is { name: string; path: string; sha256: string } => typeof inp.path === "string")
    .map((inp) => ({ name: inp.name, from: resolve(REPO, inp.path), to: join(outDir, ".inputs", inp.name), sha256: inp.sha256 }));
  const node: RecipeNode = {
    nodeId,
    stepId: `post_export_${stage.id}_${stage.name}`,
    title: `Post-export ${stage.id} ${stage.name}`,
    family: "actor",
    actorId: String(actor.actorId),
    stem,
    tool: stage.tool,
    toolSha256,
    runKind: stage.kind,
    params,
    outputs,
    copyBefore,
    ...(stageInputs.length > 0 ? { stageInputs } : {}),
    command,
    state: { kind: "cached", reason: "compiled", commandHash: "" },
  };
  ctx.nodes.push(node);
  ctx.byStep.set(node.stepId, node);
  if (fromNode) {
    ctx.edges.push({
      edgeId: `${fromNode.nodeId}::${nodeId}::{in}`,
      from: fromNode.nodeId,
      fromOutput: ctx.lastGlb !== null && ctx.lastGlb.nodeId === fromNode.nodeId ? ctx.lastGlb.output : (fromNode.outputs[0]?.name ?? ""),
      to: nodeId,
      toInput: "{in}",
    });
  }
  for (const o of outputs) {
    if (o.resolvedPath.endsWith(".glb")) ctx.lastGlb = { nodeId, output: o.name, path: o.resolvedPath };
  }
  return node;
}

type CatalogNodeKey =
  | { kind: "room"; environmentId: string }
  | { kind: "equipment"; subjectId: string; equipmentIndex: number };

/** Room chain GLB file name: the same transform runRoomChain applies to the env id. */
function roomChainGlb(environmentId: string): string {
  return `infinigen-${environmentId.replace(/_room_v\d+$/, "").replaceAll("_", "-")}.chain.glb`;
}

function catalogArgs(step: RecipeStepDef, recipeValues: Record<string, unknown>): ArgparseParam[] {
  const catalog = step.catalog;
  if (catalog === undefined) fail(`step ${step.stepId}: catalog node needs a catalog station`);
  const stationSchema = factoryStationSchemas[catalog.stationId as ProductionStationId];
  if (stationSchema === undefined) fail(`step ${step.stepId}: unknown catalog station ${JSON.stringify(catalog.stationId)}`);
  const schema: StationJsonSchema = stationSchema.jsonSchema.input();
  const args: ArgparseParam[] = Object.entries(schema.properties).map(([dest, prop]) => {
    const mapped = Object.hasOwn(catalog.flags, dest);
    return {
      dest,
      flags: mapped ? [catalog.flags[dest] as string] : [],
      positional: false,
      type: prop.type === "object" ? "string" : prop.type,
      required: schema.required.includes(dest),
      // Mapped (emitted) fields carry no cookbook default: emission is
      // origin-driven, so an explicit value — even one matching the recipe —
      // is never dropped by default-equality. Unmapped fields show the
      // recipe value as their default and are view-only (no CLI flag).
      default: mapped ? null : (recipeValues[dest] ?? null),
      // F2: enum values from the station schema (catalog-mod used to drop
      // them at about line 104); free fields keep choices null.
      choices: prop.enum !== undefined ? [...prop.enum] : null,
      nargs: null,
      repeatable: false,
      help: prop.description ?? null,
    };
  });
  for (const extra of catalog.extraArgs ?? []) {
    if (!args.some((a) => a.dest === extra.dest)) args.push(extra);
  }
  return args;
}

/** Scenario-rooted case pointer for catalog nodes (no actor context). */
function catalogCaseValue(scenario: Record<string, unknown>, pointer: string): unknown {
  if (pointer.startsWith("$/")) return pointerGet(scenario, pointer.slice(1));
  return pointerGet(scenario, pointer);
}

/**
 * Catalog-backed node (room/equipment): params synthesized from
 * factoryStationSchemas[stationId].jsonSchema.input(), values from the
 * scenario + registry recipe objects. Only dests the step maps to a CLI
 * flag are emitted; the tool re-reads its own recipe for the rest.
 */
/** LAY2: the planned shell inputs a saved case's room_chain node carries. */
export type RoomChainLayoutPlanInput =
  | { refusal: string }
  | { widthM: number; depthM: number; doorHingeX: number; doorWidthM: number };

function buildCatalogNode(
  ctx: Ctx,
  step: RecipeStepDef,
  key: CatalogNodeKey,
  layoutPlan?: RoomChainLayoutPlanInput,
): RecipeNode {
  for (const src of Object.values(step.bind)) {
    if (src.from === "artifact") fail(`step ${step.stepId}: catalog nodes cannot bind upstream artifacts`);
  }
  let recipeValues: Record<string, unknown>;
  let bind = step.bind;
  let nodeId: string;
  let vars: Record<string, string>;
  if (key.kind === "room") {
    const recipe = roomChainRecipeFor(key.environmentId);
    if (recipe === undefined) fail(`unknown room recipe ${JSON.stringify(key.environmentId)}`);
    recipeValues = {
      environmentId: recipe.environmentId,
      infinigenPrompt: recipe.infinigenPrompt,
      seed: recipe.defaultSeed,
      layoutVariant: recipe.layoutVariant,
      footprintMeters: recipe.footprintMeters,
      door: recipe.door,
      lightingMood: recipe.lightingMood,
      finishPreset: recipe.finishPreset,
      ...occlusionExcludesParam(recipe.finish),
    };
    nodeId = `room__${recipe.environmentId}__${step.stepId}`;
    vars = {
      runDir: ctx.runDir,
      scenarioId: ctx.scenarioId,
      repo: REPO,
      environmentId: recipe.environmentId,
      chainGlb: roomChainGlb(recipe.environmentId),
      equipmentGlb: "",
      equipmentFreeze: "",
    };
  } else {
    const entry = findEquipmentSubject(key.subjectId);
    if (entry === undefined) fail(`unknown equipment subject ${JSON.stringify(key.subjectId)}`);
    const payload = equipmentGeneratePayloadFromSpec({
      scenarioId: ctx.scenarioId,
      equipmentId: key.subjectId,
      variantSemanticKey: key.subjectId,
      sourceBlobName: key.subjectId,
    });
    if (payload === null) fail(`no equipment payload for subject ${JSON.stringify(key.subjectId)}`);
    const liveViews = resolveExistingViewPaths(entry);
    recipeValues = { ...payload, viewCount: liveViews.length };
    const planned = planEquipmentGenerate({ ...payload, viewCount: liveViews.length });
    if (planned.issues !== undefined) fail(`equipment plan for ${JSON.stringify(key.subjectId)}: ${planned.issues.map((i) => i.message).join("; ")}`);
    nodeId = `equip__${key.subjectId}__${step.stepId}`;
    vars = {
      runDir: ctx.runDir,
      scenarioId: ctx.scenarioId,
      repo: REPO,
      environmentId: "",
      chainGlb: "",
      equipmentGlb: join(planned.plan.outputDir, planned.plan.glbExportName),
      equipmentFreeze: planned.plan.freezeRecordPath,
    };
    bind = { ...step.bind, subjectId: { from: "case", pointer: `$/equipment/${key.equipmentIndex}` } };
  }

  const outputs: BuiltOutput[] = step.outputs.map((o) => {
    const resolvedPath = substituteVars(o.path, vars);
    return { ...o, resolvedPath, exists: existsSync(resolvedPath) };
  });
  const outByName = new Map(outputs.map((o) => [o.name, o]));

  const toolAbs = resolve(REPO, step.tool);
  const toolSha256 = createHash("sha256").update(readFileSync(toolAbs)).digest("hex");
  const args = catalogArgs(step, recipeValues);
  const desc: ArgparseDescription = {
    schema: "openclinxr.recipe-argparse.v1",
    tool: step.tool,
    toolSha256,
    description: null,
    args,
  };
  assertBindDests({ ...step, bind }, desc);

  const overrideKey = key.kind === "room" ? key.environmentId : key.subjectId;
  const params: RecipeParamView[] = [];
  for (const a of args) {
    if (step.hide?.includes(a.dest)) continue;
    const src = bind[a.dest] ?? { from: "param" as const };
    let value: unknown;
    let origin: RecipeParamView["origin"];
    if (src.from === "case") {
      value = catalogCaseValue(ctx.scenario, src.pointer);
      origin = "case";
    } else if (src.from === "output") {
      const out = outByName.get(src.name);
      if (!out) fail(`step ${step.stepId}: unknown output ${JSON.stringify(src.name)}`);
      value = out.resolvedPath;
      origin = "bind";
    } else if (src.from === "const") {
      value = src.value;
      origin = "bind";
    } else {
      const override = overrideValue(ctx.overrides, [overrideKey], [step.stepId], a.dest);
      if (override !== undefined) {
        value = override;
        origin = "override";
      } else {
        // Shown value is the live recipe value; the arg default stays null
        // on emitted fields so default-equality never drops an explicit value.
        value = recipeValues[a.dest] ?? a.default;
        origin = "default";
      }
    }
    const pickView =
      ctx.savedMode && origin === "override"
        ? findFactoryPick(ctx.picks, [key.kind === "room" ? "room" : key.subjectId], [step.stepId], a.dest)
        : undefined;
    params.push({
      ...a,
      source: src,
      value: value ?? null,
      origin,
      editable: src.from === "case" || src.from === "param",
      // One home (F2-0.3): shown from a pick, never also case-pointed.
      ...(src.from === "case" && pickView === undefined ? { casePointer: src.pointer } : {}),
      ...(pickView !== undefined
        ? { pick: { targetId: pickView.targetId, stepId: pickView.stepId, param: pickView.param, source: pickView.source, kept: pickView.kept } }
        : {}),
    });
  }

  // G2-5d: a saved case's room build writes only under its run folder.
  if (key.kind === "room" && ctx.savedMode) {
    const noPromote = params.find((p) => p.dest === "noPromote");
    if (noPromote !== undefined) {
      noPromote.value = true;
      noPromote.origin = "bind";
    }
    // LAY2: the plan's size + door ride this node verbatim (no arithmetic
    // here — runRoomChain maps and validates). A refused plan carries its
    // own sentence instead, and the build fails with it unbuilt. Only
    // size/door ride: moving a chair changes neither, so this command —
    // and the room stage cache behind it — stays put.
    if (layoutPlan !== undefined) {
      const bindPlanParam = (dest: string, value: unknown): void => {
        const param = params.find((p) => p.dest === dest);
        if (param !== undefined) {
          param.value = value;
          param.origin = "bind";
        }
      };
      if ("refusal" in layoutPlan) {
        bindPlanParam("layoutRefusal", layoutPlan.refusal);
      } else {
        bindPlanParam("widthM", layoutPlan.widthM);
        bindPlanParam("depthM", layoutPlan.depthM);
        bindPlanParam("doorHingeX", layoutPlan.doorHingeX);
        bindPlanParam("doorWidthM", layoutPlan.doorWidthM);
      }
    }
  }
  const command = commandFor(step.runKind, toolAbs, args.filter((a) => !step.hide?.includes(a.dest)), params, {
    savedRoute: ctx.savedMode,
  });
  const node: RecipeNode = {
    nodeId,
    stepId: step.stepId,
    title: step.title,
    family: step.family,
    tool: step.tool,
    toolSha256,
    runKind: step.runKind,
    params,
    outputs,
    command,
    state: { kind: "cached", reason: "compiled", commandHash: "" },
  };
  ctx.nodes.push(node);
  return node;
}

/**
 * LAY1: the room_layout node for a SAVED case — planned before room_chain,
 * recorded beside it. The plan is computed here (the same pure planner the
 * CLI tool runs) from the case contents, measured GLB sizes, any
 * support-suggestion pick and any faculty move picks, and rides the node
 * as the view-only `plan` param so the recipe page draws the floor plan
 * before anything has run. Built-in (shipped) cases never get this node:
 * their graphs, commands, stamps and rooms stay byte-identical.
 */
function buildRoomLayoutNode(ctx: Ctx, environmentId: string): RecipeNode {
  const recipe = roomChainRecipeFor(environmentId);
  if (recipe === undefined) fail(`unknown room recipe ${JSON.stringify(environmentId)}`);
  const desc = describeTool(roomLayoutStep.tool);
  assertBindDests(roomLayoutStep, desc);

  const scenarioActors = ((ctx.scenario["actors"] as unknown[]) ?? []).filter(
    (row): row is Record<string, unknown> => row !== null && typeof row === "object" && !Array.isArray(row),
  );
  const seedOverride = overrideValue(ctx.overrides, [environmentId], ["room_chain"], "seed");
  const seed = typeof seedOverride === "number" && Number.isFinite(seedOverride) ? Math.trunc(seedOverride) : recipe.defaultSeed;

  const suggestionPick = findFactoryPick(ctx.picks, ["room"], ["room_layout"], "supportSuggestion");
  const moves: RoomLayoutCaseInput["moves"] = {};
  for (const pick of ctx.picks) {
    if (pick.targetId !== "room" || pick.stepId !== "room_layout" || !pick.param.startsWith("move_")) continue;
    if (typeof pick.value !== "string") continue;
    const parts = pick.value.split(",").map((part) => Number(part.trim()));
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) continue;
    moves[pick.param.slice("move_".length)] = { x: parts[0] as number, z: parts[1] as number, rotationDeg: parts[2] as number };
  }

  // LAY2: the already-built room is the last build's effective footprint
  // (its ward-chain report), so the plan-vs-built sentence compares this
  // plan against what is actually on disk — empty once built to plan,
  // claimed only when the plan changed size after that build. No report
  // yet: nothing is built, and no sentence is claimed (built: false).
  let builtWidthM = recipe.footprintMeters.width;
  let builtDepthM = recipe.footprintMeters.depth;
  let builtDoorWidthM = recipe.door.widthM;
  let builtDoorHingeX: number | undefined;
  let roomIsBuilt = false;
  const chainReportPath = join(ctx.runDir, "room", environmentId, "ward-chain-report.json");
  if (existsSync(chainReportPath)) {
    try {
      const report = JSON.parse(readFileSync(chainReportPath, "utf8")) as {
        footprintMeters?: { width?: unknown; depth?: unknown };
        door?: { widthM?: unknown; wallOffsetM?: unknown };
      };
      const fw = report.footprintMeters?.width;
      const fd = report.footprintMeters?.depth;
      if (typeof fw === "number" && Number.isFinite(fw) && typeof fd === "number" && Number.isFinite(fd)) {
        builtWidthM = fw;
        builtDepthM = fd;
        roomIsBuilt = true;
        const doorW = report.door?.widthM;
        const doorOffset = report.door?.wallOffsetM;
        if (typeof doorW === "number" && typeof doorOffset === "number") {
          builtDoorWidthM = doorW;
          // Inverse of plannedDoorWallOffsetM: offset is the door centre from the wall's middle.
          builtDoorHingeX = doorOffset + fw / 2 - doorW / 2;
        }
      }
    } catch {
      roomIsBuilt = false;
    }
  }

  const caseInput: RoomLayoutCaseInput = {
    scenarioId: ctx.scenarioId,
    seed,
    environmentId,
    builtRoom: {
      widthM: builtWidthM,
      depthM: builtDepthM,
      ceilingHeightM: recipe.footprintMeters.ceilingHeight,
      doorWidthM: builtDoorWidthM,
      ...(builtDoorHingeX !== undefined ? { doorHingeX: builtDoorHingeX } : {}),
      built: roomIsBuilt,
    },
    actors: scenarioActors.map((actor) => {
      const placement = actor["placement"] as Record<string, unknown> | undefined;
      return {
        actorId: String(actor["actorId"]),
        role: String(actor["role"] ?? ""),
        ...(typeof actor["displayName"] === "string" ? { displayName: actor["displayName"] } : {}),
        ...(placement !== undefined && typeof placement["supportSurface"] === "string"
          ? {
              placement: {
                supportSurface: placement["supportSurface"],
                ...(typeof placement["besideActorId"] === "string" ? { besideActorId: placement["besideActorId"] } : {}),
              },
            }
          : {}),
      };
    }),
    equipment: (((ctx.scenario["equipment"] as unknown[]) ?? []).filter((v): v is string => typeof v === "string")),
    learningObjectives: (((ctx.scenario["clinicalObjectives"] as unknown[]) ?? []).filter((v): v is string => typeof v === "string")),
    sizes: measureRoomLayoutSizes(
      REPO,
      ctx.runDir,
      scenarioActors.map((actor) => ({
        actorId: String(actor["actorId"]),
        stem: suppliedStemFor(ctx.scenarioId, ctx.scenario["version"], String(actor["actorId"])),
      })),
    ),
    ...(typeof suggestionPick?.value === "string"
      ? {
          supportSuggestion: suggestionPick.value,
          supportSuggestionSource: suggestionPick.source === "ai" ? ("ai" as const) : ("person" as const),
        }
      : {}),
    moves,
  };
  const plan = planRoomLayout(caseInput);

  // Not in room/<environmentId>: room_chain replaces that folder when it builds.
  const inputPath = join(ctx.runDir, "room-layout", environmentId, "room-layout-input.json");
  const planPath = join(ctx.runDir, "room-layout", environmentId, "room-layout-plan.json");
  mkdirSync(dirname(inputPath), { recursive: true });
  // The step's input is the case alone. What happens to be built now only words
  // the page's sentence; saved with the plan it would change the plan file, and so
  // the approved build, on the next run with nothing changed in the case.
  const inputText = `${JSON.stringify({
    ...caseInput,
    builtRoom: {
      widthM: recipe.footprintMeters.width,
      depthM: recipe.footprintMeters.depth,
      ceilingHeightM: recipe.footprintMeters.ceilingHeight,
      doorWidthM: recipe.door.widthM,
      built: false,
    },
  }, null, 2)}\n`;
  writeFileSync(inputPath, inputText);
  // On the command, so moving an item marks the saved plan as out of date.
  const inputSha256 = createHash("sha256").update(inputText).digest("hex");
  // The plan the step will write is on the command too: a change to the planner
  // gives a new plan from the same case, and the saved plan must not then read
  // as up to date while the page shows the new one.
  const planSha256 = createHash("sha256").update(JSON.stringify(planRoomLayout(JSON.parse(inputText) as RoomLayoutCaseInput))).digest("hex");

  const nodeId = `room__${environmentId}__room_layout`;
  const toolAbs = resolve(REPO, roomLayoutStep.tool);
  const param = (view: Partial<RecipeParamView> & Pick<RecipeParamView, "dest" | "value" | "origin">): RecipeParamView => ({
    flags: [],
    positional: false,
    type: "string",
    required: false,
    default: null,
    choices: null,
    nargs: null,
    repeatable: false,
    help: null,
    source: { from: "param" },
    editable: false,
    ...view,
  });
  const params: RecipeParamView[] = [
    param({ dest: "input", flags: ["--input"], type: "path", value: inputPath, origin: "bind" }),
    param({ dest: "out", flags: ["--out"], type: "path", value: planPath, origin: "bind", source: { from: "output", name: "plan" } }),
    param({ dest: "seed", flags: ["--seed"], type: "integer", value: seed, origin: "bind" }),
    param({ dest: "inputSha256", flags: ["--input-sha256"], value: inputSha256, origin: "bind", help: "fingerprint of the case input this plan is made from" }),
    param({ dest: "planSha256", flags: ["--plan-sha256"], value: planSha256, origin: "bind", help: "fingerprint of the plan this step writes" }),
    param({ dest: "plan", value: JSON.stringify(plan), origin: "bind", help: "the computed room plan (view only; the CLI writes the same plan to the plan output)" }),
  ];
  const patientMissingSupport = scenarioActors.some(
    (actor) => actor["role"] === "patient" && (actor["placement"] as Record<string, unknown> | undefined)?.["supportSurface"] === undefined,
  );
  if (patientMissingSupport) {
    params.push(
      param({
        dest: "supportSuggestion",
        choices: ["bed", "stretcher", "exam_table", "chair", "none"],
        value: suggestionPick?.value ?? null,
        origin: suggestionPick !== undefined ? "override" : "default",
        editable: true,
        help: "where the patient rests, when the case does not name it (a suggestion for review, never invented by the planner)",
        ...(suggestionPick !== undefined
          ? { pick: { targetId: "room", stepId: "room_layout", param: "supportSuggestion", source: suggestionPick.source, kept: suggestionPick.kept } }
          : {}),
      }),
    );
  }
  for (const item of plan.items) {
    const dest = `move_${item.itemId}`;
    const pick = findFactoryPick(ctx.picks, ["room"], ["room_layout"], dest);
    const auto = `${item.centre.x},${item.centre.z},${item.rotationDeg}`;
    params.push(
      param({
        dest,
        value: pick?.value ?? auto,
        origin: pick !== undefined ? "override" : "bind",
        editable: true,
        help: "faculty move for this item: centre x,z in metres from the north-west corner, rotation degrees",
        ...(pick !== undefined
          ? { pick: { targetId: "room", stepId: "room_layout", param: dest, source: pick.source, kept: pick.kept } }
          : {}),
      }),
    );
  }

  const node: RecipeNode = {
    nodeId,
    stepId: roomLayoutStep.stepId,
    title: roomLayoutStep.title,
    family: "room",
    tool: roomLayoutStep.tool,
    toolSha256: desc.toolSha256,
    runKind: roomLayoutStep.runKind,
    params,
    outputs: roomLayoutStep.outputs.map((o) => ({
      ...o,
      resolvedPath: substituteVars(o.path, { runDir: ctx.runDir, environmentId, scenarioId: ctx.scenarioId, repo: REPO }),
      exists: existsSync(planPath),
    })),
    command: ["pnpm", "exec", "tsx", toolAbs, "--input", inputPath, "--out", planPath, "--seed", String(seed), "--input-sha256", inputSha256, "--plan-sha256", planSha256],
    state: { kind: "cached", reason: "compiled", commandHash: "" },
  };
  ctx.nodes.push(node);
  return node;
}

/**
 * PHY9: the resting_pose nodes for a SAVED case — one per actor the layout
 * puts lying on a support or seated on a chair, after that actor's clothed
 * person (eye_texture GLB) and after room_layout. The wrapper runs settle.py
 * against the support GLB the layout chose (the same shipped GLB the runtime
 * mounts) and writes the pose JSON + a posed preview GLB under the actor's
 * stem; room_chain's folder is untouched. Standing actors and built-in
 * (shipped) cases get no node, so their graphs stay byte-identical.
 */
function buildRestingPoseNodes(ctx: Ctx, layoutNode: RecipeNode, planRaw: string): void {
  let plan: { status?: unknown; items?: Array<Record<string, unknown>> };
  try {
    plan = JSON.parse(planRaw) as typeof plan;
  } catch {
    return;
  }
  if (plan.status !== "planned" || !Array.isArray(plan.items)) return;
  const desc = describeTool(restingPoseStep.tool);
  assertBindDests(restingPoseStep, desc);
  const toolAbs = resolve(REPO, restingPoseStep.tool);
  const param = (view: Partial<RecipeParamView> & Pick<RecipeParamView, "dest" | "value" | "origin">): RecipeParamView => ({
    flags: [],
    positional: false,
    type: "string",
    required: false,
    default: null,
    choices: null,
    nargs: null,
    repeatable: false,
    help: null,
    source: { from: "param" },
    editable: false,
    ...view,
  });
  for (const item of plan.items) {
    const actorId = typeof item["actorId"] === "string" ? item["actorId"] : undefined;
    if (actorId === undefined) continue;
    let supportKind: string | undefined;
    let posture: "supine" | "seated" | undefined;
    if (item["kind"] === "support" && typeof item["supportKind"] === "string") {
      supportKind = item["supportKind"];
      posture = "supine";
    } else if (item["kind"] === "chair") {
      supportKind = "chair";
      posture = "seated";
    }
    if (supportKind === undefined || posture === undefined) continue;
    const supportFile = supportKind === "chair"
      ? roomLayoutCoordinates.CHAIR_GLB_FILE
      : roomLayoutCoordinates.SUPPORT_GLB_FILE[supportKind as keyof typeof roomLayoutCoordinates.SUPPORT_GLB_FILE];
    if (supportFile === undefined) continue;
    const personNode = ctx.nodes.find((n) => n.actorId === actorId && n.stepId === "eye_texture");
    const personGlb = personNode?.outputs.find((o) => o.name === "glb")?.resolvedPath;
    if (personNode === undefined || personGlb === undefined) continue;
    const stem = suppliedStemFor(ctx.scenarioId, ctx.scenario["version"], actorId);
    const actorRecord = ((ctx.scenario["actors"] as Array<Record<string, unknown>> | undefined) ?? [])
      .find((row) => typeof row === "object" && row !== null && String(row["actorId"]) === actorId);
    const supportGlb = resolve(REPO, "apps/ui-xr/public/xr-assets/medical-equipment", supportFile);
    const posePath = join(ctx.runDir, stem, "resting_pose", `${stem}.resting-pose.json`);
    const posedGlbPath = join(ctx.runDir, stem, "resting_pose", `${stem}.resting-pose.glb`);
    const nodeId = `${stem}__resting_pose`;
    const params: RecipeParamView[] = [
      param({ dest: "person", flags: ["--person"], type: "path", value: personGlb, origin: "bind", source: { from: "artifact", ref: "eye_texture.glb" }, help: "the clothed person GLB (eye_texture output)" }),
      param({ dest: "support", flags: ["--support"], type: "path", value: supportGlb, origin: "bind", source: { from: "const", value: supportGlb }, help: "the support GLB the room layout chose" }),
      param({ dest: "support_kind", flags: ["--support-kind"], type: "string", choices: ["bed", "stretcher", "exam_table", "chair"], value: supportKind, origin: "bind", source: { from: "const", value: supportKind }, help: "support kind settle.py settles onto" }),
      param({ dest: "posture", flags: ["--posture"], type: "string", choices: ["supine", "seated"], value: posture, origin: "bind", source: { from: "const", value: posture }, help: "lying or seated, from the layout placement" }),
      param({ dest: "out", flags: ["--out"], type: "path", value: posePath, origin: "bind", source: { from: "output", name: "pose" }, help: "the settled resting pose JSON (with input fingerprints and warnings)" }),
      param({ dest: "posed_out", flags: ["--posed-out"], type: "path", value: posedGlbPath, origin: "bind", source: { from: "output", name: "posedGlb" }, help: "the posed preview GLB shown as this step's picture" }),
    ];
    const node: RecipeNode = {
      nodeId,
      stepId: restingPoseStep.stepId,
      title: restingPoseStep.title,
      family: "actor",
      actorId,
      ...(typeof actorRecord?.["displayName"] === "string" ? { actorName: actorRecord["displayName"] as string } : {}),
      stem,
      tool: restingPoseStep.tool,
      toolSha256: desc.toolSha256,
      runKind: restingPoseStep.runKind,
      params,
      outputs: restingPoseStep.outputs.map((o) => ({
        ...o,
        resolvedPath: o.name === "pose" ? posePath : posedGlbPath,
        exists: existsSync(o.name === "pose" ? posePath : posedGlbPath),
      })),
      command: ["mise", "exec", "--", "python3", toolAbs, "--person", personGlb, "--support", supportGlb, "--support-kind", supportKind, "--posture", posture, "--out", posePath, "--posed-out", posedGlbPath],
      state: { kind: "cached", reason: "compiled", commandHash: "" },
    };
    ctx.nodes.push(node);
    ctx.edges.push({
      edgeId: `${personNode.nodeId}::${nodeId}::person`,
      from: personNode.nodeId,
      fromOutput: "glb",
      to: nodeId,
      toInput: "person",
    });
    ctx.edges.push({
      edgeId: `${layoutNode.nodeId}::${nodeId}::plan`,
      from: layoutNode.nodeId,
      fromOutput: "plan",
      to: nodeId,
      toInput: "plan",
    });
  }
}

/**
 * The scenario-to-equipment link rule: an equipment string attaches an
 * equipment_generate node only on an exact known-subject match — the same
 * rule the factory's own equipmentGeneratePayloadFromSpec applies. Anything
 * else is reported unmatched (no fuzzy mapping invents a bake) and is named
 * in the graph's equipmentBinding by the reviewed phrase table.
 */
export function resolveScenarioEquipment(scenario: Record<string, unknown>): {
  matched: Array<{ index: number; subjectId: string }>;
  unmatched: Array<{ index: number; raw: string }>;
} {
  const list: unknown[] = Array.isArray(scenario["equipment"]) ? scenario["equipment"] : [];
  const matched: Array<{ index: number; subjectId: string }> = [];
  const unmatched: Array<{ index: number; raw: string }> = [];
  list.forEach((raw, index) => {
    if (typeof raw !== "string") return;
    const id = raw.trim();
    if (id !== "" && findEquipmentSubject(id) !== undefined) matched.push({ index, subjectId: id });
    else unmatched.push({ index, raw });
  });
  return { matched, unmatched };
}

export async function compileRecipeGraph(scenarioId: string, opts?: CompileOptions): Promise<RecipeGraph> {
  const runDir = opts?.runDir ?? `/Volumes/files/openclinxr-assets/store/recipe-runs/${scenarioId}`;
  const savedMode = opts?.scenario !== undefined;
  let scenario: Record<string, unknown> | undefined = opts?.scenario;
  if (!savedMode) {
    const { scenarioBank } = (await import("@openclinxr/scenario-fixtures/scenario-bank")) as unknown as {
      scenarioBank: Array<Record<string, unknown>>;
    };
    scenario = scenarioBank.find((s) => s["scenarioId"] === scenarioId) as Record<string, unknown> | undefined;
  }
  if (!scenario) fail(`unknown scenario ${JSON.stringify(scenarioId)}`);
  if (scenario["scenarioId"] !== scenarioId) {
    fail(`saved case object names scenario ${JSON.stringify(scenario["scenarioId"])} (want ${JSON.stringify(scenarioId)})`);
  }
  const { buildActorPhenotypeExport } = (await import(
    "@openclinxr/scenario-fixtures/actor-phenotype-export"
  )) as { buildActorPhenotypeExport: () => { entries: Record<string, Record<string, { phenotype: Record<string, unknown> }>> } };
  const phenoEntries = buildActorPhenotypeExport().entries[scenarioId] ?? {};

  let overrides = opts?.overrides;
  if (!overrides && !savedMode) {
    const recipePath = join(REPO, "packages/openclinxr/scenario-fixtures/src/recipes", `${scenarioId}.recipe.json`);
    if (existsSync(recipePath)) {
      const raw = JSON.parse(readFileSync(recipePath, "utf8")) as RecipeOverrides;
      if (raw.schema !== "openclinxr.recipe-overrides.v1") fail(`recipe overrides ${recipePath} has schema ${JSON.stringify(raw.schema)}`);
      overrides = raw;
    }
  }
  // F1: one resolution for both sources — a saved case's picks map into
  // the same override shape the built-in recipe file provides.
  const resolvedOverrides = resolveRecipeOverrides(scenario, overrides?.actors);

  const castRaw = JSON.parse(
    readFileSync(join(REPO, "tools/openclinxr/asset-pipeline/skin/case-skin/cast.json"), "utf8"),
  ) as { actorByGlb: Record<string, { actorId: string; caseId: string }> };
  const stemByActor = new Map<string, string>();
  for (const [stem, row] of Object.entries(castRaw.actorByGlb)) {
    if (row.caseId === scenarioId && !stem.endsWith(".motion-bind")) stemByActor.set(row.actorId, stem);
  }

  // G2: the published runtime artifact per stem, used as the input fallback
  // when an upstream output does not exist on disk yet.
  const shippedByStem = new Map<string, string>();
  for (const stem of new Set(stemByActor.values())) {
    const shipped = join(REPO, "apps/ui-xr/public/generated-humanoids", `${stem}.glb`);
    if (existsSync(shipped)) shippedByStem.set(stem, shipped);
  }

  const ctx: Ctx = {
    scenario: scenario as Record<string, unknown>,
    scenarioId,
    runDir,
    overrides: resolvedOverrides,
    nodes: [],
    edges: [],
    byStep: new Map(),
    lastGlb: null,
    shippedByStem,
    savedMode,
    picks: savedMode ? picksOf(scenario) : [],
    currentSupplied: null,
  };

  const actors = ((scenario as Record<string, unknown>)["actors"] ?? []) as ActorRecord[];
  for (const actor of actors) {
    ctx.byStep = new Map();
    ctx.lastGlb = null;
    const stem = stemByActor.get(actor.actorId) ?? null;
    // A saved case carries its phenotypes on its actors; the built-in path
    // keeps reading the generated phenotype export, as today.
    const casePhenotype = savedMode
      ? ((actor["phenotype"] as Record<string, unknown> | undefined) ?? phenoEntries[actor.actorId]?.phenotype ?? {})
      : (phenoEntries[actor.actorId]?.phenotype ?? {});
    // F2b: skin tone and build live in the case phenotype, but the draft
    // writes them as picks. Merge those picks into the phenotype copy the
    // stations read (anny params, case pointers) so a pick resolves to the
    // same value a case field would carry — without mutating the case.
    const phenotype: Record<string, unknown> = savedMode ? { ...casePhenotype } : casePhenotype;
    if (savedMode) {
      for (const pick of ctx.picks) {
        if (pick.targetId !== actor.actorId || pick.stepId !== "mpfb_bake") continue;
        if (pick.param === "skin_tone" || pick.param === "build") phenotype[pick.param] = pick.value;
        if (pick.param === "eyebrow_style" || pick.param === "lash_style") phenotype[pick.param] = pick.value;
      }
    }
    if (savedMode) {
      // G1: a saved actor is its own supplied person — own stem from case
      // id, version and actor id; no cast table, no shipped id on this
      // path. The phenotype file compile writes under the run dir carries
      // the resolved case phenotype plus picks (skin/build/brow/lash from
      // mpfb_bake picks above; eye/hair colour from their station picks
      // when the case does not hold them). A field nobody supplied stays
      // absent: the bake refuses it plainly and the page/draft show it
      // still to fill — never a stand-in.
      const suppliedStem = suppliedStemFor(scenarioId, scenario["version"], String(actor.actorId));
      const filePhenotype: Record<string, unknown> = { ...phenotype };
      const eyePick = findFactoryPick(ctx.picks, [actor.actorId], ["eye_texture"], "colour");
      if (!nonEmptyValue(filePhenotype["eye_color"]) && eyePick !== undefined) {
        filePhenotype["eye_color"] = eyePick.value;
      }
      // G1: hair colour/style are the strand station's inputs, never the
      // body's: keeping them out of this file means a hair change cannot
      // rebake the body (the bake runs --hair-style none and does not
      // require hair_color on that route). A case-held old hair value is
      // shown Choose again on the page and edited there, not here.
      delete filePhenotype["hair_color"];
      delete filePhenotype["hair_style"];
      const phenotypeFile = join(runDir, suppliedStem, "phenotype.json");
      mkdirSync(dirname(phenotypeFile), { recursive: true });
      writeFileSync(
        phenotypeFile,
        `${JSON.stringify(
          { caseId: scenarioId, actorId: actor.actorId, id: suppliedStem, phenotype: filePhenotype },
          null,
          1,
        )}\n`,
      );
      ctx.currentSupplied = { phenotypeFile, age: phenotype["age"] };
      // CH3: a child actor's case_skin step runs the computed child route
      // (child_skin.py) only when the one age decision says child (6 to
      // under 18) AND childSafetyProblems allows the case; otherwise the
      // node stays unavailable in plain words (childSkinUnavailableReason)
      // and garment_refit reads the bake, so body and clothes still build.
      // A child under 6 — or an age that is not a usable number (NaN, null,
      // text) — gets no body at all, per the one age decision, and no
      // playable bundle is written for an actor with an unavailable step.
      // A child gown ask (stored pick or garmentLayers) never reaches
      // stepsForActor: applyGarmentChoiceRules refuses it in compile when
      // the bake node is built. Adults keep the adult case_skin step.
      const actorIsChild = isChildActor(actor);
      const ageClass = caseAgeClassification(phenotype["age"]);
      const under6 = ageClass === "under_6";
      const ageInvalid = ageClass === "invalid" || ageClass === "missing";
      const skinRefusal = actorIsChild
        ? childSkinUnavailableReason(scenario as Record<string, unknown>, phenotype)
        : undefined;
      const hairRefusal = actorIsChild
        ? childHairUnavailableReason(scenario as Record<string, unknown>, phenotype)
        : undefined;
      try {
        for (const step of stepsForActor(
          SUPPLIED_ACTOR_STEPS,
          !actorIsChild && actorAsksHospitalGown(ctx.overrides, String(actor.actorId), phenotype),
          skinRefusal !== undefined,
        )) {
          if (actorIsChild && step.stepId === skinHighStep.stepId) continue;
          const useStep = actorIsChild && skinRefusal === undefined && step.stepId === "case_skin"
            ? childCaseSkinStep
            : step;
          const node = buildRegistryNode(ctx, useStep, actor, phenotype, suppliedStem);
          if (skinRefusal !== undefined && step.stepId === "case_skin") node.unavailable = skinRefusal;
          if (hairRefusal !== undefined && step.stepId === "strand_hair") node.unavailable = hairRefusal;
          if (under6 && step.stepId === "mpfb_bake") node.unavailable = CHILD_UNDER_6_UNAVAILABLE;
          if (ageInvalid && step.stepId === "mpfb_bake") node.unavailable = CHILD_AGE_INVALID_UNAVAILABLE;
        }
      } finally {
        ctx.currentSupplied = null;
      }
      continue;
    }
    if (!stem) {
      // No stem wired for this actor: one `uncast` node carrying the
      // would-be anny params, so the OB partner and nurse stay visible.
      const step: RecipeStepDef = {
        stepId: "uncast",
        title: `Uncast (no stem for ${actor.actorId})`,
        family: "actor",
        tool: annyGuideStep.tool,
        runKind: "python",
        bind: { params: { from: "case", pointer: "/phenotype" } },
        outputs: [
          { name: "obj", kind: "obj", path: `{runDir}/${actor.actorId}/uncast/${actor.actorId}.anny_base.obj` },
          { name: "manifest", kind: "json", path: `{runDir}/${actor.actorId}/uncast/${actor.actorId}.anny_manifest.json` },
        ],
        hide: ["gltf"],
      };
      buildRegistryNode(ctx, step, actor, phenotype, null);
      continue;
    }
    // CH2c (reviews/CH2b FIX 4): the non-supplied (stem) loop carries the
    // same age stamps as the supplied loop. A child at age 5, or an age
    // that is text/NaN, previously still produced a runnable bake and
    // skin here; now the one age decision stamps the bake unavailable
    // (under-6, or present-but-unusable age) exactly as supplied actors.
    // A MISSING age keeps the legacy stem behaviour (shipped cast actors
    // may state no age). CH3: a stem child whose case passes
    // childSafetyProblems runs the computed child skin route; its case
    // phenotype is written under the stem (the same file the still guard
    // reads) and handed to that one node as its phenotypeFile. Every
    // other child gets the plain refused skin node, exactly as supplied.
    const stemAgeClass = caseAgeClassification(phenotype["age"]);
    const stemActorIsChild = isChildActor(actor) || stemAgeClass === "child" || stemAgeClass === "under_6";
    const stemChildForGown = stemActorIsChild || stemAgeClass === "invalid";
    const stemSkinRefusal = stemActorIsChild
      ? childSkinUnavailableReason(scenario as Record<string, unknown>, phenotype)
      : undefined;
    const stemHairRefusal = stemActorIsChild
      ? childHairUnavailableReason(scenario as Record<string, unknown>, phenotype)
      : undefined;
    const stemChildSkin = stemActorIsChild && stemSkinRefusal === undefined;
    let stemPhenotypeFile: string | undefined;
    if (stemChildSkin) {
      stemPhenotypeFile = join(runDir, stem, "phenotype.json");
      mkdirSync(dirname(stemPhenotypeFile), { recursive: true });
      writeFileSync(
        stemPhenotypeFile,
        `${JSON.stringify(
          { caseId: scenarioId, actorId: actor.actorId, phenotype },
          null,
          1,
        )}\n`,
      );
    }
    for (const step of stepsForActor(
      ACTOR_STEPS,
      !stemChildForGown && actorAsksHospitalGown(ctx.overrides, String(actor.actorId), phenotype),
      stemSkinRefusal !== undefined,
    )) {
      const useStep = stemChildSkin && step.stepId === "case_skin" ? childCaseSkinStep : step;
      let node;
      if (stemChildSkin && step.stepId === "case_skin" && stemPhenotypeFile !== undefined) {
        ctx.currentSupplied = { phenotypeFile: stemPhenotypeFile, age: phenotype["age"] };
        try {
          node = buildRegistryNode(ctx, useStep, actor, phenotype, stem);
        } finally {
          ctx.currentSupplied = null;
        }
      } else {
        node = buildRegistryNode(ctx, useStep, actor, phenotype, stem);
      }
      if (stemSkinRefusal !== undefined && step.stepId === "case_skin") node.unavailable = stemSkinRefusal;
      if (stemHairRefusal !== undefined && step.stepId === "strand_hair") node.unavailable = stemHairRefusal;
      if (stemAgeClass === "under_6" && step.stepId === "mpfb_bake") node.unavailable = CHILD_UNDER_6_UNAVAILABLE;
      if (stemAgeClass === "invalid" && step.stepId === "mpfb_bake") node.unavailable = CHILD_AGE_INVALID_UNAVAILABLE;
    }
    const manifestPath = join(HERE, "..", "asset-pipeline", "humanoid-chain", "manifests", `${stem}.post-export.json`);
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { actorId: string; stages: ManifestStage[] };
      if (manifest.actorId !== stem) fail(`post-export manifest ${manifestPath} names actor ${JSON.stringify(manifest.actorId)} (want stem ${stem})`);
      for (const stage of manifest.stages ?? []) {
        buildPostExportNode(ctx, actor, stem, stage);
      }
    }
    // One shared published-artifact reference per stem, attached to the last
    // node only, so no two nodes share an output resolvedPath.
    const shipped = join(REPO, "apps/ui-xr/public/generated-humanoids", `${stem}.glb`);
    if (existsSync(shipped)) {
      const last = [...ctx.nodes].reverse().find((n) => n.stem === stem);
      last?.outputs.push({ name: "shipped", kind: "glb", path: `apps/ui-xr/public/generated-humanoids/${stem}.glb`, resolvedPath: shipped, exists: true });
    }
  }

  // T5: room + equipment rows. The scenario picks its room by
  // environment.environmentId; the room attaches only when the id names a
  // registered room-chain recipe. Equipment attaches only on the factory's
  // own exact-subject rule (see resolveScenarioEquipment).
  const environmentId = (scenario as Record<string, unknown>)["environment"] as { environmentId?: unknown } | undefined;
  if (typeof environmentId?.environmentId === "string" && roomChainRecipeFor(environmentId.environmentId) !== undefined) {
    // LAY1/LAY2: a saved case plans its room first (room_layout), then
    // room_chain builds THAT room (plan size + door). Built-in cases get no
    // layout node and their room_chain command is unchanged.
    const layoutNode = savedMode ? buildRoomLayoutNode(ctx, environmentId.environmentId) : undefined;
    let layoutPlanInput: RoomChainLayoutPlanInput | undefined;
    if (layoutNode !== undefined) {
      const planRaw = layoutNode.params.find((p) => p.dest === "plan")?.value;
      if (typeof planRaw === "string" && planRaw.length > 0) {
        try {
          const parsed = JSON.parse(planRaw) as {
            status?: unknown;
            refusal?: unknown;
            room?: { widthM?: unknown; depthM?: unknown; door?: { hingeX?: unknown; widthM?: unknown } };
          };
          if (parsed.status === "refused" && typeof parsed.refusal === "string") {
            layoutPlanInput = { refusal: parsed.refusal };
          } else if (
            typeof parsed.room?.widthM === "number" && typeof parsed.room?.depthM === "number"
            && typeof parsed.room?.door?.hingeX === "number" && typeof parsed.room?.door?.widthM === "number"
          ) {
            layoutPlanInput = {
              widthM: parsed.room.widthM,
              depthM: parsed.room.depthM,
              doorHingeX: parsed.room.door.hingeX,
              doorWidthM: parsed.room.door.widthM,
            };
          }
        } catch {
          layoutPlanInput = undefined;
        }
      }
    }
    const chainNode = buildCatalogNode(ctx, roomChainStep, { kind: "room", environmentId: environmentId.environmentId }, layoutPlanInput);
    if (layoutNode !== undefined) {
      ctx.edges.push({
        edgeId: `${layoutNode.nodeId}::${chainNode.nodeId}::plan`,
        from: layoutNode.nodeId,
        fromOutput: "plan",
        to: chainNode.nodeId,
        toInput: "plan",
      });
      // PHY9: lying/seated actors settle onto their planned support, after
      // the clothed person and the layout, before play (the bundle).
      const planRawForPose = layoutNode.params.find((p) => p.dest === "plan")?.value;
      if (typeof planRawForPose === "string") buildRestingPoseNodes(ctx, layoutNode, planRawForPose);
    }
  }
  for (const m of resolveScenarioEquipment(scenario as Record<string, unknown>).matched) {
    buildCatalogNode(ctx, equipmentGenerateStep, { kind: "equipment", subjectId: m.subjectId, equipmentIndex: m.index });
  }

  // The reviewed phrase binding, printed with the graph so an equipment
  // line with no item (or more than one possible item) is named in the
  // build output instead of vanishing. Node attachment above keeps the
  // factory's exact-subject rule unchanged.
  const equipmentBinding = bindScenarioEquipment({
    scenarioId,
    equipment: Array.isArray(scenario["equipment"])
      ? (scenario["equipment"] as string[])
      : undefined,
    assetNeeds: Array.isArray(scenario["assetNeeds"])
      ? (scenario["assetNeeds"] as Array<{ assetId: string }>)
      : undefined,
    equipmentDecisions: scenario["equipmentDecisions"] as
      | { intentionallyAbsentEquipmentIds?: readonly string[] | undefined }
      | undefined,
  });

  const graph: RecipeGraph = {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId,
    runDir,
    nodes: ctx.nodes,
    edges: ctx.edges,
    equipmentBinding,
    ...(savedMode
      ? {
          savedCase: true,
          scenarioVersion: scenario["version"] as number,
          scenarioIdentity: scenarioIdentityOf(scenario),
        }
      : {}),
  };
  return annotateNodeStates(graph, (nodeId): Stamp | undefined => {
    try {
      const stamp = JSON.parse(readFileSync(join(runDir, "stamps", `${nodeId}.json`), "utf8")) as Partial<Stamp>;
      if (stamp.nodeId !== nodeId || typeof stamp.runId !== "string" || (stamp.status !== "ok" && stamp.status !== "failed")
        || typeof stamp.endedAt !== "string" || typeof stamp.commandHash !== "string" || (stamp.logTail !== undefined && typeof stamp.logTail !== "string")) return undefined;
      return stamp as Stamp;
    } catch {
      return undefined;
    }
  });
}
