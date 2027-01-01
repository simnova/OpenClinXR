import { describe, expect, it } from "vitest";
import {
  checksForList,
  checksForShard,
  DEDICATED_WORKFLOW_CHECKS,
  describeSpineSchedule,
  detectedCpuCount,
  exitCodeForResults,
  formatSummary,
  parseSpineConcurrency,
  partitionByPhase,
  phaseForCheck,
  planPoolSteps,
  type RunnableCheck,
  runScheduledChecks,
  type ScheduledResult,
  SPINE_SHARDS,
  useParallelScheduler,
  withBuildIfNeeded,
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

/** Simulated >4-CPU machine: the pre-existing pool behaviour, whatever host runs the test. */
const quiet = { log: () => undefined, cpuCount: 16 };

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
    for (const name of ["build", "licences", "audit", "site", "pages", "workflows", "assets"]) expect(phaseForCheck(name), name).toBe("pre");
    for (const name of ["unit", "python", "admin-ui", "actor", "replay", "typecheck"]) expect(phaseForCheck(name), name).toBe("pool");
    for (const name of ["exam-review", "factory-table", "references", "hosted-api", "mac", "unknown-check"]) {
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

describe("CPU-aware pool planning", () => {
  const ALL_POOL = ["unit", "python", "admin-ui", "actor", "replay", "typecheck"];

  it("on <=4 CPUs: unit alone, python alone, then admin-ui overlapped with the actor->typecheck->replay lane", () => {
    const expected = [
      { kind: "alone", name: "unit" },
      { kind: "alone", name: "python" },
      { kind: "overlap", lanes: [["admin-ui"], ["actor", "typecheck", "replay"]] },
    ];
    for (const cpus of [1, 2, 4]) expect(planPoolSteps(ALL_POOL, cpus), `cpus=${cpus}`).toEqual(expected);
  });

  it("on >4 CPUs: the current pool of longest-first queue untouched", () => {
    const shuffled = ["typecheck", "replay", "actor", "admin-ui", "python", "unit"];
    for (const cpus of [5, 8, 16]) {
      expect(planPoolSteps(shuffled, cpus), `cpus=${cpus}`).toEqual([{ kind: "queue", names: ALL_POOL }]);
    }
  });

  it("keeps subsets working: absent (skipped) checks are simply absent from every step", () => {
    expect(planPoolSteps(["python", "typecheck"], 4)).toEqual([
      { kind: "alone", name: "python" },
      { kind: "overlap", lanes: [["typecheck"]] },
    ]);
    expect(planPoolSteps(["actor"], 4)).toEqual([{ kind: "overlap", lanes: [["actor"]] }]);
    expect(planPoolSteps(["unit"], 4)).toEqual([{ kind: "alone", name: "unit" }]);
    expect(planPoolSteps([], 4)).toEqual([]);
    expect(planPoolSteps([], 16)).toEqual([]);
    expect(planPoolSteps(["replay"], 16)).toEqual([{ kind: "queue", names: ["replay"] }]);
  });

  it("describes the detected CPU count and the schedule it selects", () => {
    expect(describeSpineSchedule(4, 2)).toContain("cpus=4 schedule=low-cpu<=4");
    expect(describeSpineSchedule(4, 2)).toContain("unit alone -> python alone -> admin-ui || actor->typecheck->replay");
    expect(describeSpineSchedule(16, 2)).toContain("cpus=16 schedule=parallel>4");
    expect(describeSpineSchedule(16, 1)).toContain("schedule=sequential");
    expect(describeSpineSchedule(4, 2, 1)).toContain("schedule=sequential");
  });

  it("detects a usable CPU count on this host", () => {
    const cpus = detectedCpuCount();
    expect(Number.isInteger(cpus)).toBe(true);
    expect(cpus).toBeGreaterThanOrEqual(1);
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
    await runScheduledChecks(checks, { concurrency: 2, cpuCount: 16, log: (text) => lines.push(text) });
    expect(lines).toContain("spine: start unit");
    expect(lines).toContain("spine: start actor");
    expect(lines.some((line) => /^unit PASS \d+\.\ds$/.test(line))).toBe(true);
    expect(lines.some((line) => /^actor FAIL \d+\.\ds :: Error: boom-actor$/.test(line))).toBe(true);
  });

  it("on <=4 CPUs unit and python never overlap anything, and admin-ui overlaps the actor lane", async () => {
    const events: string[] = [];
    const checks = [
      fakeCheck("build", { delayMs: 1, events }),
      fakeCheck("unit", { delayMs: 30, events }),
      fakeCheck("python", { delayMs: 30, events }),
      fakeCheck("admin-ui", { delayMs: 120, events }),
      fakeCheck("actor", { delayMs: 50, events }),
      fakeCheck("typecheck", { delayMs: 20, events }),
      fakeCheck("replay", { delayMs: 5, events }),
      fakeCheck("references", { delayMs: 1, events }),
    ];
    const results = await runScheduledChecks(checks, { ...quiet, concurrency: 2, cpuCount: 4 });
    // unit alone, then python alone: neither overlaps the other or anything else.
    expect(eventIndex(events, "end unit")).toBeLessThan(eventIndex(events, "start python"));
    expect(eventIndex(events, "end python")).toBeLessThan(eventIndex(events, "start admin-ui"));
    expect(eventIndex(events, "end python")).toBeLessThan(eventIndex(events, "start actor"));
    // admin-ui overlaps the lane; the lane itself stays sequential.
    expect(eventIndex(events, "start actor")).toBeLessThan(eventIndex(events, "end admin-ui"));
    expect(eventIndex(events, "start admin-ui")).toBeLessThan(eventIndex(events, "end actor"));
    expect(eventIndex(events, "end actor")).toBeLessThan(eventIndex(events, "start typecheck"));
    expect(eventIndex(events, "end typecheck")).toBeLessThan(eventIndex(events, "start replay"));
    // The tail still waits for the whole pool.
    expect(eventIndex(events, "start references")).toBeGreaterThan(eventIndex(events, "end admin-ui"));
    expect(eventIndex(events, "start references")).toBeGreaterThan(eventIndex(events, "end replay"));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(exitCodeForResults(results)).toBe(0);
  });

  it("on <=4 CPUs a failing unit neither skips python nor the admin-ui/lane wave", async () => {
    const events: string[] = [];
    const checks = [
      fakeCheck("unit", { delayMs: 5, fail: true, events }),
      fakeCheck("python", { delayMs: 5, fail: true, events }),
      fakeCheck("admin-ui", { delayMs: 5, events }),
      fakeCheck("actor", { delayMs: 5, events }),
      fakeCheck("references", { delayMs: 1, events }),
    ];
    const results = await runScheduledChecks(checks, { ...quiet, concurrency: 3, cpuCount: 2 });
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ["unit", false],
      ["python", false],
      ["admin-ui", true],
      ["actor", true],
      ["references", true],
    ]);
    expect(exitCodeForResults(results)).toBe(1);
    expect(eventIndex(events, "start references")).toBeGreaterThan(eventIndex(events, "end unit"));
  });

  it("on <=4 CPUs with admin-ui absent the actor lane still runs sequentially", async () => {
    const events: string[] = [];
    const checks = [
      fakeCheck("actor", { delayMs: 20, events }),
      fakeCheck("typecheck", { delayMs: 5, events }),
      fakeCheck("replay", { delayMs: 5, events }),
    ];
    await runScheduledChecks(checks, { ...quiet, concurrency: 2, cpuCount: 4 });
    expect(eventIndex(events, "end actor")).toBeLessThan(eventIndex(events, "start typecheck"));
    expect(eventIndex(events, "end typecheck")).toBeLessThan(eventIndex(events, "start replay"));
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

describe("CI shards (--shard / --checks)", () => {
  const CANONICAL = [
    "build",
    "typecheck",
    "unit",
    "admin-ui",
    "python",
    "exam-review",
    "actor",
    "replay",
    "licences",
    "audit",
    "snyk",
    "factory-table",
    "site",
    "pages",
    "references",
    "tool-safety",
    "hygiene",
    "assets",
    "architecture",
    "integration",
    "hosted-api",
    "workflows",
    "golden-path",
  ];

  it("pins the unit shard to build, typecheck and unit in canonical order", () => {
    expect(checksForShard("unit")).toEqual(["build", "typecheck", "unit"]);
    expect(checksForShard(" unit ")).toEqual(["build", "typecheck", "unit"]);
  });

  it("pins the suite shard to build plus the CI-shard checks in canonical order (audit included)", () => {
    expect(checksForShard("suite")).toEqual([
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
    ]);
  });

  it("the two shards plus the dedicated-workflow checks cover every canonical check exactly once, apart from build in both shards", () => {
    const unit = SPINE_SHARDS["unit"] ?? [];
    const suite = SPINE_SHARDS["suite"] ?? [];
    expect(DEDICATED_WORKFLOW_CHECKS).toEqual(["hosted-api", "pages", "workflows", "snyk", "golden-path"]);
    expect([...new Set([...unit, ...suite, ...DEDICATED_WORKFLOW_CHECKS])].sort()).toEqual([...CANONICAL].sort());
    expect(unit.filter((name) => suite.includes(name))).toEqual(["build"]);
    for (const name of [...unit, ...suite, ...DEDICATED_WORKFLOW_CHECKS]) expect(CANONICAL, name).toContain(name);
  });

  it("rejects unknown or empty shards so run.ts fails closed with usage", () => {
    expect(checksForShard("bogus")).toBeUndefined();
    expect(checksForShard("")).toBeUndefined();
    expect(checksForShard("UNIT")).toBeUndefined();
  });

  it("--checks returns canonical order, trimmed and de-duplicated", () => {
    expect(checksForList("site, licences,site", CANONICAL)).toEqual(["licences", "site"]);
    expect(checksForList("unit", CANONICAL)).toEqual(["unit"]);
    expect(checksForList(" assets , build ", CANONICAL)).toEqual(["build", "assets"]);
  });

  it("--checks fails closed on unknown names and empty lists", () => {
    expect(checksForList("bogus", CANONICAL)).toBeUndefined();
    expect(checksForList("site,bogus", CANONICAL)).toBeUndefined();
    expect(checksForList("mac", CANONICAL)).toBeUndefined();
    expect(checksForList("", CANONICAL)).toBeUndefined();
    expect(checksForList(" , ", CANONICAL)).toBeUndefined();
  });

  it("prepends build only when a dist-reading check is selected without it", () => {
    expect(withBuildIfNeeded(["admin-ui"])).toEqual(["build", "admin-ui"]);
    expect(withBuildIfNeeded(["actor", "replay"])).toEqual(["build", "actor", "replay"]);
    expect(withBuildIfNeeded(["build", "actor"])).toEqual(["build", "actor"]);
    expect(withBuildIfNeeded(["unit"])).toEqual(["unit"]);
    expect(withBuildIfNeeded(["licences", "site"])).toEqual(["licences", "site"]);
    expect(withBuildIfNeeded([])).toEqual([]);
    // Both CI shards already build first, so prepending never changes them.
    expect(withBuildIfNeeded(checksForShard("unit") ?? [])).toEqual(["build", "typecheck", "unit"]);
    expect(withBuildIfNeeded(checksForShard("suite") ?? [])[0]).toBe("build");
  });
});

describe("a report-only check", () => {
  const reporting: RunnableCheck = { ...fakeCheck("golden-path", { fail: true }), reportOnlyUntil: "phase 3" };

  it("shows its failure, blocks nothing and is not counted as passed", async () => {
    const lines: string[] = [];
    const results = await runScheduledChecks([fakeCheck("build"), reporting], { ...quiet, concurrency: 2, log: (text) => lines.push(text) });
    expect(exitCodeForResults(results)).toBe(0);
    const line = lines.find((entry) => entry.startsWith("golden-path "));
    expect(line).toMatch(/^golden-path REPORTED .*boom-golden-path[\s\S]*blocks nothing until phase 3/);
    const summary = formatSummary(results, 1000);
    expect(summary).toContain("passed=1 failed=0 reported=1");
    expect(summary).toMatch(/spine summary golden-path REPORTED .*boom-golden-path/);
  });

  it("leaves another check's failure blocking", async () => {
    const results = await runScheduledChecks([reporting, fakeCheck("unit", { fail: true })], { ...quiet, concurrency: 2 });
    expect(exitCodeForResults(results)).toBe(1);
    expect(formatSummary(results, 1000)).toContain("failed checks: unit");
  });

  it("is a plain pass when nothing is wrong", async () => {
    const results = await runScheduledChecks([{ ...fakeCheck("golden-path"), reportOnlyUntil: "phase 3" }], { ...quiet, concurrency: 2 });
    expect(formatSummary(results, 1000)).toContain("golden-path PASS");
  });
});
