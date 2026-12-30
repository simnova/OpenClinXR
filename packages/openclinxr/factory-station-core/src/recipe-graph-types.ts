/**
 * Recipe graph contract. A blueprint (scenario case) compiles to a graph whose nodes are
 * station steps and whose edges are artifact flow. Parameter schemas are never declared
 * here: they are read from each station tool's own argparse parser (describe_argparse.py)
 * or from the factory station catalog. A step definition only adds the wiring a parser
 * cannot know: which flags take case fields, which take upstream artifacts, and where
 * outputs land.
 *
 * Browser-safe, types only: no runtime exports, no imports. UI packages
 * (@openclinxr/ui-recipe-view) and tools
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
  | { from: "case"; pointer: string; fallback?: unknown }
  | { from: "artifact"; ref: string }
  | { from: "output"; name: string }
  | { from: "const"; value: unknown }
  | { from: "param" }
  /**
   * G1: the supplied-person phenotype file compile writes for a saved
   * case's own actor (null on the cast/built-in route, so the flag is
   * omitted there).
   */
  | { from: "phenotypeFile" }
  /** G1: the actor's own output stem (null unless supplied route). */
  | { from: "stem" }
  /**
   * G1: a fixed value emitted only on the supplied-person route (null on
   * the cast route). `adultOnly` drops it for a child phenotype, whose
   * missing value then stays missing rather than taking an adult stand-in.
   */
  | { from: "suppliedConst"; value: unknown; adultOnly?: boolean };

export type RecipeOutputKind = "glb" | "obj" | "image" | "json" | "dir" | "other";

export type RecipeOutputDef = {
  name: string;
  kind: RecipeOutputKind;
  /** Placeholders: {runDir} {stem} {actorId} {scenarioId} {repo}. */
  path: string;
  /** A preview still for this output, if the output itself is not an image. */
  preview?: string;
  /** The tool may legitimately not write it (scratch); a missing optional output never fails the node. */
  optional?: boolean;
};

export type RecipeStepDef = {
  stepId: string;
  title: string;
  family: "actor" | "room" | "equipment";
  tool: string;
  /** Repo paths of the other files that decide this step's output: when one changes, the saved output is out of date. */
  helperFiles?: readonly string[];
  runKind: "python" | "blender" | "node";
  /** argparse dest -> source. Dests not named here are shown as params with the parser default. */
  bind: Record<string, ParamSource>;
  outputs: RecipeOutputDef[];
  /**
   * In-place tool marker: the named dest's flag names a file the tool edits in
   * place. The node gets its own output path plus copyBefore {from: upstream,
   * to: own}, and the flag points at the copy. Tools that derive outputs beside
   * their input use the same mechanism so their outputs land in their own dir.
   */
  inPlace?: { dest: string };
  /**
   * Factory-catalog-backed step (room/equipment): params are read from
   * factoryStationSchemas[stationId].jsonSchema.input(). Only catalog fields
   * mapped to a CLI flag here are emitted; the rest are shown read-only.
   */
  catalog?: {
    stationId: string;
    /** catalog field dest -> CLI flag. Unmapped fields are never emitted. */
    flags: Record<string, string>;
    /** Extra non-catalog args (e.g. --out-dir): dests the bind may name. */
    extraArgs?: ArgparseParam[];
  };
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
  /**
   * Recorded defaults for `param`-sourced dests: values from the actor's own
   * recorded invocation (provenance sidecar derivationArgv/argv), the
   * post-export manifest, a repo data file the tool documents, or the tool's
   * own docstring usage line — never invented. Resolution order for a
   * param-sourced dest: explicit override, paramCaseRead case pointer,
   * paramDefaults entry, tableDefaults, parser default. A paramDefaults hit
   * carries origin "bind" so the value is emitted.
   */
  paramDefaults?: Record<string, unknown>;
  /**
   * Case pointers consulted for `param`-sourced dests before paramDefaults:
   * keeps the bind override-routed (PUT lands in the recipe JSON) while
   * staying case-first for scenarios that author the field (e.g. peds
   * eye_color/hair_color). Missing case values fall through to paramDefaults.
   */
  paramCaseRead?: Record<string, string>;
  /**
   * Parser dest -> disk-derived dropdown choices, read at compile time when
   * the tool's own parser declares no choices. glob is resolved against the
   * repo root (absolute globs pass through); capture is applied to each
   * matched absolute path and its single group gives the choice value.
   * A capture of the form "json:<key>" instead parses the matched JSON file
   * (a flat object whose values are objects) and collects the distinct
   * string values of <key> (e.g. the tool-written strand-hair.json index of
   * accepted hair colours). Parser-declared choices always win; disk fills
   * only the null case.
   */
  choicesFrom?: Record<string, { glob: string; capture: string }>;
  /**
   * Provenance sidecar holding the argv the actor's shipped asset was produced
   * with (path template: {repo} {stem}). Every object in it with
   * `tool === step.tool` and an `argv` array is a recorded invocation; the last
   * one in document order wins. Its flags fill `param`-sourced dests after an
   * override and a case read, before paramDefaults/tables (origin "recorded").
   * Output flags and placeholder values ("{out}") are skipped.
   */
  recordedArgv?: { sidecar: string };
  /**
   * Dest groups the tool refuses together (e.g. two morph sources). In each
   * group, in order, the first dest whose value would be emitted wins; the
   * others keep their value in the view, carry `suppressedBy`, and are not
   * emitted. Names the tool's own refusal; never a preference invented here.
   */
  exclusive?: string[][];
  /**
   * The tool's own documented no-op: after exit 0, when the JSON at output
   * `report` has `equals` at `pointer`, the node's output is the input
   * unchanged, so run-nodes copies the artifact bound to dest `input` to
   * output `output`. Only a status the tool itself writes may name it.
   */
  identityWhen?: { report: string; pointer: string; equals: unknown; input: string; output: string };
};

