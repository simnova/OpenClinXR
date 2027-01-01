/**
 * In-process parallel scheduling for spine checks (issue is83).
 *
 * The checks themselves are unchanged: same selection, same assertions, same
 * timeouts, no retries, no early abort. This module only decides the order in
 * which already-selected checks start, and settles every one of them.
 *
 * Phases (by check name, never by predicted affected-mode skipping):
 * - "pre": build plus licences/audit/site/pages/workflows/assets, which read no build output. A
 *   barrier waits for every pre check to *settle* (pass or fail, exactly as
 *   the old sequential loop continued after a build failure) before any
 *   dist-reading check starts.
 * - "pool": unit, python, admin-ui, actor, replay, typecheck. On >4 CPUs
 *   dispatched longest-first (measured CI durations) under the concurrency
 *   limit, unit and python may overlap. On <=4 CPUs (the ubuntu-24.04 CI
 *   runner, PR run 52201129666: unit+python both timed out when overlapped):
 *   unit alone, then python alone (each already saturates the machine
 *   internally), then admin-ui overlapped with the sequential lane
 *   actor -> typecheck -> replay. Turbo invocations inside these checks are
 *   serialised by the turbo mutex in lib.ts; reading a half-written dist is
 *   prevented by the barrier.
 * - "tail": exam-review (freed-then-rebound ephemeral port TOCTOU),
 *   factory-table (in-process dist import), references (reads generated
 *   sources the build rewrites) and hosted-api (builds the bundles and starts
 *   servers), run sequentially after the pool.
 *
 * SPINE_CONCURRENCY=1 (or an invalid value) restores the sequential loop in
 * run.ts verbatim; this scheduler is only entered for concurrency >= 2.
 *
 * CI no longer uses this in-process schedule on GitHub runners: overlapping
 * heavy checks inside one 4-vCPU runner was slower and load-flaked admin-ui
 * (PR 814, run 52211896743). The workflow now splits checks across separate
 * jobs with --shard/--checks (below), each running sequentially. This
 * scheduler remains the local full-run path, where many-core machines can
 * still benefit; SPINE_CONCURRENCY=1 disables it there too.
 */

import { availableParallelism } from "node:os";
import { checkCaptureStorage, formatErrorLine, formatPassLine, newCheckCapture, outcomeOfError, outcomeStatus } from "./report.js";

export const DEFAULT_CONCURRENCY = 2;
export const MAX_CONCURRENCY = 3;
/** At or below this CPU count unit/python must never overlap anything. */
export const LOW_CPU_MAX_CPUS = 4;

/** Detected parallelism for the schedule decision; unusable readings fall back to 1 (the safe, low-CPU schedule). */
export function detectedCpuCount(): number {
  try {
    const count = availableParallelism();
    if (Number.isFinite(count) && count >= 1) return Math.floor(count);
  } catch {
    // fall through to the safe default
  }
  return 1;
}

function normalizeCpuCount(cpuCount: number | undefined): number {
  if (cpuCount === undefined) return detectedCpuCount();
  return Number.isFinite(cpuCount) && cpuCount >= 1 ? Math.floor(cpuCount) : 1;
}

export function isLowCpuSchedule(cpuCount: number): boolean {
  return normalizeCpuCount(cpuCount) <= LOW_CPU_MAX_CPUS;
}

/** One-line description of the detected CPUs and the schedule they select, for the run log. */
export function describeSpineSchedule(cpuCount: number, concurrency: number, selectedCount = 2): string {
  const cpus = normalizeCpuCount(cpuCount);
  if (concurrency <= 1 || selectedCount <= 1) {
    return `cpus=${cpus} schedule=sequential (verbatim sequential loop; SPINE_CONCURRENCY=1 or a single check)`;
  }
  if (isLowCpuSchedule(cpus)) {
    return `cpus=${cpus} schedule=low-cpu<=${LOW_CPU_MAX_CPUS} (pre -> unit alone -> python alone -> admin-ui || actor->typecheck->replay -> sequential tail)`;
  }
  return `cpus=${cpus} schedule=parallel>4 (pre -> pool concurrency=${concurrency} longest-first, unit/python may overlap -> sequential tail)`;
}

/** A check as the scheduler sees it. The spine `Check` type satisfies this. */
export type RunnableCheck = { name: string; reportOnlyUntil?: string; run: () => Promise<void> };

