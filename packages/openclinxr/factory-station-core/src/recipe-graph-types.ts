/**
 * Recipe graph contract. A blueprint (scenario case) compiles to a graph whose nodes are
 * station steps and whose edges are artifact flow. Parameter schemas are never declared
 * here: they are read from each station tool's own argparse parser (describe_argparse.py)
 * or from the factory station catalog. A step definition only adds the wiring a parser
 * cannot know: which flags take case fields, which take upstream artifacts, and where
 * outputs land.
 *
 * Browser-safe, types only: no runtime exports, no imports. UI packages
 * (@openclinxr/ui-route-admin/recipe-graph) and tools
 * (tools/openclinxr/recipe-graph/types.ts, a keep-only re-export) share this one
 * declaration.
 */

/** One command-line parameter as the tool's own parser declares it (describe_argparse.py). */
export type ArgparseParam = {
  dest: string;
  flags: string[];
  positional: boolean;
  /** "boolean" | "integer" | "number" | "path" | "enum" | "string" or a converter name. */
  type: string;
  required: boolean;
  default: unknown;
  choices: unknown[] | null;
  nargs: unknown;
  repeatable: boolean;
  help: string | null;
};

export type ArgparseDescription = {
  schema: "openclinxr.recipe-argparse.v1";
  tool: string;
  toolSha256: string;
  description: string | null;
  args: ArgparseParam[];
  /** Module-level `*_BY_REFERENCE` dict tables the tool resolves defaults from. */
  tables?: Record<string, Record<string, unknown>>;
};

/**
 * Where a flag's value comes from.
 * - case: a JSON pointer into the actor (e.g. "/phenotype/gestational_weeks") or scenario ("$/scenarioId").
 * - artifact: an upstream step's named output ("<stepId>.<output>"); this is an edge.
 * - output: this step's own named output path.
 * - const: fixed by the step (paths to repo data, mode switches).
 * - param: user-configurable; value lives in the case recipe overrides, default from the parser.
 */
export type ParamSource =
  | { from: "case"; pointer: string }
  | { from: "artifact"; ref: string }
  | { from: "output"; name: string }
  | { from: "const"; value: unknown }
  | { from: "param" };

export type RecipeOutputKind = "glb" | "obj" | "image" | "json" | "dir" | "other";

export type RecipeOutputDef = {
  name: string;
  kind: RecipeOutputKind;
  /** Placeholders: {runDir} {stem} {actorId} {scenarioId} {repo}. */
  path: string;
  /** A preview still for this output, if the output itself is not an image. */
  preview?: string;
};

export type RecipeStepDef = {
  stepId: string;
  title: string;
  family: "actor" | "room" | "equipment";
  tool: string;
  runKind: "python" | "blender" | "node";
  /** argparse dest -> source. Dests not named here are shown as params with the parser default. */
  bind: Record<string, ParamSource>;
  outputs: RecipeOutputDef[];
  /**
   * Seeded random picks recorded per D13: the case field holding the pick, the seed and
   * the candidate list. Read from the case, never invented here.
   */
  seededPicks?: Array<{ pointer: string; seedPointer: string; note: string }>;
  /** Parser dests the UI must not offer (debug/probe-only switches). */
  hide?: string[];
  /**
   * Parser dest -> ordered default-table lookups for `param`-sourced dests with no
   * override. Each entry names a table from describe output `tables` (read from the
   * tool's own module globals) and which runtime key feeds it: the node's resolved
   * `--reference`-family value, or the stem of the node's own primary output file.
   * First hit wins; a miss everywhere falls back to the parser default. This only
   * names tables/keys — values always come from the tool, never re-declared here.
   */
  tableDefaults?: Record<string, Array<{ table: string; key: "reference" | "outputStem" }>>;
};

/** A param as the UI sees it: the parser's declaration plus its binding and current value. */
export type RecipeParamView = ArgparseParam & {
  source: ParamSource;
  /** Resolved value for this node (case value, override, or default). */
  value: unknown;
  /** True when a user edit is written back (case field or recipe override). */
  editable: boolean;
};

export type RecipeNode = {
  nodeId: string;
  stepId: string;
  title: string;
  family: RecipeStepDef["family"];
  actorId?: string;
  stem?: string;
  tool: string;
  toolSha256: string;
  runKind: RecipeStepDef["runKind"];
  params: RecipeParamView[];
  outputs: Array<RecipeOutputDef & { resolvedPath: string; exists: boolean }>;
  /** The argv the run endpoint spawns for this node, resolved. */
  command: string[];
  seededPicks?: Array<{ pointer: string; value: unknown; seed: unknown; note: string }>;
};

export type RecipeEdge = {
  edgeId: string;
  from: string;
  fromOutput: string;
  to: string;
  toInput: string;
};

export type RecipeGraph = {
  schema: "openclinxr.recipe-graph.v1";
  scenarioId: string;
  runDir: string;
  nodes: RecipeNode[];
  edges: RecipeEdge[];
};

export type RecipeScenarioSummary = {
  scenarioId: string;
  title: string;
};

export type RecipeParamWriteResponse = {
  wrote: { file: string; kind: string; pointer: string };
  graph: RecipeGraph;
};

export type RecipeRunStartResponse = {
  runId: string;
  order: string[];
};

export type RecipeRunNodeStatus = {
  nodeId: string;
  status: string;
  exitCode?: number;
  logTail?: string;
};

export type RecipeRunStatusResponse = {
  runId: string;
  status: string;
  nodes: RecipeRunNodeStatus[];
};