/**
 * F1: the factoryRecipe pick behind a param's effective value, when the
 * value came from a pick on the case (saved cases). Absent for built-in
 * cases and for params resolved from case/table/default/recorded values.
 */
export type RecipeParamPickView = {
  targetId: string;
  stepId: string;
  param: string;
  source: "case" | "ai" | "person";
  kept: boolean;
};

/** A param as the UI sees it: the parser's declaration plus its binding and current value. */
export type RecipeParamView = ArgparseParam & {
  source: ParamSource;
  /** Resolved value for this node (case value, override, or default). */
  value: unknown;
  /**
   * Where the value came from: case data, an explicit recipe override, a tool
   * table default, the parser default, or step wiring. Only case/override/bind
   * values are emitted; table/default values are shown and left to the tool.
   * recorded: the argv the actor's shipped asset was baked with (its provenance
   * sidecar); emitted, so a re-run reproduces the shipped bake.
   */
  origin: "case" | "override" | "recorded" | "table" | "default" | "bind";
  /** True when a user edit is written back (case field or recipe override). */
  editable: boolean;
  /**
   * F1: the case pointer this param's value is read from, when the case
   * holds the value (a `case` bind, or a paramCaseRead hit). Absent when
   * the case holds no value for this param — an edit then becomes a pick.
   */
  casePointer?: string;
  /** F1: set when the effective value came from a factoryRecipe pick. */
  pick?: RecipeParamPickView;
  /** Set when an exclusive-group sibling is emitted instead: that sibling's dest. */
  suppressedBy?: string;
  /**
   * G1: plain-words label per choice value, from the one table that owns
   * the choice (garments: GARMENTS_BY_FILE in the materializer). Absent
   * when the consumer labels choices itself.
   */
  choiceLabels?: Record<string, string>;
  /**
   * G1: a saved pick/case value exists but is not among this person's
   * station choices (e.g. an old MakeHuman hair style, or a fixed colour
   * hex). The value is never emitted or silently mapped; the page shows
   * "Choose again" and the draft offers the param as still to fill.
   */
  chooseAgain?: boolean;
};