export type ScheduledResult = {
  name: string;
  ok: boolean;
  durationMs: number;
  /** String(error) of the failure; present only when `ok` is false. */
  error?: string;
  /** A failure that blocks nothing, because the check only reports for now. */
  reported?: string;
  /** Turbo cache reuse accrued by the check's commands (see report capture). */
  turboCached?: number;
  turboTotal?: number;
  /** Full captured command output for the failure log; absent when nothing ran through runCmd. */
  fullOutput?: string;
};

export type ConcurrencyParse = { concurrency: number; warning: string | undefined };

/**
 * Parse SPINE_CONCURRENCY. Unset means the default (2). Integers above the
 * maximum clamp to it. Anything else (non-numeric, 0, floats, empty) is
 * invalid: fall back to sequential (1) with a warning, never to a guess.
 */
export function parseSpineConcurrency(raw: string | undefined): ConcurrencyParse {
  if (raw === undefined) return { concurrency: DEFAULT_CONCURRENCY, warning: undefined };
  const trimmed = raw.trim();
  if (/^[0-9]+$/.test(trimmed)) {
    const value = Number.parseInt(trimmed, 10);
    if (value >= 1 && value <= MAX_CONCURRENCY) return { concurrency: value, warning: undefined };
    if (value > MAX_CONCURRENCY) {
      return {
        concurrency: MAX_CONCURRENCY,
        warning: `spine: SPINE_CONCURRENCY=${raw} exceeds the maximum ${MAX_CONCURRENCY}; clamping to ${MAX_CONCURRENCY}`,
      };
    }
  }
  return {
    concurrency: 1,
    warning: `spine: SPINE_CONCURRENCY=${JSON.stringify(raw)} is not a valid concurrency (integer 1-${MAX_CONCURRENCY}); running sequentially`,
  };
}

/** Parallel scheduling is used only for a multi-check run at concurrency >= 2. Single-check runs (--only, mac) keep the plain sequential shape. */
export function useParallelScheduler(selectedCount: number, concurrency: number): boolean {
  return concurrency > 1 && selectedCount > 1;
}

/**
 * CI shards (issue is83 split jobs): each GitHub job runs one shard
 * sequentially on its own runner, so heavy checks never overlap inside a
 * single 4-vCPU machine. Membership is pinned here and covered by tests;
 * every name is a canonical spine check (the ALL list in run.ts), listed in
 * canonical order so a shard's PASS/FAIL lines match the full run's order.
 * `build` is in both shards on purpose: it is cheap (~30 s), each shard
 * needs its own dist on its own runner, and sharing a build artifact would
 * cost more in upload/download and staleness risk than it saves.
 */
export const SPINE_SHARDS: Readonly<Record<string, readonly string[]>> = {
  unit: ["build", "typecheck", "unit"],
  suite: [
    "build",
    "admin-ui",
    "python",
    "exam-review",
    "actor",
    "replay",
    "licences",
    "audit",
    "factory-table",
    "site",
    "references",
    "tool-safety",
    "hygiene",
    "assets",
    "architecture",
    "integration",
  ],
};

/**
 * Checks with their own dedicated workflows (azure-api.yml, pages.yml,
 * actionlint.yml, snyk.yml and golden-path.yml respectively), so they are not in a CI shard:
 * each runs in the workflow that already triggers on its inputs. They remain
 * in the full spine list, so a local full run and the pre-push hook run them
 * too (snyk there is affected-gated on code/manifest changes).
 */
export const DEDICATED_WORKFLOW_CHECKS: readonly string[] = ["hosted-api", "pages", "workflows", "snyk", "golden-path"];

/** Checks that read workspace dist in full mode (their affected mode builds what it needs itself; full mode relied on the preceding build check). */
export const CHECKS_NEEDING_BUILD: readonly string[] = ["admin-ui", "actor", "exam-review", "factory-table", "replay", "hygiene", "integration"];

/** Check names for a --shard argument, or undefined when the shard is unknown or empty. */
export function checksForShard(shard: string): string[] | undefined {
  const names = SPINE_SHARDS[shard.trim()];
  return names !== undefined && names.length > 0 ? [...names] : undefined;
}

/**
 * Parse a --checks argument ("a,b,c") against the canonical check names:
 * trims, de-duplicates, and returns canonical order regardless of input
 * order. Undefined for an empty list or any unknown name, so run.ts can
 * fail closed with usage instead of silently dropping a typo.
 */
