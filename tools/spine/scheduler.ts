/**
 * In-process parallel scheduling for spine checks (issue is83).
 *
 * The checks themselves are unchanged: same selection, same assertions, same
 * timeouts, no retries, no early abort. This module only decides the order in
 * which already-selected checks start, and settles every one of them.
 *
 * Phases (by check name, never by predicted affected-mode skipping):
 * - "pre": build plus licences/site/assets, which read no build output. A
 *   barrier waits for every pre check to *settle* (pass or fail, exactly as
 *   the old sequential loop continued after a build failure) before any
 *   dist-reading check starts.
 * - "pool": unit, python, admin-ui, actor, replay, typecheck, dispatched
 *   longest-first (measured CI durations) under the concurrency limit. Turbo
 *   invocations inside these checks are serialised by the turbo mutex in
 *   lib.ts; reading a half-written dist is prevented by the barrier.
 * - "tail": exam-review (freed-then-rebound ephemeral port TOCTOU),
 *   factory-table (in-process dist import) and references (reads generated
 *   sources the build rewrites), run sequentially after the pool.
 *
 * SPINE_CONCURRENCY=1 (or an invalid value) restores the sequential loop in
 * run.ts verbatim; this scheduler is only entered for concurrency >= 2.
 */

export const DEFAULT_CONCURRENCY = 2;
export const MAX_CONCURRENCY = 3;

/** A check as the scheduler sees it. The spine `Check` type satisfies this. */
export type RunnableCheck = { name: string; run: () => Promise<void> };

export type ScheduledResult = {
  name: string;
  ok: boolean;
  durationMs: number;
  /** String(error) of the failure; present only when `ok` is false. */
  error?: string;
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

export type SpinePhase = "pre" | "pool" | "tail";

/** Checks that read no build output and may overlap the build itself. */
export const PRE_PHASE_CHECKS: readonly string[] = ["build", "licences", "site", "assets"];

/** Pool checks in dispatch order: longest measured CI durations first. */
export const POOL_DISPATCH_ORDER: readonly string[] = ["unit", "python", "admin-ui", "actor", "replay", "typecheck"];

/** Sequential tail: port TOCTOU, in-process dist import, generated-source reader. */
export const TAIL_PHASE_CHECKS: readonly string[] = ["exam-review", "factory-table", "references"];

export function phaseForCheck(name: string): SpinePhase {
  if (PRE_PHASE_CHECKS.includes(name)) return "pre";
  if (POOL_DISPATCH_ORDER.includes(name)) return "pool";
  // exam-review, factory-table, references, and any unknown name (e.g. mac
  // via --only): the safe default is the sequential tail.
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

export type RunScheduledOptions = {
  /** Maximum checks running at once within a phase. Values below 1 behave as 1. */
  concurrency: number;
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
    const start = now();
    try {
      await check.run();
      const durationMs = now() - start;
      results[index] = { name: check.name, ok: true, durationMs };
      log(`${check.name} PASS ${formatSeconds(durationMs)}`);
    } catch (error) {
      const durationMs = now() - start;
      const message = String(error);
      results[index] = { name: check.name, ok: false, durationMs, error: message };
      log(`${check.name} FAIL ${formatSeconds(durationMs)} :: ${message}`);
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
  // Barriers: each phase fully settles before the next starts. The pre
  // barrier is what keeps dist readers from starting before build settles.
  await runQueue(pre, limit);
  await runQueue(pool, limit);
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
  const lines = [`spine summary: total ${formatSeconds(totalMs)} passed=${results.length - failed.length} failed=${failed.length}`];
  for (const result of results) {
    const detail = result.ok ? "" : ` :: ${(result.error ?? "failed").split("\n")[0]}`;
    lines.push(`spine summary ${result.name} ${result.ok ? "PASS" : "FAIL"} ${formatSeconds(result.durationMs)}${detail}`);
  }
  if (failed.length > 0) lines.push(`spine summary failed checks: ${failed.map((result) => result.name).join(", ")}`);
  return lines.join("\n");
}
