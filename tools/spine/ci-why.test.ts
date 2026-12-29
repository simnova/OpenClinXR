import { describe, expect, it } from "vitest";
import { type CiRun, failedCheckLines, formatRunReport, judgeRuns } from "./ci-why.js";
import { REPORT_BEGIN, REPORT_END } from "./report.js";

const run = (overrides: Partial<CiRun>): CiRun => ({
  databaseId: 42,
  conclusion: "failure",
  status: "completed",
  headBranch: "claude/reach-cidense",
  headSha: "abc123def456",
  ...overrides,
});

describe("judgeRuns", () => {
  const ci = run({ databaseId: 1, workflowName: "CI", conclusion: "failure" });
  const codeql = run({ databaseId: 2, workflowName: "CodeQL", conclusion: "success" });
  const running = run({ databaseId: 3, workflowName: "CI", status: "in_progress", conclusion: "" });

  it("one failed workflow fails the commit, even when a newer one passed", () => {
    expect(judgeRuns([codeql, ci])).toMatchObject({ state: "failed", run: { databaseId: 1 }, names: ["CI"] });
    const both = judgeRuns([run({ databaseId: 4, workflowName: "Deploy Pages", conclusion: "cancelled" }), ci]);
    expect(both).toMatchObject({ state: "failed", run: { databaseId: 1 }, names: ["Deploy Pages", "CI"] });
  });

  it("a run in progress is neither a failure nor a pass", () => {
    expect(judgeRuns([running, codeql])).toMatchObject({ state: "running", names: ["CI"] });
  });

  it("a newer run of the same workflow replaces the older one", () => {
    expect(judgeRuns([run({ databaseId: 5, workflowName: "CI", conclusion: "success" }), codeql, ci]))
      .toMatchObject({ state: "passed", names: ["CI", "CodeQL"] });
  });

  it("judges the requested commit, else the newest one with runs", () => {
    const other = run({ databaseId: 6, workflowName: "CI", conclusion: "success", headSha: "other" });
    expect(judgeRuns([other, ci], { headSha: "abc123def456" })?.run.databaseId).toBe(1);
    expect(judgeRuns([other, ci], { headSha: "never-pushed" })?.run.databaseId).toBe(6);
    expect(judgeRuns([])).toBeUndefined();
  });
});

describe("formatRunReport", () => {
  it("prints the marked report block from the log, capped at 40 lines", () => {
    const body = Array.from({ length: 60 }, (_, i) => `report line ${i}`);
    const log = [`job\tstep\t2026-12-29T00:00:00.0000000Z ${REPORT_BEGIN}`, ...body.map((line) => `job\tstep\t2026-12-29T00:00:00.0000000Z ${line}`), `job\tstep\t2026-12-29T00:00:00.0000000Z ${REPORT_END}`].join("\n");
    const lines = formatRunReport(run({}), log);
    expect(lines.length).toBeLessThanOrEqual(40);
    expect(lines[0]).toContain("run 42 failure");
    expect(lines[1]).toBe("report line 0");
    expect(lines.at(-1)).toContain("more report line");
  });

  it("falls back to recognised failures in an old log without a block", () => {
    const log = [
      ` FAIL  src/x.test.ts > suite > planted bad`,
      "AssertionError: expected 1 to be 2",
      ` ❯ src/x.test.ts:${3}:5`,
    ].join("\n");
    const lines = formatRunReport(run({}), log);
    expect(lines.length).toBeLessThanOrEqual(40);
    expect(lines.join("\n")).toContain("planted bad");
    expect(lines.join("\n")).toContain("run:");
  });

  it("names the failed checks and shows the tail when nothing is recognised", () => {
    const log = ["unit FAIL 3.0s :: Error: unit turbo test:unit failed (exit=1)", ...Array.from({ length: 50 }, (_, i) => `tail ${i}`)].join("\n");
    expect(failedCheckLines(log)).toEqual(["unit FAIL :: Error: unit turbo test:unit failed (exit=1)"]);
    const lines = formatRunReport(run({}), log);
    expect(lines.length).toBeLessThanOrEqual(40);
    expect(lines.join("\n")).toContain("failed checks: unit");
    expect(lines.join("\n")).toContain("tail 49");
  });

  it("says timed out when the log says so", () => {
    const lines = formatRunReport(run({}), "Error: timed out after 900000ms: pnpm spine\npartial output");
    expect(lines.join("\n")).toContain("timed out");
  });
});
