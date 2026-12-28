import { describe, expect, it } from "vitest";
import {
  exitCodeForResults,
  formatSummary,
  parseSpineConcurrency,
  partitionByPhase,
  phaseForCheck,
  type RunnableCheck,
  runScheduledChecks,
  type ScheduledResult,
  useParallelScheduler,
} from "./scheduler.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Tracker = { active: number; max: number };
type FakeOptions = { delayMs?: number; fail?: boolean; events?: string[]; tracker?: Tracker };

function fakeCheck(name: string, opts: FakeOptions = {}): RunnableCheck {
  const delayMs = opts.delayMs ?? 1;
  const events = opts.events;
  const tracker = opts.tracker;
  return {
    name,
    run: async () => {
      events?.push(`start ${name}`);
      if (tracker) {
        tracker.active += 1;
        tracker.max = Math.max(tracker.max, tracker.active);
      }
      await sleep(delayMs);
      if (tracker) tracker.active -= 1;
      events?.push(`end ${name}`);
      if (opts.fail) throw new Error(`boom-${name}`);
    },
  };
}

const quiet = { log: () => undefined };

function eventIndex(events: string[], event: string): number {
  const index = events.indexOf(event);
  expect(index, event).toBeGreaterThanOrEqual(0);
  return index;
}

describe("SPINE_CONCURRENCY parsing", () => {
  it("defaults to 2 when unset, with no warning", () => {
    expect(parseSpineConcurrency(undefined)).toEqual({ concurrency: 2, warning: undefined });
  });

  it("accepts 1, 2 and 3, trimming whitespace", () => {
    expect(parseSpineConcurrency("1")).toEqual({ concurrency: 1, warning: undefined });
    expect(parseSpineConcurrency("2")).toEqual({ concurrency: 2, warning: undefined });
    expect(parseSpineConcurrency("3")).toEqual({ concurrency: 3, warning: undefined });
    expect(parseSpineConcurrency(" 2 ")).toEqual({ concurrency: 2, warning: undefined });
  });

  it("clamps values above the maximum to 3 with a warning", () => {
    const parsed = parseSpineConcurrency("99");
    expect(parsed.concurrency).toBe(3);
    expect(parsed.warning).toContain("clamping to 3");
  });

  it("falls back to sequential (1) with a warning for invalid values", () => {
    for (const raw of ["abc", "0", "-1", "2.5", "", "two"]) {
      const parsed = parseSpineConcurrency(raw);
      expect(parsed.concurrency, raw).toBe(1);
      expect(parsed.warning, raw).toContain("running sequentially");
    }
  });
});

describe("parallel entry condition", () => {
  it("keeps single-check runs (--only, mac) on the sequential path at any concurrency", () => {
    expect(useParallelScheduler(1, 2)).toBe(false);
    expect(useParallelScheduler(1, 3)).toBe(false);
    expect(useParallelScheduler(1, 1)).toBe(false);
  });

  it("uses the scheduler only for multi-check runs at concurrency >= 2", () => {
    expect(useParallelScheduler(13, 2)).toBe(true);
    expect(useParallelScheduler(13, 3)).toBe(true);
    expect(useParallelScheduler(13, 1)).toBe(false);
  });
});

describe("phase assignment", () => {
  it("puts build and the tiny non-dist checks in pre, the heavy checks in the pool, and the rest in the tail", () => {
    for (const name of ["build", "licences", "site", "assets"]) expect(phaseForCheck(name), name).toBe("pre");
    for (const name of ["unit", "python", "admin-ui", "actor", "replay", "typecheck"]) expect(phaseForCheck(name), name).toBe("pool");
    for (const name of ["exam-review", "factory-table", "references", "mac", "unknown-check"]) {
      expect(phaseForCheck(name), name).toBe("tail");
    }
  });

  it("partitions preserving pre/tail input order and dispatching the pool longest-first", () => {
    const names = ["references", "actor", "build", "unit", "mac", "licences", "exam-review", "python"];
    const { pre, pool, tail } = partitionByPhase(names.map((name) => fakeCheck(name)));
    expect(pre.map((c) => c.name)).toEqual(["build", "licences"]);
    expect(pool.map((c) => c.name)).toEqual(["unit", "python", "actor"]);
    expect(tail.map((c) => c.name)).toEqual(["references", "mac", "exam-review"]);
  });
});

