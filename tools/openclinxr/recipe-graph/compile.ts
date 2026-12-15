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

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describeTool, REPO } from "./describe.js";
import { annyGuideStep } from "./steps/anny-guide.js";
import { castBindCheckStep } from "./steps/cast-bind-check.js";
import { eyeTextureStep } from "./steps/eye-texture.js";
import { garmentRefitStep } from "./steps/garment-refit.js";
import { humanoidLodStep } from "./steps/humanoid-lod.js";
import { mpfbBakeStep } from "./steps/mpfb-bake.js";
import { strandHairStep } from "./steps/strand-hair.js";
import { teethSwapStep } from "./steps/teeth-swap.js";
import { caseSkinStep } from "./steps/case-skin.js";
import type {
  ArgparseDescription,
  ArgparseParam,
  RecipeEdge,
  RecipeGraph,
  RecipeNode,
  RecipeOutputDef,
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
};

function substituteVars(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(v);
  return out;
}

function commandFor(runKind: RecipeStepDef["runKind"], toolAbs: string, args: ArgparseParam[], views: RecipeParamView[]): string[] {
  const head =
    runKind === "python"
      ? ["mise", "exec", "--", "python3", toolAbs]
      : runKind === "blender"
        ? ["blender", "--background", "--python", toolAbs, "--"]
        : extname(toolAbs) === ".mjs" || extname(toolAbs) === ".js" || extname(toolAbs) === ".cjs"
          ? ["node", toolAbs]
          : ["pnpm", "exec", "tsx", toolAbs];
  const byDest = new Map(views.map((v) => [v.dest, v]));
  const cmd = [...head];
  for (const a of args) {
    const v = byDest.get(a.dest)?.value;
    if (v === undefined || v === null) continue;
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
    const flag = a.flags[0] as string;
    if (a.repeatable && Array.isArray(v)) {
      for (const item of v) cmd.push(flag, render(item));
      continue;
    }
    cmd.push(flag, render(v));
  }
  return cmd;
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
  // Resolve the reference-family value first: table defaults key off it.
  const refOverride = ctx.overrides[actor.actorId]?.[step.stepId]?.["reference"];
  const refDesc = desc.args.find((a) => a.dest === "reference");
  const reference = refOverride ?? refDesc?.default ?? null;

  // First pass: outputs that need no artifact input ({in}-free templates).
  const firstArtifact = Object.values(step.bind).find((s) => s.from === "artifact");
  const inPath = firstArtifact && firstArtifact.from === "artifact"
    ? (() => {
        const refOut = firstArtifact.ref.split(".")[1];
        const src = ctx.byStep.get(firstArtifact.ref.split(".")[0] as string);
        const out = src?.outputs.find((o) => o.name === refOut);
        if (!src || !out) fail(`step ${step.stepId}: unknown artifact ref ${JSON.stringify(firstArtifact.ref)}`);
        return out.resolvedPath;
      })()
    : null;
  const inVars: Record<string, string> = inPath
    ? { in: inPath, inDir: dirname(inPath), inStem: basename(inPath).replace(/\.[^.]+$/, "") }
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
    if (src.from === "case") {
      value = src.pointer === "/phenotype" ? annyParamsFor(actor, phenotype) : resolveCasePointer(actor, ctx.scenario, phenotype, src.pointer);
    } else if (src.from === "artifact") {
      const [refStep, refOut] = src.ref.split(".");
      const node = ctx.byStep.get(refStep as string);
      const out = node?.outputs.find((o) => o.name === refOut);
      if (!node || !out) fail(`step ${step.stepId}: unknown artifact ref ${JSON.stringify(src.ref)}`);
      value = out.resolvedPath;
    } else if (src.from === "output") {
      const out = outByName.get(src.name);
      if (!out) fail(`step ${step.stepId}: unknown output ${JSON.stringify(src.name)}`);
      value = out.resolvedPath;
    } else if (src.from === "const") {
      value = src.value;
    } else {
      value =
        ctx.overrides[actor.actorId]?.[step.stepId]?.[a.dest] ??
        tableDefault(step, a.dest, desc, reference, primaryStem) ??
        a.default;
    }
    params.push({ ...a, source: src, value: value ?? null, editable: src.from === "case" || src.from === "param" });
  }

  const toolAbs = resolve(REPO, step.tool);
  const command = commandFor(step.runKind, toolAbs, desc.args.filter((a) => !step.hide?.includes(a.dest)), params);

  const node: RecipeNode = {
    nodeId,
    stepId: step.stepId,
    title: step.title,
    family: step.family,
    actorId: String(actor.actorId),
    ...(stem ? { stem } : {}),
    tool: step.tool,
    toolSha256: desc.toolSha256,
    runKind: step.runKind,
    params,
    outputs,
    command,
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

  if (stem) {
    const shipped = join(REPO, "apps/ui-xr/public/generated-humanoids", `${stem}.glb`);
    if (existsSync(shipped)) {
      node.outputs.push({ name: "shipped", kind: "glb", path: `apps/ui-xr/public/generated-humanoids/${stem}.glb`, resolvedPath: shipped, exists: true });
    }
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
    ctx.edges.push({ edgeId: `${from.nodeId}::${nodeId}::${dest}`, from: from.nodeId, fromOutput: fromOut as string, to: nodeId, toInput: dest });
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
  if (hasIn) {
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
        : ["blender", "--background", "--python", resolve(REPO, stage.tool.split("#")[0] as string), "--", ...stage.argv.map((a) => stagePlaceholders(a, vars))];

  // Params from the tool's own parser where it has one; tools that hand-roll
  // argv parsing (no parseArgs call) get no params — the stage argv above is
  // already the recipe.
  let params: RecipeParamView[] = [];
  let toolSha256 = "";
  try {
    const desc = describeTool(stage.tool.split("#")[0] as string);
    toolSha256 = desc.toolSha256;
    const stepOverride: Record<string, unknown> = ctx.overrides[actor.actorId]?.[stage.id] ?? ctx.overrides[actor.actorId]?.[stage.name] ?? {};
    params = desc.args.map((a) => ({
      ...a,
      source: { from: "param" as const },
      value: stepOverride[a.dest] ?? a.default,
      editable: true,
    }));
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
    command,
  };
  ctx.nodes.push(node);
  ctx.byStep.set(node.stepId, node);
  if (fromNode) {
    ctx.edges.push({
      edgeId: `${fromNode.nodeId}::${nodeId}::{in}`,
      from: fromNode.nodeId,
      fromOutput: hasIn ? (ctx.lastGlb?.output ?? fromNode.outputs[0]?.name ?? "") : (fromNode.outputs[0]?.name ?? ""),
      to: nodeId,
      toInput: "{in}",
    });
  }
  for (const o of outputs) {
    if (o.resolvedPath.endsWith(".glb")) ctx.lastGlb = { nodeId, output: o.name, path: o.resolvedPath };
  }
  return node;
}

export async function compileRecipeGraph(scenarioId: string, opts?: CompileOptions): Promise<RecipeGraph> {
  const runDir = opts?.runDir ?? `/Volumes/files/openclinxr-assets/store/recipe-runs/${scenarioId}`;
  const { scenarioBank } = (await import("../../../packages/openclinxr/scenario-fixtures/src/scenario-bank.js")) as unknown as {
    scenarioBank: Array<Record<string, unknown>>;
  };
  const scenario = scenarioBank.find((s) => s["scenarioId"] === scenarioId) as Record<string, unknown> | undefined;
  if (!scenario) fail(`unknown scenario ${JSON.stringify(scenarioId)}`);
  const { buildActorPhenotypeExport } = (await import(
    "../../../packages/openclinxr/scenario-fixtures/src/actor-phenotype-export.js"
  )) as { buildActorPhenotypeExport: () => { entries: Record<string, Record<string, { phenotype: Record<string, unknown> }>> } };
  const phenoEntries = buildActorPhenotypeExport().entries[scenarioId] ?? {};

  let overrides = opts?.overrides;
  if (!overrides) {
    const recipePath = join(REPO, "packages/openclinxr/scenario-fixtures/src/recipes", `${scenarioId}.recipe.json`);
    if (existsSync(recipePath)) {
      const raw = JSON.parse(readFileSync(recipePath, "utf8")) as RecipeOverrides;
      if (raw.schema !== "openclinxr.recipe-overrides.v1") fail(`recipe overrides ${recipePath} has schema ${JSON.stringify(raw.schema)}`);
      overrides = raw;
    }
  }

  const castRaw = JSON.parse(
    readFileSync(join(REPO, "tools/openclinxr/asset-pipeline/skin/case-skin/cast.json"), "utf8"),
  ) as { actorByGlb: Record<string, { actorId: string; caseId: string }> };
  const stemByActor = new Map<string, string>();
  for (const [stem, row] of Object.entries(castRaw.actorByGlb)) {
    if (row.caseId === scenarioId && !stem.endsWith(".motion-bind")) stemByActor.set(row.actorId, stem);
  }

  const ctx: Ctx = {
    scenario: scenario as Record<string, unknown>,
    scenarioId,
    runDir,
    overrides: overrides?.actors ?? {},
    nodes: [],
    edges: [],
    byStep: new Map(),
    lastGlb: null,
  };

  const actors = ((scenario as Record<string, unknown>)["actors"] ?? []) as ActorRecord[];
  for (const actor of actors) {
    ctx.byStep = new Map();
    ctx.lastGlb = null;
    const stem = stemByActor.get(actor.actorId) ?? null;
    const phenotype = phenoEntries[actor.actorId]?.phenotype ?? {};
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
    for (const step of ACTOR_STEPS) {
      buildRegistryNode(ctx, step, actor, phenotype, stem);
    }
    const manifestPath = join(HERE, "..", "asset-pipeline", "humanoid-chain", "manifests", `${stem}.post-export.json`);
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { actorId: string; stages: ManifestStage[] };
      if (manifest.actorId !== stem) fail(`post-export manifest ${manifestPath} names actor ${JSON.stringify(manifest.actorId)} (want stem ${stem})`);
      for (const stage of manifest.stages ?? []) {
        buildPostExportNode(ctx, actor, stem, stage);
      }
    }
  }

  return { schema: "openclinxr.recipe-graph.v1", scenarioId, runDir, nodes: ctx.nodes, edges: ctx.edges };
}
