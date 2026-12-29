/**
 * Mouth-station registry run: build the problem, check the pin, solve, apply.
 *
 * The registry owns running the job against the pinned solver plug-in. It is
 * the only package allowed to import solver packages (solver-importer
 * allowlist); no exported function takes a solver or a solve callback, so a
 * caller cannot substitute a pre-tuned solver while the receipt still names
 * the official one [MADR 0061 d4-d7].
 */
import { apply, buildProblem } from "@station-mouth-registry-lib/executor";
import type {
  Problem,
  Solution,
} from "@openclinxr/station-mouth-objective";
import { loadPin, loadPinnedSolver } from "@station-mouth-registry-lib/pin-resolver";
import { mouthSolverModules } from "./solver-map.generated.js";

/** Input for run: the unseated asset bytes plus the one operator-set target. */
export type RunOptions = {
  /** Rest rim-gap target, head-local mm; the committed seat uses 3.743. */
  targetGapMm: number;
};

/** Seated bytes, the receipt note and the pinned solution that produced them. */
type RunResult = {
  /** Seated GLB bytes. */
  glbBytes: Uint8Array;
  /** One-line provenance note for the receipt (solver, input hash, target, rest gap). */
  receiptNote: string;
  /** Pinned solution solve returned for the built problem. */
  solution: Solution;
};

/**
 * Run the mouth station on unseated GLB bytes.
 *
 * Builds the problem with the executor, resolves the committed pin against
 * the generated map, solves with the checked module, and applies the solution
 * with the executor. The receipt provenance copies the solver id and version
 * from the checked module, never from caller input [MADR 0061 d7].
 */
export async function run(glbBytes: Uint8Array, options: RunOptions): Promise<RunResult> {
  const problem: Problem = buildProblem(glbBytes, { targetGapMm: options.targetGapMm });
  const module = loadPinnedSolver(loadPin(), mouthSolverModules);
  const solution: Solution = module.solve(problem);
  const applied = await apply(glbBytes, solution, {
    targetGapMm: options.targetGapMm,
    solverId: module.id,
    solverVersion: module.version,
  });
  return { glbBytes: applied.glbBytes, receiptNote: applied.receiptNote, solution };
}