describe("runScheduledChecks", () => {
  it("barriers on build settling: dist readers never start before build settles, even when build fails", async () => {
    const events: string[] = [];
    const checks = [
      fakeCheck("build", { delayMs: 40, fail: true, events }),
      fakeCheck("licences", { delayMs: 5, events }),
      fakeCheck("unit", { delayMs: 1, events }),
      fakeCheck("exam-review", { delayMs: 1, events }),
    ];
    const results = await runScheduledChecks(checks, { concurrency: 2, ...quiet });
    // licences overlaps build in the pre phase…
    expect(eventIndex(events, "start licences")).toBeLessThan(eventIndex(events, "end build"));
    // …but unit (pool) and exam-review (tail) start only after build settled.
    expect(eventIndex(events, "start unit")).toBeGreaterThan(eventIndex(events, "end build"));
    expect(eventIndex(events, "start exam-review")).toBeGreaterThan(eventIndex(events, "end build"));
    // And every selected check still ran to completion despite the build failure.
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ["build", false],
      ["licences", true],
      ["unit", true],
      ["exam-review", true],
    ]);
    expect(exitCodeForResults(results)).toBe(1);
  });

  it("never exceeds the concurrency limit, and does overlap at the limit", async () => {
    const tracker: Tracker = { active: 0, max: 0 };
    const checks = ["unit", "python", "admin-ui", "actor", "replay", "typecheck"].map((name) =>
      fakeCheck(name, { delayMs: 25, tracker }),
    );
    await runScheduledChecks(checks, { concurrency: 2, ...quiet });
    expect(tracker.max).toBe(2);
  });

  it("dispatches the pool longest-first", async () => {
    const events: string[] = [];
    const names = ["typecheck", "replay", "actor", "admin-ui", "python", "unit"];
    const checks = names.map((name) => fakeCheck(name, { delayMs: 1, events }));
    await runScheduledChecks(checks, { concurrency: 2, ...quiet });
    const starts = events.filter((e) => e.startsWith("start ")).map((e) => e.slice("start ".length));
    expect(starts.slice(0, 2)).toEqual(["unit", "python"]);
    expect(starts).toEqual(["unit", "python", "admin-ui", "actor", "replay", "typecheck"]);
  });

  it("runs the tail sequentially after the pool barrier", async () => {
    const events: string[] = [];
    const tracker: Tracker = { active: 0, max: 0 };
    const tailTracker: Tracker = { active: 0, max: 0 };
    const checks = [
      fakeCheck("unit", { delayMs: 30, events, tracker }),
      fakeCheck("exam-review", { delayMs: 15, events, tracker: tailTracker }),
      fakeCheck("references", { delayMs: 1, events, tracker: tailTracker }),
      fakeCheck("factory-table", { delayMs: 1, events, tracker: tailTracker }),
    ];
    await runScheduledChecks(checks, { concurrency: 3, ...quiet });
    expect(tracker.max).toBeLessThanOrEqual(3);
    expect(tailTracker.max).toBe(1);
    for (const name of ["exam-review", "references", "factory-table"]) {
      expect(eventIndex(events, `start ${name}`)).toBeGreaterThan(eventIndex(events, "end unit"));
    }
  });

  it("runs a single check exactly once (the --only shape through the scheduler)", async () => {
    const checks = [fakeCheck("mac", { delayMs: 1 })];
    const results = await runScheduledChecks(checks, { concurrency: 2, ...quiet });
    expect(results).toHaveLength(1);
    expect(results[0]?.name).toBe("mac");
    expect(results[0]?.ok).toBe(true);
    expect(exitCodeForResults(results)).toBe(0);
  });

  it("logs start lines and the same PASS/FAIL line shape as the sequential loop", async () => {
    const lines: string[] = [];
    const checks = [fakeCheck("unit", { delayMs: 1 }), fakeCheck("actor", { delayMs: 1, fail: true })];
    await runScheduledChecks(checks, { concurrency: 2, log: (line) => lines.push(line) });
    expect(lines).toContain("spine: start unit");
    expect(lines).toContain("spine: start actor");
    expect(lines.some((line) => /^unit PASS \d+\.\ds$/.test(line))).toBe(true);
    expect(lines.some((line) => /^actor FAIL \d+\.\ds :: Error: boom-actor$/.test(line))).toBe(true);
  });

  it("returns results in canonical input order regardless of completion order", async () => {
    const checks = [
      fakeCheck("build", { delayMs: 25 }),
      fakeCheck("unit", { delayMs: 1, fail: true }),
      fakeCheck("python", { delayMs: 5 }),
      fakeCheck("references", { delayMs: 1 }),
    ];
    const results = await runScheduledChecks(checks, { concurrency: 2, ...quiet });
    expect(results.map((r) => r.name)).toEqual(["build", "unit", "python", "references"]);
    expect(results.map((r) => r.ok)).toEqual([true, false, true, true]);
    expect(results[1]?.error).toContain("boom-unit");
  });
});

describe("exit code and summary", () => {
  const ok = (name: string, durationMs: number): ScheduledResult => ({ name, ok: true, durationMs });
  const bad = (name: string, durationMs: number, error: string): ScheduledResult => ({
    name,
    ok: false,
    durationMs,
    error,
  });

  it("maps any failure to exit code 1 and an all-pass run to 0", () => {
    expect(exitCodeForResults([ok("build", 1000), ok("unit", 2000)])).toBe(0);
    expect(exitCodeForResults([ok("build", 1000), bad("unit", 2000, "boom")])).toBe(1);
    expect(exitCodeForResults([])).toBe(0);
  });

  it("summarises every check in canonical order with total wall time and the failed list", () => {
    const summary = formatSummary(
      [ok("build", 6_000), bad("unit", 452_700, "boom\nsecond line"), ok("references", 800)],
      500_000,
    );
    expect(summary.split("\n")).toEqual([
      "spine summary: total 500.0s passed=2 failed=1",
      "spine summary build PASS 6.0s",
      "spine summary unit FAIL 452.7s :: boom",
      "spine summary references PASS 0.8s",
      "spine summary failed checks: unit",
    ]);
  });

  it("omits the failed list when everything passed", () => {
    const summary = formatSummary([ok("build", 6_000)], 6_000);
    expect(summary).not.toContain("failed checks");
    expect(summary).toContain("passed=1 failed=0");
  });
});
