/**
 * Recipe-graph HTTP server: ComfyUI-style write path for a case blueprint's
 * recipe graph. Pure fetch handler (no framework) so tests call it directly
 * and server-cli.ts adapts it to node:http.
 */
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, normalize, sep } from "node:path";

import { caseAgeClassification, caseNeedsNewDraftVersion, childSafetyProblems, forkScenarioAsNextDraft, isChildActor, validateScenario } from "@openclinxr/shared-schemas";

import {
  buildOpenItems,
  DRAFT_REFUSAL_MESSAGE,
  type DraftCompleteFn,
  type DraftOpenItems,
  performRecipeDraft,
} from "./draft.js";
import {
  applyCasePointerEdit,
  applyKeptEdit,
  applyPickEdit,
  asScenario,
  findFactoryPick,
  picksOf,
  removePick,
  removePicksForCaseFields,
  scenarioIdentityOf,
  targetIdForNode,
} from "./factory-recipe.js";
import { RunManager, type RunRecord, assertSafeRunId, isSafeNodeId, isSafeRecipeId, readLatestPersistedRun, readLogTail, readPersistedRun, runLogPath, runStatePath } from "./run-nodes.js";
import type { RenderStillFn } from "./stills.js";
import { childGlbGarmentRefusal, isPersonGlbBytes, isStillView, StillStore } from "./stills.js";
import type { RecipeGraph, RecipeNode, RecipeParamDryRunResponse } from "./types.js";
import {
  planCaseParam,
  planOverrideParam,
  unifiedDiff,
  validateParamValue,
  writeCaseParam,
  writeOverrideParam,
} from "./write-back.js";

export interface RecipeServerDeps {
  compile: (scenarioId: string, scenario?: Record<string, unknown>) => Promise<RecipeGraph>;
  scenarioFile: (scenarioId: string) => string;
  overridesFile: (scenarioId: string) => string;
  listScenarios: () => Promise<Array<{ scenarioId: string; title: string }>>;
  repoRoot?: string;
  renderStill?: RenderStillFn;
  stillsDir?: string;
  /**
   * F1: saved-case access through the existing admin REST routes
   * (/admin/authored-scenarios) — never Mongo directly, never a second
   * store. Absent: built-in fixtures only, as before.
   */
  savedCase?: {
    load: (scenarioId: string) => Promise<Record<string, unknown> | undefined>;
    save: (scenario: Record<string, unknown>) => Promise<{ scenarioId: string; version: number }>;
  };
  listSavedScenarios?: () => Promise<Array<{ scenarioId: string; title: string }>>;
  /**
   * F2: the AI recipe-draft operation. Absent (or not configured): the
   * draft status says AI drafting is not set up and everything else —
   * graph, edits, the plain list — keeps working.
   */
  recipeDraft?: { configured: boolean; model: string; complete: DraftCompleteFn };
}

export type RecipeFetchHandler = (req: Request) => Promise<Response>;

const STORE_DIR = "/Volumes/files/openclinxr-assets/store";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function statusOf(err: unknown): number {
  if (err !== null && typeof err === "object" && "status" in err) {
    const s = (err as { status: unknown }).status;
    if (typeof s === "number" && Number.isInteger(s) && s >= 400 && s < 600) return s;
  }
  return 500;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function contentTypeFor(p: string): string {
  const dot = p.lastIndexOf(".");
  const ext = dot >= 0 ? p.slice(dot + 1).toLowerCase() : "";
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "glb":
      return "model/gltf-binary";
    case "gltf":
      return "model/gltf+json";
    case "json":
      return "application/json";
    case "log":
    case "txt":
    case "obj":
      return "text/plain";
    case "html":
      return "text/html";
    case "mp4":
      return "video/mp4";
    case "wav":
      return "audio/wav";
    case "mp3":
      return "audio/mpeg";
    default:
      return "application/octet-stream";
  }
}

function insideDir(file: string, dir: string): boolean {
  const d = normalize(dir);
  return file === d || file.startsWith(d.endsWith(sep) ? d : d + sep);
}

function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** The scenario shape this server serves: a plain name, never a path. */
function scenarioIdFromSegment(raw: string): string | null {
  const decoded = decodeSegment(raw);
  return decoded !== null && isSafeRecipeId(decoded) ? decoded : null;
}

/** The run shapes this server creates, plus the latest alias. */
function runIdFromSegment(raw: string): string | null {
  const decoded = decodeSegment(raw);
  if (decoded === null) return null;
  if (decoded === "latest") return decoded;
  try {
    assertSafeRunId(decoded);
    return decoded;
  } catch {
    return null;
  }
}

async function canonicalPath(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    return p;
  }
}

/**
 * Containment after resolving symbolic links: the real file must lie inside
 * the real form of an allowed root. A link from the public folder into the
 * asset store still passes, because the store is itself an allowed root; a
 * link that leaves every allowed root does not.
 */
async function realPathInsideAllowed(p: string, allowed: string[]): Promise<boolean> {
  if (p.includes("\0")) return false;
  let realFile: string;
  try {
    realFile = await realpath(p);
  } catch {
    return false;
  }
  const realRoots = await Promise.all(allowed.map((dir) => canonicalPath(dir)));
  return realRoots.some((dir) => insideDir(realFile, dir));
}