export type RecipeNode = {
  nodeId: string;
  stepId: string;
  title: string;
  family: RecipeStepDef["family"];
  actorId?: string;
  /** F2b-5: the actor's display name from the case, for plain group headings. */
  actorName?: string;
  stem?: string;
  tool: string;
  toolSha256: string;
  runKind: RecipeStepDef["runKind"];
  params: RecipeParamView[];
  outputs: Array<RecipeOutputDef & { resolvedPath: string; exists: boolean }>;
  /**
   * Copy-first for in-place steps: run-nodes.ts copies `from` to `to` before
   * spawning, so the tool edits only the copy and re-runs stay idempotent.
   */
  copyBefore?: { from: string; to: string };
  /**
   * Declared side inputs (post-export manifest `inputs[]`): run-nodes copies
   * each `from` to `to` before spawn and fails the node when the source's
   * sha256 differs from the declared one.
   */
  stageInputs?: Array<{ name: string; from: string; to: string; sha256: string }>;
  /** RecipeStepDef.identityWhen with paths resolved for this node. */
  identityWhen?: { report: string; pointer: string; equals: unknown; from: string; to: string };
  /** The argv the run endpoint spawns for this node, resolved. */
  command: string[];
  /**
   * CH2: plain sentence when this step cannot be built for this actor at
   * all (e.g. case skin for a child — the next card). The server annotates
   * the node state from it, the run endpoint refuses the node, and no
   * playable bundle is written while an actor carries one.
   */
  unavailable?: string;
  /** Server-computed freshness state for the recipe graph UI. */
  state: {
    kind: "cached" | "stale" | "missing" | "failed" | "unavailable";
    reason: string;
    commandHash: string;
    lastRun?: {
      runId: string;
      status: "ok" | "failed";
      endedAt: string;
      commandHash: string;
      logTail?: string;
      /** G1: when the node ran and how long it took (expected-time words). */
      startedAt?: string;
      seconds?: number;
    };
  };
  seededPicks?: Array<{ pointer: string; value: unknown; seed: unknown; note: string }>;
};

export type RecipeEdge = {
  edgeId: string;
  from: string;
  fromOutput: string;
  to: string;
  toInput: string;
  /**
   * Input fallback marker: when the upstream output file does not exist on
   * disk at compile time, the input resolves to the actor's shipped GLB and
   * the edge carries seed "shipped". Once the upstream output exists, the
   * edge uses it again and the seed disappears.
   */
  seed?: "shipped";
};

export type RecipeGraph = {
  schema: "openclinxr.recipe-graph.v1";
  scenarioId: string;
  runDir: string;
  nodes: RecipeNode[];
  edges: RecipeEdge[];
  /**
   * F1: set when compiled from a saved case object (through the admin REST
   * routes) rather than a built-in fixture. `scenarioIdentity` is the
   * authored-content identity of the exact case object compiled, so a
   * write based on an outdated version is refused.
   */
  savedCase?: boolean;
  scenarioVersion?: number;
  scenarioIdentity?: string;
  /**
   * Per-phrase equipment binding for this case (from
   * @openclinxr/equipment-binding): every authored equipment phrase with its
   * status — found with its item, found but not placed in this room,
   * ambiguous with candidates kept, not available, or deliberately left
   * out. Unmatched lines are named here
   * instead of being dropped silently.
   */
  equipmentBinding?: Array<{
    authoredPhrase: string;
    status: "found" | "found_not_placed" | "ambiguous" | "not_available" | "intentionally_absent";
    boundEquipmentId: string | null;
    boundEquipmentLabel: string | null;
    candidateEquipmentIds: string[];
    candidateEquipmentLabels: string[];
  }>;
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
  startedAt?: string | null;
  endedAt?: string | null;
  /** G1: plain reason a node did not work, or why it stopped. */
  error?: string;
};

export type RecipeRunStatusResponse = {
  runId: string;
  status: string;
  nodes: RecipeRunNodeStatus[];
};

/**
 * PUT /api/recipe/:id/param with `dryRun: true` returns this and writes nothing.
 * `unified` is a unified diff of the one file the write would change (case .ts or
 * recipe override json); `before`/`after` are the param's value at the pointer.
 */
export type RecipeParamDryRunResponse = {
  dryRun: true;
  file: string;
  /** "pick" (F1): the write lands as a factoryRecipe pick on a saved case. */
  kind: "case" | "override" | "pick";
  pointer: string;
  before: unknown;
  after: unknown;
  unified: string;
};