export function checksForList(raw: string, available: readonly string[]): string[] | undefined {
  const wanted = new Set(raw.split(",").map((name) => name.trim()).filter((name) => name.length > 0));
  if (wanted.size === 0) return undefined;
  if ([...wanted].some((name) => !available.includes(name))) return undefined;
  return available.filter((name) => wanted.has(name));
}

/** Prepend `build` when a subset includes a dist-reading check and does not already build. Standalone subsets stay runnable on a clean tree. */
export function withBuildIfNeeded(names: readonly string[]): string[] {
  if (names.includes("build") || !names.some((name) => CHECKS_NEEDING_BUILD.includes(name))) return [...names];
  return ["build", ...names];
}

export type SpinePhase = "pre" | "pool" | "tail";

/** Checks that read no build output and may overlap the build itself. Audit, pages and workflows read no dist either. */
export const PRE_PHASE_CHECKS: readonly string[] = ["build", "licences", "audit", "site", "pages", "workflows", "assets"];

/** Pool checks in dispatch order: longest measured CI durations first. */
export const POOL_DISPATCH_ORDER: readonly string[] = ["unit", "python", "admin-ui", "actor", "replay", "typecheck"];

export function phaseForCheck(name: string): SpinePhase {
  if (PRE_PHASE_CHECKS.includes(name)) return "pre";
  if (POOL_DISPATCH_ORDER.includes(name)) return "pool";
  // exam-review, factory-table, references, tool-safety, hygiene, hosted-api and any unknown
  // name (e.g. mac via --only): the safe default is the sequential tail.
  return "tail";
}

export function partitionByPhase<T extends RunnableCheck>(checks: readonly T[]): { pre: T[]; pool: T[]; tail: T[] } {
  const pre: T[] = [];
  const pool: T[] = [];
  const tail: T[] = [];
  for (const check of checks) {
    const phase = phaseForCheck(check.name);
    if (phase === "pre") pre.push(check);
    else if (phase === "pool") pool.push(check);
    else tail.push(check);
  }
  const order = new Map(POOL_DISPATCH_ORDER.map((name, index) => [name, index] as const));
  pool.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
  return { pre, pool, tail };
}

/** The lane-followers overlapped with admin-ui on low-CPU machines, run sequentially in this order. */
export const LOW_CPU_LANE_ORDER: readonly string[] = ["actor", "typecheck", "replay"];

/**
 * How the pool runs, as executable steps. "alone" runs one check by itself,
 * "queue" dispatches under the caller's concurrency limit, "overlap" runs
 * its lanes concurrently with each lane sequential. Checks affected-mode
 * skipped are simply absent from `presentNames` and from every step.
 */
export type PoolStep = { kind: "alone"; name: string } | { kind: "queue"; names: string[] } | { kind: "overlap"; lanes: string[][] };

export function planPoolSteps(presentNames: readonly string[], cpuCount: number): PoolStep[] {
  const present = new Set(presentNames);
  if (!isLowCpuSchedule(cpuCount)) {
    const ordered = POOL_DISPATCH_ORDER.filter((name) => present.has(name));
    for (const name of presentNames) if (!ordered.includes(name)) ordered.push(name);
    return ordered.length > 0 ? [{ kind: "queue", names: ordered }] : [];
  }
  const steps: PoolStep[] = [];
  const handled = new Set<string>();
  for (const name of ["unit", "python"] as const) {
    if (present.has(name)) {
      steps.push({ kind: "alone", name });
      handled.add(name);
    }
  }
  const lanes: string[][] = [];
  if (present.has("admin-ui")) {
    lanes.push(["admin-ui"]);
    handled.add("admin-ui");
  }
  const lane = LOW_CPU_LANE_ORDER.filter((name) => present.has(name));
  for (const name of lane) handled.add(name);
  if (lane.length > 0) lanes.push(lane);
  if (lanes.length > 0) steps.push({ kind: "overlap", lanes });
  // Any future pool name runs alone and sequentially rather than being dropped.
  for (const name of presentNames) {
    if (!handled.has(name)) steps.push({ kind: "alone", name });
  }
  return steps;
}

export type RunScheduledOptions = {
  /** Maximum checks running at once within a phase. Values below 1 behave as 1. */
  concurrency: number;
  /** CPUs driving the schedule (os.availableParallelism() when omitted); <=4 selects the low-CPU waves. */
  cpuCount?: number;
  now?: () => number;
  log?: (line: string) => void;
};

function formatSeconds(durationMs: number): string {
  return `${(durationMs / 1000).toFixed(1)}s`;
}