export function createRecipeServer(deps: RecipeServerDeps): RecipeFetchHandler {
  const repoRoot = deps.repoRoot ?? process.cwd();
  const runs = new RunManager({ repoRoot });
  const knownRunDirs = new Set<string>();
  // CH2b: every compiled graph is remembered by its runDir so the still
  // route can decide — from the run/graph, never from the request —
  // whether a GLB belongs to a child step.
  const knownGraphs = new Map<string, RecipeGraph>();
  const registerGraph = (graph: RecipeGraph): void => {
    const dir = normalize(graph.runDir);
    knownRunDirs.add(dir);
    knownGraphs.set(dir, graph);
  };
  const stills = new StillStore({ storeDir: deps.stillsDir, renderStill: deps.renderStill });

  const isUnknownScenario = (err: unknown): boolean =>
    statusOf(err) === 404 || messageOf(err).includes("unknown scenario");

  /**
   * Compile a saved case from its object when the REST store holds one;
   * built-ins as before. A built-in id is tried first (F2-0.1): a failing
   * admin API must never break opening a built-in recipe. Only when the
   * id is not built-in (or the built-in compile says unknown) does the
   * saved-case load run; if that load fails, a built-in compile is still
   * attempted before the load error surfaces.
   */
  const compileFor = async (scenarioId: string): Promise<RecipeGraph> => {
    if (deps.savedCase === undefined) return deps.compile(scenarioId);
    const builtinIds = await deps
      .listScenarios()
      .then((list) => new Set(list.map((entry) => entry.scenarioId)))
      .catch(() => new Set<string>());
    if (builtinIds.has(scenarioId)) {
      try {
        return await deps.compile(scenarioId);
      } catch (err) {
        if (!isUnknownScenario(err)) throw err;
      }
    }
    let saved: Record<string, unknown> | undefined;
    try {
      saved = await deps.savedCase.load(scenarioId);
    } catch (loadErr) {
      try {
        return await deps.compile(scenarioId);
      } catch {
        throw loadErr;
      }
    }
    if (saved !== undefined) return deps.compile(scenarioId, saved);
    return deps.compile(scenarioId);
  };

  /**
   * F2c-1: a scenario-like object for a built-in graph, read only from the
   * compiled graph's own views (anny phenotype/role, case-origin room
   * params, pick views) — used solely to run the one open-items rule for a
   * built-in case, whose draft POST still requires a saved case.
   */
  const scenarioLikeFromGraph = (graph: RecipeGraph): Record<string, unknown> => {
    const actors: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    const picks: Array<Record<string, unknown>> = [];
    for (const node of graph.nodes) {
      for (const p of node.params) {
        if (p.pick !== undefined) {
          picks.push({ targetId: p.pick.targetId, stepId: p.pick.stepId, param: p.pick.param, value: p.value, source: p.pick.source, kept: p.pick.kept });
        }
      }
      if (node.actorId === undefined || seen.has(node.actorId)) continue;
      seen.add(node.actorId);
      const annyParams = graph.nodes.find((n) => n.actorId === node.actorId && n.stepId === "anny_guide")?.params.find((p) => p.dest === "params")?.value;
      const parsed =
        typeof annyParams === "string"
          ? (JSON.parse(annyParams) as Record<string, unknown>)
          : ((annyParams as Record<string, unknown> | undefined) ?? {});
      const phenotype =
        parsed["phenotype"] !== null && typeof parsed["phenotype"] === "object" && !Array.isArray(parsed["phenotype"])
          ? (parsed["phenotype"] as Record<string, unknown>)
          : parsed;
      const role =
        (typeof parsed["actor_role"] === "string" ? parsed["actor_role"] : undefined) ??
        graph.nodes
          .find((n) => n.actorId === node.actorId && n.stepId === "mpfb_bake")
          ?.params.find((p) => p.dest === "actor_role")?.value;
      actors.push({
        actorId: node.actorId,
        ...(typeof role === "string" ? { role } : {}),
        phenotype,
      });
    }
    const environment: Record<string, unknown> = {};
    const roomNode = graph.nodes.find((n) => n.stepId === "room_chain") ?? graph.nodes.find((n) => n.family === "room");
    if (roomNode !== undefined) {
      for (const p of roomNode.params) {
        if (p.origin === "case" && p.value !== null && p.value !== undefined && p.value !== "") {
          environment[p.dest] = p.value;
        }
      }
    }
    return { actors, environment, factoryRecipe: { version: 1, picks } };
  };

  /**
   * F2c-1: the open items for one case, from the one rule in draft.ts —
   * the same allow-list, choices and garment filters the draft offers the
   * model. A saved case computes from its loaded object; a built-in from
   * its compiled graph. Throws only when there is no case to compile.
   */
  const computeOpenItems = async (scenarioId: string): Promise<DraftOpenItems> => {
    if (deps.savedCase !== undefined) {
      let saved: Record<string, unknown> | undefined;
      try {
        saved = await deps.savedCase.load(scenarioId);
      } catch {
        saved = undefined;
      }
      if (saved !== undefined) {
        const graph = await deps.compile(scenarioId, saved);
        registerGraph(graph);
        return buildOpenItems(saved, graph);
      }
    }
    const graph = await deps.compile(scenarioId);
    registerGraph(graph);
    return buildOpenItems(scenarioLikeFromGraph(graph), graph);
  };

  /**
   * CH2b: is this graph actor a child, decided from the graph itself
   * (anny-guide phenotype params, the supplied phenotype file, or the
   * child-skin unavailable marker compile stamps). Undefined when the
   * graph cannot tell — the still route refuses in that case rather
   * than guessing from the request.
   */
  const graphActorIsChild = async (graph: RecipeGraph, actorId: string): Promise<boolean | undefined> => {
    if (
      graph.nodes.some(
        (n) => n.actorId === actorId && n.stepId === "case_skin" && n.unavailable !== undefined,
      )
    ) {
      return true;
    }
    const anny = graph.nodes.find((n) => n.actorId === actorId && n.stepId === "anny_guide");
    const raw = anny?.params.find((p) => p.dest === "params")?.value;
    let parsed: Record<string, unknown> | undefined;
    try {
      parsed =
        typeof raw === "string"
          ? (JSON.parse(raw) as Record<string, unknown>)
          : (raw as Record<string, unknown> | undefined);
    } catch {
      parsed = undefined;
    }
    // CH2c (reviews/CH2b FIX 5a): the one age decision leads. A stated
    // age classifies here exactly as in compile/generate_mesh — child
    // and under-6 are children; a present-but-unusable age (text, NaN)
    // is treated as a child for guard purposes (dressed proof required),
    // never silently as an adult; a stated adult age is an adult. Only
    // a missing age falls through to the word-signal helper.
    const ageDecision = (phenotype: Record<string, unknown>): boolean | undefined => {
      const cls = caseAgeClassification(phenotype["age"]);
      if (cls === "child" || cls === "under_6" || cls === "invalid") return true;
      if (cls === "adult") return false;
      return undefined;
    };
    if (parsed !== undefined && parsed !== null && typeof parsed === "object") {
      const phenotype =
        parsed["phenotype"] !== null && typeof parsed["phenotype"] === "object"
          ? (parsed["phenotype"] as Record<string, unknown>)
          : parsed;
      const decided = ageDecision(phenotype);
      if (decided !== undefined) return decided;
      const role = typeof parsed["actor_role"] === "string" ? parsed["actor_role"] : undefined;
      return isChildActor({ actorId, ...(role !== undefined ? { role } : {}), phenotype });
    }
    const stem = graph.nodes.find((n) => n.actorId === actorId && n.stem !== undefined)?.stem;
    if (stem !== undefined) {
      try {
        const doc = JSON.parse(await readFile(join(graph.runDir, stem, "phenotype.json"), "utf8")) as Record<string, unknown>;
        const phenotype = (doc["phenotype"] as Record<string, unknown> | undefined) ?? doc;
        const decided = ageDecision(phenotype);
        if (decided !== undefined) return decided;
        return isChildActor({ actorId, phenotype });
      } catch {
        return undefined;
      }
    }
    return undefined;
  };

  /**
   * CH2b child still guard (server-side, before any rendering): when the
   * GLB belongs to a child step — decided from the registered run/graph,
   * never from the request — refuse with a plain sentence unless marked
   * top, bottoms and shoes cover the child in the GLB itself. A file
   * inside a run folder whose owner cannot be told is refused too. Files
   * outside run folders (shipped public assets) are not gated here.
   */
  const childStillRefusal = async (p: string): Promise<string | null> => {
    const runsRoot = join(STORE_DIR, "recipe-runs");
    // A symbolic link must not move a run-folder file into the ungated
    // public-asset class (or the reverse): judge the spelled path and its
    // real path against the spelled and real run folders alike.
    const realTarget = await canonicalPath(p);
    const insideRunDir = async (dir: string): Promise<boolean> => {
      const realDir = await canonicalPath(dir);
      return (
        insideDir(p, dir) ||
        insideDir(realTarget, dir) ||
        insideDir(p, realDir) ||
        insideDir(realTarget, realDir)
      );
    };
    let inKnownRun = false;
    for (const dir of knownGraphs.keys()) {
      if (await insideRunDir(dir)) inKnownRun = true;
    }
    if (!inKnownRun && !(await insideRunDir(runsRoot))) return null;
    let graph: RecipeGraph | undefined;
    let graphDirLength = -1;
    for (const [dir, candidate] of knownGraphs.entries()) {
      if ((await insideRunDir(dir)) && dir.length > graphDirLength) {
        graph = candidate;
        graphDirLength = dir.length;
      }
    }
    if (graph === undefined) {
      return "This picture is refused: the file is inside a recipe run folder, and the server cannot tell whose it is, so it cannot prove the person in it is dressed. Nothing was rendered.";
    }
    const target = normalize(p);
    let node: RecipeNode | undefined;
    for (const candidate of graph.nodes) {
      for (const output of candidate.outputs) {
        const resolved = output.resolvedPath ?? output.path.split("{runDir}").join(graph.runDir);
        const realResolved = await canonicalPath(resolved);
        if (normalize(resolved) === target || normalize(resolved) === realTarget || realResolved === realTarget) {
          node = candidate;
          break;
        }
      }
      if (node !== undefined) break;
    }
    if (node === undefined) {
      return "This picture is refused: the file is inside a recipe run folder, and the server cannot tell which step made it, so it cannot prove the person in it is dressed. Nothing was rendered.";
    }
    if (node.actorId === undefined) {
      // CH2c (reviews/CH2b FIX 5b): a person GLB (skinned) whose step
      // names no actor cannot be proved an adult's — refuse it. A
      // non-person file (equipment/room) is not gated here.
      const bytes = await readFile(p).catch(() => undefined);
      if (bytes !== undefined && isPersonGlbBytes(new Uint8Array(bytes))) {
        return "This picture is refused: the file is a person inside a recipe run folder, and the server cannot tell whose it is, so it cannot prove they are dressed. Nothing was rendered.";
      }
      return null;
    }
    const child = await graphActorIsChild(graph, node.actorId);
    if (child === undefined) {
      return "This picture is refused: the server cannot tell from the recipe graph whether this person is a child, so it cannot prove they are dressed. Nothing was rendered.";
    }
    if (!child) return null;
    if (node.stepId === "anny_guide" || node.stepId === "uncast") {
      return "This picture is refused: a guide or body-only output of a child is never drawn. Nothing was rendered.";
    }
    const bytes = await readFile(p).catch(() => undefined);
    if (bytes === undefined) {
      return "This picture is refused: the GLB cannot be read, so its clothes cannot be proved from numbers. Nothing was rendered.";
    }
    const refusal = childGlbGarmentRefusal(new Uint8Array(bytes));
    return refusal.length > 0 ? refusal : null;
  };

  /**
   * F1 saved-case param write: a value the case holds edits that case
   * field; anything else becomes a factoryRecipe pick (source "person").
   * Saved through the same admin REST route as the case form, with the
   * shared fork rule (an approved case gets a new draft version; the
   * approved one stays playable). A write based on an outdated case
   * identity is refused and saves nothing.
   */
  const handleSavedParam = async (
    scenarioId: string,
    saved: Record<string, unknown>,
    rec: Record<string, unknown>,
    nodeId: string,
    dest: string,
  ): Promise<Response> => {
    const baseIdentity = typeof rec["baseIdentity"] === "string" ? rec["baseIdentity"] : undefined;
    // F2-0.2: a saved-case write without the version identity it was based
    // on is refused — it could silently overwrite a newer edit.
    if (baseIdentity === undefined) {
      return json(
        { error: "Nothing was saved: this change did not say which version of the case it was based on. Reload the recipe and make the change again." },
        409,
      );
    }
    if (scenarioIdentityOf(saved) !== baseIdentity) {
      return json(
        { error: "This case changed since you opened its recipe, so nothing was saved. Reload the recipe and make the change again." },
        409,
      );
    }
    const graph = await deps.compile(scenarioId, saved);
    registerGraph(graph);
    const node = graph.nodes.find((n) => n.nodeId === nodeId);
    if (node === undefined) return json({ error: `unknown node "${nodeId}"` }, 404);
    const param = node.params.find((p) => p.dest === dest);
    if (param === undefined) return json({ error: `unknown param "${dest}" on node "${nodeId}"` }, 404);
    const targetId = targetIdForNode(node);
    const hasValue = "value" in rec;
    const kept = typeof rec["kept"] === "boolean" ? rec["kept"] : undefined;
    const dryRun = rec["dryRun"] === true;
    const pickPointer = `/factoryRecipe/picks/${targetId}/${node.stepId}/${dest}`;
    let edited: Record<string, unknown>;
    let kind: "case" | "pick";
    let pointer: string;
    if (kept !== undefined && !hasValue) {
      edited = applyKeptEdit(saved, targetId, node.stepId, dest, kept, param.value);
      kind = "pick";
      pointer = pickPointer;
    } else {
      const value = rec["value"];
      const casePointer = param.casePointer;
      // One home (F2-0.3): a param shown from a pick (its pick view, or a
      // pick on the case for this target/step/param) edits that pick —
      // never the case field beneath it, even if the view also carries a
      // case pointer or a case source.
      const existingPick = findFactoryPick(picksOf(saved), [targetId], [node.stepId], dest);
      const shownFromPick = param.pick !== undefined || existingPick !== undefined;
      if (shownFromPick) {
        validateParamValue(param, value);
        if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
          return json({ error: "a recipe pick value must be text, a number, or true/false; nothing was saved" }, 400);
        }
        edited = applyPickEdit(saved, {
          targetId,
          stepId: node.stepId,
          param: dest,
          value,
          source: "person",
          kept: existingPick?.kept ?? param.pick?.kept ?? false,
        });
        kind = "pick";
        pointer = pickPointer;
      } else if (casePointer !== undefined && (param.origin === "case" || param.source.from === "case")) {
        if (casePointer !== "/phenotype") validateParamValue(param, value);
        edited = applyCasePointerEdit(saved, node.actorId, casePointer, value);
        // F2c-4 one home, derived from the validator's one table: setting
        // ANY case field (phenotype field, actor field, environment field
        // such as seed/environmentId) removes every pick for that field,
        // whatever step the pick is on. The exact-station removal below is
        // kept for param names the table reads as themselves.
        if (casePointer === "/phenotype" && node.actorId !== undefined) {
          const actor = ((edited["actors"] as Array<Record<string, unknown>>) ?? []).find(
            (candidate) => candidate["actorId"] === node.actorId,
          );
          const phenotype = (actor?.["phenotype"] as Record<string, unknown> | undefined) ?? {};
          const fields = Object.keys(phenotype).filter(
            (field) => phenotype[field] !== undefined && phenotype[field] !== null && phenotype[field] !== ""
              && !(Array.isArray(phenotype[field]) && phenotype[field].length === 0),
          );
          edited = removePicksForCaseFields(edited, targetId, fields);
        } else if (casePointer.startsWith("/phenotype/")) {
          edited = removePicksForCaseFields(edited, targetId, [casePointer.slice("/phenotype/".length).split("/")[0] as string]);
        } else if (casePointer.startsWith("$/environment/")) {
          edited = removePicksForCaseFields(edited, targetId, [casePointer.slice("$/environment/".length).split("/")[0] as string]);
        } else if (casePointer.startsWith("$/")) {
          const segments = casePointer.slice(2).split("/").filter((part) => part.length > 0);
          edited = removePicksForCaseFields(edited, targetId, [segments.at(-1) as string]);
        } else if (casePointer.startsWith("/")) {
          edited = removePicksForCaseFields(edited, targetId, [casePointer.slice(1).split("/")[0] as string]);
        }
        edited = removePick(edited, targetId, node.stepId, dest);
        kind = "case";
        pointer = casePointer;
      } else if (param.editable) {
        validateParamValue(param, value);
        if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
          return json({ error: "a recipe pick value must be text, a number, or true/false; nothing was saved" }, 400);
        }
        edited = applyPickEdit(saved, {
          targetId,
          stepId: node.stepId,
          param: dest,
          value,
          source: "person",
          kept: false,
        });
        kind = "pick";
        pointer = pickPointer;
      } else {
        return json({ error: `param "${dest}" is not editable (source ${param.source.from})` }, 400);
      }
    }
    const toSave = (
      caseNeedsNewDraftVersion(asScenario(saved))
        ? forkScenarioAsNextDraft(asScenario(edited))
        : edited
    ) as unknown as Record<string, unknown>;
    const validation = validateScenario(toSave);
    if (!validation.ok) {
      return json({ error: validation.errors.join("; ") }, 400);
    }
    const file = `saved case ${scenarioId} v${String(toSave["version"])}`;
    if (dryRun) {
      const response: RecipeParamDryRunResponse = {
        dryRun: true,
        file,
        kind,
        pointer,
        before: param.value,
        after: hasValue ? rec["value"] : param.value,
        unified: unifiedDiff(file, `${JSON.stringify(saved, null, 2)}\n`, `${JSON.stringify(toSave, null, 2)}\n`),
      };
      return json(response);
    }
    const savedResult = await deps.savedCase?.save(toSave);
    const freshSaved = await deps.savedCase?.load(scenarioId);
    const fresh = await deps.compile(scenarioId, freshSaved ?? toSave);
    registerGraph(fresh);
    return json({ wrote: { file: `saved case ${scenarioId} v${savedResult?.version ?? String(toSave["version"])}`, kind, pointer }, graph: fresh });
  };

  /**
   * F2 draft run on a saved case: same identity rule as a param write
   * (no baseIdentity, or a stale one, saves nothing), then the draft
   * service fills only missing allow-listed looks. The applied picks
   * and the draft record land in the case's own factoryRecipe, through
   * the same save (and approved-fork) as every other recipe edit.
   */
  const handleSavedDraft = async (
    scenarioId: string,
    saved: Record<string, unknown>,
    rec: Record<string, unknown>,
  ): Promise<Response> => {
    const baseIdentity = typeof rec["baseIdentity"] === "string" ? rec["baseIdentity"] : undefined;
    if (baseIdentity === undefined || scenarioIdentityOf(saved) !== baseIdentity) {
      return json(
        { error: "This case changed since you opened its recipe, so nothing was saved. Reload the recipe and make the change again." },
        409,
      );
    }
    if (deps.recipeDraft === undefined || !deps.recipeDraft.configured) {
      return json({ error: "AI drafting is not set up. You can fill in the list yourself." }, 503);
    }
    const graph = await deps.compile(scenarioId, saved);
    registerGraph(graph);
    let result;
    try {
      result = await performRecipeDraft({
        scenario: saved,
        graph,
        complete: deps.recipeDraft.complete,
        model: deps.recipeDraft.model,
      });
    } catch {
      return json({ error: DRAFT_REFUSAL_MESSAGE }, 422);
    }
    if (result.record === null) {
      return json({ applied: 0, draft: null, graph });
    }
    const toSave = (
      caseNeedsNewDraftVersion(asScenario(saved))
        ? forkScenarioAsNextDraft(asScenario(result.scenario))
        : result.scenario
    ) as unknown as Record<string, unknown>;
    const validation = validateScenario(toSave);
    if (!validation.ok) {
      return json({ error: DRAFT_REFUSAL_MESSAGE }, 422);
    }
    // CH1: a draft that adds a child-safety problem is not saved. Gaps the
    // case already had (weight, objectives) stay on the author's list; the
    // draft cannot fill them, and approval and build still block on them.
    const alreadyThere = new Set(childSafetyProblems(saved));
    const childProblems = childSafetyProblems(toSave).filter((problem) => !alreadyThere.has(problem));
    if (childProblems.length > 0) {
      return json({ error: `The AI draft was not saved. ${childProblems.join(" ")}` }, 422);
    }
    await deps.savedCase?.save(toSave);
    const freshSaved = await deps.savedCase?.load(scenarioId);
    const fresh = await deps.compile(scenarioId, freshSaved ?? toSave);
    registerGraph(fresh);
    return json({ applied: result.applied, draft: result.record, graph: fresh });
  };

  return async function handler(req: Request): Promise<Response> {
    try {
      const url = new URL(req.url);
      const parts = url.pathname.split("/").filter((p) => p.length > 0);
      if (parts[0] !== "api" || parts[1] !== "recipe") {
        return json({ error: "not found" }, 404);
      }
      const rest = parts.slice(2);

      if (rest.length === 1 && rest[0] === "scenarios" && req.method === "GET") {
        const builtIn = await deps.listScenarios();
        if (deps.listSavedScenarios === undefined) return json(builtIn);
        const savedList = await deps.listSavedScenarios().catch(() => []);
        const byId = new Map(builtIn.map((s) => [s.scenarioId, s]));
        for (const s of savedList) byId.set(s.scenarioId, s);
        return json([...byId.values()].sort((a, b) => (a.scenarioId < b.scenarioId ? -1 : a.scenarioId > b.scenarioId ? 1 : 0)));
      }

      if (rest.length === 1 && rest[0] === "file" && req.method === "GET") {
        const raw = url.searchParams.get("path");
        if (raw === null || raw.length === 0) return json({ error: "missing ?path=" }, 400);
        if (raw.includes("\0")) return json({ error: "path is outside the servable roots" }, 403);
        const p = normalize(raw);
        if (!isAbsolute(p)) return json({ error: "path must be absolute" }, 403);
        const allowed = [join(repoRoot, "apps", "ui-xr", "public"), STORE_DIR, ...knownRunDirs];
        if (!allowed.some((d) => insideDir(p, d))) {
          return json({ error: "path is outside the servable roots" }, 403);
        }
        const st = await stat(p).catch(() => undefined);
        if (st === undefined || !st.isFile()) return json({ error: "not found" }, 404);
        if (!(await realPathInsideAllowed(p, allowed))) {
          return json({ error: "path is outside the servable roots" }, 403);
        }
        const data = await readFile(p);
        return new Response(data, {
          headers: {
            "content-type": contentTypeFor(p),
            "content-length": String(st.size),
          },
        });
      }

      if (rest.length === 1 && rest[0] === "still" && req.method === "GET") {
        const raw = url.searchParams.get("path");
        if (raw === null || raw.length === 0) return json({ error: "missing ?path=" }, 400);
        const viewRaw = url.searchParams.get("view") ?? "front";
        if (!isStillView(viewRaw)) return json({ error: `unknown view "${viewRaw}"` }, 400);
        if (raw.includes("\0")) return json({ error: "path is outside the servable roots" }, 403);
        const p = normalize(raw);
        if (!isAbsolute(p)) return json({ error: "path must be absolute" }, 403);
        const allowed = [join(repoRoot, "apps", "ui-xr", "public"), STORE_DIR, ...knownRunDirs];
        if (!allowed.some((d) => insideDir(p, d))) {
          return json({ error: "path is outside the servable roots" }, 403);
        }
        const st = await stat(p).catch(() => undefined);
        if (st === undefined || !st.isFile()) return json({ error: "not found" }, 404);
        if (!(await realPathInsideAllowed(p, allowed))) {
          return json({ error: "path is outside the servable roots" }, 403);
        }
        // CH2b: the child still guard runs BEFORE any rendering (and
        // before any cached picture can be served).
        const childRefusal = await childStillRefusal(p);
        if (childRefusal !== null) return json({ error: childRefusal }, 403);
        try {
          const still = await stills.getStill(p, viewRaw);
          return new Response(new Uint8Array(still.bytes), {
            headers: {
              "content-type": "image/png",
              "content-length": String(still.bytes.length),
            },
          });
        } catch (err) {
          const status = statusOf(err);
          const message = messageOf(err);
          if (status === 502) {
            const stderr =
              err !== null && typeof err === "object" && "stderr" in err && typeof (err as { stderr: unknown }).stderr === "string"
                ? (err as { stderr: string }).stderr
                : message;
            return json({ error: message, stderr }, 502);
          }
          return json({ error: message }, status);
        }
      }

      if (rest.length === 2 && rest[1] === "graph" && req.method === "GET") {
        const scenarioId = scenarioIdFromSegment(rest[0] as string);
        if (scenarioId === null) return json({ error: "invalid scenario id" }, 400);
        const graph = await compileFor(scenarioId);
        registerGraph(graph);
        return json(graph);
      }

      if (rest.length === 2 && rest[1] === "draft" && req.method === "GET") {
        const scenarioId = scenarioIdFromSegment(rest[0] as string);
        if (scenarioId === null) return json({ error: "invalid scenario id" }, 400);
        // F2c-1: alongside the configured flag, the open items from the
        // one rule (buildOpenItems) — the checklist page's button and
        // words read only this. A case that cannot be compiled reports
        // null open items, never a wrong list, and never fails the status.
        let openItems: DraftOpenItems | null = null;
        try {
          openItems = await computeOpenItems(scenarioId);
        } catch {
          openItems = null;
        }
        if (deps.recipeDraft !== undefined && deps.recipeDraft.configured) {
          return json({
            configured: true,
            model: deps.recipeDraft.model,
            open: openItems?.open ?? null,
            nothingToChoose: openItems?.nothingToChoose ?? null,
          });
        }
        return json({
          configured: false,
          open: openItems?.open ?? null,
          nothingToChoose: openItems?.nothingToChoose ?? null,
        });
      }

      if (rest.length === 2 && rest[1] === "draft" && req.method === "POST") {
        const scenarioId = scenarioIdFromSegment(rest[0] as string);
        if (scenarioId === null) return json({ error: "invalid scenario id" }, 400);
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          body = {};
        }
        const rec = (body !== null && typeof body === "object" ? body : {}) as Record<string, unknown>;
        if (deps.savedCase === undefined) return json({ error: "AI drafting works on a saved case. You can fill in the list yourself." }, 400);
        const saved = await deps.savedCase.load(scenarioId);
        if (saved === undefined) return json({ error: `unknown saved case "${scenarioId}"` }, 404);
        return handleSavedDraft(scenarioId, saved, rec);
      }

      if (rest.length === 2 && rest[1] === "param" && req.method === "PUT") {
        const scenarioId = scenarioIdFromSegment(rest[0] as string);
        if (scenarioId === null) return json({ error: "invalid scenario id" }, 400);
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return json({ error: "invalid JSON body" }, 400);
        }
        if (body === null || typeof body !== "object") return json({ error: "body must be an object" }, 400);
        const rec = body as Record<string, unknown>;
        if (
          typeof rec["nodeId"] !== "string" ||
          typeof rec["dest"] !== "string" ||
          (!("value" in rec) && typeof rec["kept"] !== "boolean")
        ) {
          return json({ error: "body needs {nodeId: string, dest: string, value: unknown}" }, 400);
        }
        const nodeId = rec["nodeId"];
        if (!isSafeNodeId(nodeId)) return json({ error: "invalid node id" }, 400);
        const dest = rec["dest"];
        if (deps.savedCase !== undefined) {
          // F2b-1e + F2c-5: a built-in id writes through the built-in path
          // even when the admin API fails, and the built-in list itself is
          // local — when listing it fails, the id is NOT decided by the
          // admin API at all: fall through to the built-in writer, which
          // errors plainly for a genuinely unknown id and writes nothing
          // for a saved-only id the built-in compile cannot know. Only a
          // successfully listed non-built-in id takes the saved path,
          // where a load failure other than "not found" is a plain error
          // with nothing written — never a fall-through to the writer.
          let builtinIds: Set<string> | null = null;
          try {
            builtinIds = new Set((await deps.listScenarios()).map((entry) => entry.scenarioId));
          } catch {
            builtinIds = null;
          }
          if (builtinIds !== null && !builtinIds.has(scenarioId)) {
            let saved: Record<string, unknown> | undefined;
            try {
              saved = await deps.savedCase.load(scenarioId);
            } catch (loadErr) {
              if (!isUnknownScenario(loadErr)) {
                return json({ error: messageOf(loadErr) }, statusOf(loadErr));
              }
              saved = undefined;
            }
            if (saved !== undefined) {
              return handleSavedParam(scenarioId, saved, rec, nodeId, dest);
            }
          }
        }
        if (!("value" in rec)) {
          return json({ error: "body needs {nodeId: string, dest: string, value: unknown}" }, 400);
        }
        const value = rec["value"];
        const dryRun = rec["dryRun"] === true;
        const graph = await deps.compile(scenarioId);
        registerGraph(graph);
        const node = graph.nodes.find((n) => n.nodeId === nodeId);
        if (node === undefined) return json({ error: `unknown node "${nodeId}"` }, 404);
        const param = node.params.find((p) => p.dest === dest);
        if (param === undefined) return json({ error: `unknown param "${dest}" on node "${nodeId}"` }, 404);
        if (param.source.from === "case") {
          if (node.actorId === undefined) {
            return json({ error: `node "${nodeId}" has no actor for a case write` }, 400);
          }
          const file = deps.scenarioFile(scenarioId);
          validateParamValue(param, value);
          if (dryRun) {
            const plan = planCaseParam({ sourceFile: file, actorId: node.actorId, pointer: param.source.pointer, value });
            const response: RecipeParamDryRunResponse = {
              dryRun: true,
              file: plan.file,
              kind: plan.kind,
              pointer: plan.pointer,
              // Absent at the pointer: report the value the graph shows now (bind/table/default).
              before: plan.before ?? param.value,
              after: plan.after,
              unified: unifiedDiff(plan.file, plan.oldText, plan.newText),
            };
            return json(response);
          }
          writeCaseParam({ sourceFile: file, actorId: node.actorId, pointer: param.source.pointer, value, param });
          const fresh = await deps.compile(scenarioId);
          registerGraph(fresh);
          return json({ wrote: { file, kind: "case", pointer: param.source.pointer }, graph: fresh });
        }
        if (param.source.from === "param") {
          if (node.actorId === undefined) {
            return json({ error: `node "${nodeId}" has no actor for an override write` }, 400);
          }
          const file = deps.overridesFile(scenarioId);
          validateParamValue(param, value);
          if (dryRun) {
            const plan = planOverrideParam({
              overridesFile: file,
              actorId: node.actorId,
              stepId: node.stepId,
              dest,
              value,
            });
            const response: RecipeParamDryRunResponse = {
              dryRun: true,
              file: plan.file,
              kind: plan.kind,
              pointer: plan.pointer,
              // Absent at the pointer: report the value the graph shows now (bind/table/default).
              before: plan.before ?? param.value,
              after: plan.after,
              unified: unifiedDiff(plan.file, plan.oldText, plan.newText),
            };
            return json(response);
          }
          const wrote = writeOverrideParam({
            overridesFile: file,
            actorId: node.actorId,
            stepId: node.stepId,
            dest,
            value,
            param,
          });
          const fresh = await deps.compile(scenarioId);
          registerGraph(fresh);
          return json({ wrote: { file, kind: "override", pointer: wrote.pointer }, graph: fresh });
        }
        return json({ error: `param "${dest}" is not editable (source ${param.source.from})` }, 400);
      }

      if (rest.length === 2 && rest[1] === "run" && req.method === "POST") {
        const scenarioId = scenarioIdFromSegment(rest[0] as string);
        if (scenarioId === null) return json({ error: "invalid scenario id" }, 400);
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return json({ error: "invalid JSON body" }, 400);
        }
        const rec = body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
        // G2-5b: {nodeIds: [...]} starts ONE server-side run covering every
        // entry (each person plus the room); {nodeId} stays for single-entry
        // callers (the detailed graph).
        const entryNodeIds: string[] | undefined =
          Array.isArray(rec["nodeIds"]) && rec["nodeIds"].every((v) => typeof v === "string") && rec["nodeIds"].length > 0
            ? (rec["nodeIds"] as string[])
            : typeof rec["nodeId"] === "string"
              ? [rec["nodeId"]]
              : undefined;
        if (entryNodeIds === undefined) {
          return json({ error: "body needs {nodeId: string} or {nodeIds: string[]}" }, 400);
        }
        if (!entryNodeIds.every((nodeId) => isSafeNodeId(nodeId))) {
          return json({ error: "invalid node id" }, 400);
        }
        const graph = await compileFor(scenarioId);
        registerGraph(graph);
        // CH1: recipe build blocks before any heavy step while a child
        // rule is broken. A saved case is checked whole; a built-in is
        // checked from its graph view, so only the actor-derived rules
        // (age, caregiver, clothes, own sources, weight) can fire there —
        // the graph view holds no objectives or governance to judge by.
        const savedForCheck = await deps.savedCase?.load(scenarioId);
        const allChildProblems = childSafetyProblems(savedForCheck ?? scenarioLikeFromGraph(graph));
        const blockingChildProblems =
          savedForCheck !== undefined
            ? allChildProblems
            : allChildProblems.filter((problem) =>
                ["[CH1.R0]", "[CH1.R1]", "[CH1.R3]", "[CH1.R4]", "[CH1.R5]", "[CH1.R8]"].some((id) =>
                  problem.startsWith(id),
                ),
              );
        if (blockingChildProblems.length > 0) {
          return json({ error: blockingChildProblems.join(" ") }, 400);
        }
        const started = runs.startRun(scenarioId, graph, entryNodeIds, () => compileFor(scenarioId));
        return json(started);
      }

      if (rest.length === 3 && rest[1] === "run" && req.method === "GET") {
        const scenarioId = scenarioIdFromSegment(rest[0] as string);
        if (scenarioId === null) return json({ error: "invalid scenario id" }, 400);
        const runId = runIdFromSegment(rest[2] as string);
        if (runId === null) return json({ error: "invalid run id" }, 400);
        // G1: a run outlives the page (and a server restart): when the
        // in-memory record is gone, the persisted state under runDir is
        // the record. "latest" names the newest persisted run.
        let record: RunRecord | undefined = runs.getRun(scenarioId, runId);
        if (record === undefined) {
          const graph = await compileFor(scenarioId).catch(() => undefined);
          if (graph !== undefined) {
            registerGraph(graph);
            record =
              runId === "latest"
                ? await readLatestPersistedRun(graph.runDir)
                : await readPersistedRun(graph.runDir, runId);
          }
        }
        if (record === undefined) return json({ error: `unknown run "${runId}"` }, 404);
        // G1: a persisted "running" record this process does not own was
        // orphaned by a server restart mid-build. Fail it plainly (and
        // persist that) instead of resuming it forever.
        if (record.status === "running" && runs.getRun(scenarioId, record.runId) === undefined) {
          record.status = "failed";
          for (const n of record.nodes) {
            if (n.status === "running") {
              n.status = "failed";
              n.error = "The server restarted while this was building, so it stopped. Build again.";
              n.endedAt = new Date().toISOString();
            } else if (n.status === "pending") {
              n.status = "skipped";
              n.error = "Stopped because the server restarted.";
            }
          }
          await writeFile(runStatePath(record.runDir, record.runId), `${JSON.stringify(record, null, 2)}\n`).catch(() => undefined);
        }
        // Read in the same tick as the node states: reading a log takes time and
        // the run may end meanwhile.
        const status = record.status;
        const nodes = await Promise.all(
          record.nodes.map(async (n) => ({
            nodeId: n.nodeId,
            status: n.status,
            exitCode: n.exitCode,
            startedAt: n.startedAt,
            endedAt: n.endedAt,
            logTail: await readLogTail(runLogPath(record.runDir, record.runId, n.nodeId)),
            ...(n.error !== undefined ? { error: n.error } : {}),
            ...(n.seconds !== undefined ? { seconds: n.seconds } : {}),
          })),
        );
        return json({ runId: record.runId, status, nodes });
      }

      if (
        (rest.length === 1 && req.method !== "GET") ||
        (rest.length === 2 && (rest[1] === "graph" || rest[1] === "param" || rest[1] === "run" || rest[1] === "draft"))
      ) {
        return json({ error: "method not allowed" }, 405);
      }
      return json({ error: "not found" }, 404);
    } catch (err) {
      return json({ error: messageOf(err) }, statusOf(err));
    }
  };
}