/**
 * Run every check to completion, phase by phase, and return one result per
 * check in the input (canonical) order. A failing check never cancels or
 * skips another check. Per-check PASS/FAIL lines are logged at settle time
 * in the same format the sequential loop used; a start line precedes each
 * check so a long pool check does not look hung.
 */
export async function runScheduledChecks(checks: readonly RunnableCheck[], opts: RunScheduledOptions): Promise<ScheduledResult[]> {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((line: string) => console.log(line));
  const limit = Number.isFinite(opts.concurrency) ? Math.max(1, Math.floor(opts.concurrency)) : 1;
  const results: ScheduledResult[] = new Array<ScheduledResult>(checks.length);
  const indexByCheck = new Map<RunnableCheck, number>();
  checks.forEach((check, index) => {
    indexByCheck.set(check, index);
  });

  const runOne = async (check: RunnableCheck): Promise<void> => {
    const index = indexByCheck.get(check) as number;
    log(`spine: start ${check.name}`);
    const capture = newCheckCapture();
    const start = now();
    const captured = () =>
      capture.hasTurbo
        ? { turboCached: capture.turboCached, turboTotal: capture.turboTotal, fullOutput: capture.outputs.join("\n") }
        : capture.outputs.length > 0
          ? { fullOutput: capture.outputs.join("\n") }
          : {};
    try {
      await checkCaptureStorage.run(capture, async () => {
        await check.run();
      });
      const durationMs = now() - start;
      results[index] = { name: check.name, ok: true, durationMs, ...captured() };
      log(formatPassLine({ name: check.name, ok: true, durationMs, ...captured() }));
    } catch (error) {
      const result = { ...outcomeOfError(check, error, now() - start), ...captured() };
      results[index] = result;
      // One FAIL line only: the short report at the end of the run carries the detail.
      log(formatErrorLine(result));
    }
  };

  const runQueue = async (queue: readonly RunnableCheck[], queueLimit: number): Promise<void> => {
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < queue.length) {
        const check = queue[next++] as RunnableCheck;
        await runOne(check);
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, queueLimit), queue.length) }, () => worker()));
  };

  const { pre, pool, tail } = partitionByPhase(checks);
  const byName = new Map(pool.map((check) => [check.name, check] as const));
  const runPool = async (): Promise<void> => {
    for (const step of planPoolSteps(pool.map((check) => check.name), opts.cpuCount ?? detectedCpuCount())) {
      if (step.kind === "alone") {
        const check = byName.get(step.name);
        if (check) await runOne(check);
      } else if (step.kind === "queue") {
        await runQueue(
          step.names.flatMap((name) => byName.get(name) ?? []),
          limit,
        );
      } else {
        // Lanes run concurrently; runOne never rejects, so a failing check
        // neither cancels its lane-mates nor skips the rest of its lane.
        await Promise.all(
          step.lanes.map(async (lane) => {
            for (const name of lane) {
              const check = byName.get(name);
              if (check) await runOne(check);
            }
          }),
        );
      }
    }
  };
  // Barriers: each phase fully settles before the next starts. The pre
  // barrier is what keeps dist readers from starting before build settles.
  await runQueue(pre, limit);
  await runPool();
  await runQueue(tail, 1);
  return results;
}

/** Process exit code for a scheduled run: 1 when any check failed, else 0. */
export function exitCodeForResults(results: readonly ScheduledResult[]): number {
  return results.some((result) => !result.ok) ? 1 : 0;
}

/** Final recap in canonical (input) order, plus the total spine wall time. */
export function formatSummary(results: readonly ScheduledResult[], totalMs: number): string {
  const failed = results.filter((result) => !result.ok);
  const reported = results.filter((result) => outcomeStatus(result) === "REPORTED");
  const passed = results.length - failed.length - reported.length;
  const lines = [
    `spine summary: total ${formatSeconds(totalMs)} passed=${passed} failed=${failed.length}${reported.length > 0 ? ` reported=${reported.length}` : ""}`,
  ];
  for (const result of results) {
    const status = outcomeStatus(result);
    const detail = status === "PASS" ? "" : ` :: ${(result.error ?? result.reported ?? "failed").split("\n")[0]}`;
    lines.push(`spine summary ${result.name} ${status} ${formatSeconds(result.durationMs)}${detail}`);
  }
  if (failed.length > 0) lines.push(`spine summary failed checks: ${failed.map((result) => result.name).join(", ")}`);
  return lines.join("\n");
}
