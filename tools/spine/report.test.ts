import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  annotationLines,
  buildReport,
  type CheckOutcome,
  emitReport,
  extractFailures,
  extractReportBlocks,
  formatPassLine,
  type PackageRef,
  parseTurboCacheStats,
  REPORT_BEGIN,
  REPORT_END,
} from "./report.js";

/** file:line:col built at runtime so sample diagnostics stay sample data. */
const at = (file: string, line: number, col: number): string => `${file}:${line}:${col}`;

const PACKAGES: PackageRef[] = [
  { name: "@openclinxr/session-state", dir: "packages/openclinxr/session-state" },
  { name: "@openclinxr/shared-schemas", dir: "packages/openclinxr/shared-schemas" },
];

const VITEST_SAMPLE = [
  " FAIL  src/session-state.test.ts > session state > planted wrong scoring result",
  "AssertionError: expected 2 to be 3 // Object.is equality",
  "",
  "- Expected",
  "+ Received",
  "",
  "- 3",
  "+ 2",
  "",
  ` ❯ src/session-state.test.ts:${4}:19`,
  "",
  " FAIL  src/session-state.test.ts > session state > planted timeout",
  "TestTimeoutError: Test timed out in 1000ms.",
  ` ❯ src/session-state.test.ts:${9}:3`,
].join("\n");

const TURBO_VITEST_SAMPLE = VITEST_SAMPLE.split("\n")
  .map((line) => `@openclinxr/session-state:test:unit:${line.length > 0 ? " " : ""}${line}`)
  .join("\n");

const outcome = (overrides: Partial<CheckOutcome>): CheckOutcome => ({
  name: "unit",
  ok: false,
  durationMs: 1234,
  ...overrides,
});

describe("turbo cache stats and pass lines", () => {
  it("parses the Turbo Cached summary, last one wins", () => {
    expect(parseTurboCacheStats(" Tasks:    9 successful, 9 total\nCached:    9 cached, 9 total\n")).toEqual({ cached: 9, total: 9 });
    expect(parseTurboCacheStats("Cached:    1 cached, 4 total\nnoise\nCached:    3 cached, 4 total\n")).toEqual({ cached: 3, total: 4 });
    expect(parseTurboCacheStats("no turbo here")).toBeUndefined();
  });

  it("prints one pass line with cache reuse only when Turbo ran", () => {
    expect(formatPassLine({ name: "build", ok: true, durationMs: 6000, turboCached: 9, turboTotal: 9 })).toBe("build PASS 6.0s turbo-cache 9/9");
    expect(formatPassLine({ name: "licences", ok: true, durationMs: 500 })).toBe("licences PASS 0.5s");
    expect(formatPassLine({ name: "build", ok: true, durationMs: 500, turboCached: 0, turboTotal: 0 })).toBe("build PASS 0.5s");
  });
});

describe("extractFailures: vitest", () => {
  it("names file, test, assertion with expected/received, and location", () => {
    const failures = extractFailures("unit", VITEST_SAMPLE, PACKAGES);
    const first = failures.find((failure) => failure.test?.includes("planted wrong"));
    expect(first?.file).toBe("src/session-state.test.ts");
    expect(first?.line).toBe(4);
    expect(first?.detail).toContain("expected 2 to be 3");
    expect(first?.detail).toContain("expected 3, received 2");
  });

  it("shows the message of a named error such as a missing element", () => {
    const sample = [
      " FAIL  src/panel.test.tsx > panel > shows the digest",
      "TestingLibraryElementError: Unable to find a label with the text of: Digest",
    ].join("\n");
    expect(extractFailures("unit", sample, PACKAGES)[0]?.detail).toContain("Unable to find a label with the text of: Digest");
  });

  it("names the file and message of an error thrown outside every test", () => {
    const sample = [
      "⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯",
      "",
      "Vitest caught 1 unhandled error during the test run.",
      "",
      "⎯⎯⎯⎯⎯ Uncaught Exception ⎯⎯⎯⎯⎯",
      "ReferenceError: window is not defined",
      " ❯ listOnTimeout node:internal/timers:605:17",
      "",
      'This error originated in "src/page.test.tsx" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.',
      "      Tests  11 passed (11)",
      "     Errors  1 error",
    ].join("\n");
    const failures = extractFailures("sonar-coverage", sample, PACKAGES);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.file).toBe("src/page.test.tsx");
    expect(failures[0]?.detail).toBe("outside any test: ReferenceError: window is not defined");
  });

  it("flags a vitest timeout as timed out", () => {
    const failures = extractFailures("unit", VITEST_SAMPLE, PACKAGES);
    const timeout = failures.find((failure) => failure.test?.includes("timeout"));
    expect(timeout?.timedOut).toBe(true);
    expect(timeout?.detail).toContain("Test timed out in 1000ms");
  });

  it("reads Turbo-prefixed vitest output back to the package and a filter reproduce", () => {
    const failures = extractFailures("unit", TURBO_VITEST_SAMPLE, PACKAGES);
    const first = failures.find((failure) => failure.test?.includes("planted wrong"));
    expect(first?.pkg).toBe("@openclinxr/session-state");
    expect(first?.file).toBe("packages/openclinxr/session-state/src/session-state.test.ts");
    expect(first?.reproduce).toBe("pnpm --filter @openclinxr/session-state run test:unit");
  });

  it("merges the same test seen in a name summary and in a full block", () => {
    const bare = [" FAIL  src/x.test.ts > suite > dup test", "AssertionError: expected 1 to be 2"].join("\n");
    const full = [
      " FAIL  src/x.test.ts > suite > dup test",
      "AssertionError: expected 1 to be 2",
      `- Expected`,
      `+ Received`,
      `- 2`,
      `+ 1`,
      ` ❯ src/x.test.ts:${7}:5`,
    ].join("\n");
    const failures = extractFailures("unit", `${bare}\nfailed packages output:\n${full}`, []);
    const dups = failures.filter((failure) => failure.test?.includes("dup test"));
    expect(dups).toHaveLength(1);
    expect(dups[0]?.line).toBe(7);
    expect(dups[0]?.detail).toContain("expected 2, received 1");
  });

  it("gives a vitest reproduce with the test name when no package is known", () => {
    const failures = extractFailures("unit", VITEST_SAMPLE, []);
    const first = failures.find((failure) => failure.test?.includes("planted wrong"));
    expect(first?.reproduce).toContain("pnpm exec vitest run src/session-state.test.ts -t ");
  });
});

describe("extractFailures: tsc, python, lint diagnostics", () => {
  it("parses Turbo-prefixed tsc errors to repo files", () => {
    const text = [
      `@openclinxr/session-state:typecheck: src/bad-type.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.`,
      `@openclinxr/session-state:typecheck: src/bad-type.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.`,
    ].join("\n");
    const failures = extractFailures("typecheck", text, PACKAGES);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.file).toBe("packages/openclinxr/session-state/src/bad-type.ts");
    expect(failures[0]?.line).toBe(1);
    expect(failures[0]?.detail).toContain("TS2322");
    expect(failures[0]?.reproduce).toBe("pnpm --filter @openclinxr/session-state run typecheck");
  });

  it("parses python unittest FAIL blocks with file, line, and assertion", () => {
    const text = [
      "tools/spine/planted_refit_test.py exited 1; failing: test_planted_wrong_tuck",
      "FAIL: test_planted_wrong_tuck (__main__.T.test_planted_wrong_tuck)",
      "Traceback (most recent call last):",
      `  File "/home/runner/work/repo/tools/spine/planted_refit_test.py", line 5, in test_planted_wrong_tuck`,
      "AssertionError: 2 != 3",
    ].join("\n");
    const failures = extractFailures("python", text, PACKAGES);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.file).toBe("tools/spine/planted_refit_test.py");
    expect(failures[0]?.line).toBe(5);
    expect(failures[0]?.detail).toContain("AssertionError: 2 != 3");
    expect(failures[0]?.reproduce).toBe("mise exec -- python3 tools/spine/planted_refit_test.py");
  });

  it("parses biome lint headers with the rule message", () => {
    const text = [
      `${at("packages/openclinxr/session-state/src/bad-lint.ts", 2, 3)} lint/suspicious/noDebugger FIXABLE ━━━━━━━━━━`,
      "  ✖ This is an unexpected use of the debugger statement.",
    ].join("\n");
    const failures = extractFailures("lint", text, PACKAGES);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.pkg).toBe("@openclinxr/session-state");
    expect(failures[0]?.line).toBe(2);
    expect(failures[0]?.detail).toContain("lint/suspicious/noDebugger");
    expect(failures[0]?.detail).toContain("unexpected use of the debugger");
    expect(failures[0]?.reproduce).toBe("pnpm --filter @openclinxr/session-state run lint");
  });

  it("parses actionlint diagnostics", () => {
    const text = `${at(".github/workflows/bad.yml", 1, 0)}: could not parse as YAML: did not find expected ',' or ']' [syntax-check]`;
    const failures = extractFailures("workflows", text, PACKAGES);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.file).toBe(".github/workflows/bad.yml");
    expect(failures[0]?.detail).toContain("could not parse as YAML");
    expect(failures[0]?.reproduce).toBe("pnpm spine --only workflows");
  });

  it("says timed out for a command killed by runCmd's timeout", () => {
    const failures = extractFailures("build", "Error: timed out after 2000ms: pnpm packages:build\npartial build output");
    expect(failures).toHaveLength(1);
    expect(failures[0]?.timedOut).toBe(true);
    expect(failures[0]?.detail).toContain("timed out after 2000ms");
  });
});

describe("buildReport", () => {
  it("keeps at most 40 lines however many failures there are, and counts the rest", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      [
        ` FAIL  src/f${i}.test.ts > suite > test number ${i}`,
        `AssertionError: expected ${i} to be ${i + 100}`,
        ` ❯ src/f${i}.test.ts:${i + 1}:5`,
      ].join("\n"),
    ).join("\n");
    const report = buildReport([outcome({ name: "unit", error: many })], { packages: PACKAGES, fullLogLabel: "spine-unit-log-1" });
    expect(report.lines.length).toBeLessThanOrEqual(40);
    expect(report.lines[0]).toContain("unit");
    expect(report.lines[1]).toContain("spine-unit-log-1");
    expect(report.lines.at(-1)).toContain("more failure");
    expect(report.failures).toHaveLength(30);
  });

  it("shows the last 30 lines for a check with no recognised failure, and names every failed check", () => {
    const noise = Array.from({ length: 100 }, (_, i) => `noise line ${i}`).join("\n");
    const report = buildReport(
      [outcome({ name: "mystery", error: `mystery exploded\n${noise}` }), outcome({ name: "other", error: "other exploded" })],
      { fullLogLabel: "spine.log" },
    );
    expect(report.lines.length).toBeLessThanOrEqual(40);
    expect(report.lines[0]).toContain("mystery");
    expect(report.lines[0]).toContain("other");
    expect(report.lines.join("\n")).toContain("noise line 99");
    expect(report.lines.join("\n")).toContain("no recognised test failure");
  });

  it("redacts secret-shaped assignments from fallback lines", () => {
    const report = buildReport([outcome({ name: "mystery", error: "MY_API_KEY=supersecretvalue exploded" })], { fullLogLabel: "spine.log" });
    expect(report.lines.join("\n")).not.toContain("supersecretvalue");
    expect(report.lines.join("\n")).toContain("<redacted>");
  });
});

describe("annotations", () => {
  it("emits at most 10 escaped ::error lines with file and line", () => {
    const failures = extractFailures("unit", VITEST_SAMPLE, PACKAGES);
    const lines = annotationLines(failures);
    expect(lines).toHaveLength(Math.min(10, failures.length));
    expect(lines[0]).toContain("::error file=src/session-state.test.ts");
    expect(lines[0]).toContain("line=4");
    expect(lines[0]).toContain("title=unit");
    const escaped = annotationLines([
      { check: "unit", file: "a,b.ts", line: 1, test: "100% sure: yes, really", detail: "expected 1, got 2", reproduce: "x" },
    ]);
    expect(escaped[0]).toContain("file=a%2Cb.ts");
    expect(escaped[0]).toContain("100%25 sure: yes, really");
  });
});

describe("report block extraction (ci:why)", () => {
  it("finds the marked block inside GitHub-prefixed log lines", () => {
    const log = [
      "spine-unit\tSpine shard unit\t2026-12-29T00:00:00.0000000Z unit PASS 1.0s",
      `spine-unit\tSpine shard unit\t2026-12-29T00:00:01.0000000Z ${REPORT_BEGIN}`,
      "spine-unit\tSpine shard unit\t2026-12-29T00:00:01.0000000Z CI failures: 1 recognised failure(s) in 1 failed check(s): unit",
      `spine-unit\tSpine shard unit\t2026-12-29T00:00:02.0000000Z ${REPORT_END}`,
    ].join("\n");
    const blocks = extractReportBlocks(log);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.[0]).toContain("CI failures:");
  });
});

describe("emitReport", () => {
  it("writes the full log and job summary, prints markers, and gates annotations", () => {
    const dir = mkdtempSync(join(tmpdir(), "spine-report-"));
    const printed: string[] = [];
    const report = emitReport([outcome({ name: "unit", error: VITEST_SAMPLE, fullOutput: "FULL OUTPUT MARKER PLANTED_TOKEN=abc123value" })], {
      packages: PACKAGES,
      logDir: join(dir, "logs"),
      fullLogLabel: "spine-unit-log-1",
      log: (line) => printed.push(line),
      annotations: true,
      summaryFile: join(dir, "summary.md"),
    });
    expect(printed[0]).toBe(REPORT_BEGIN);
    expect(printed.at(-1)).toContain("::error");
    expect(printed[printed.indexOf(REPORT_END) - 1]).toContain("run:");
    expect(readFileSync(join(dir, "logs", "spine.log"), "utf8")).toContain("FULL OUTPUT MARKER");
    expect(readFileSync(join(dir, "logs", "spine.log"), "utf8")).not.toContain("abc123value");
    expect(readFileSync(join(dir, "summary.md"), "utf8")).toContain("CI failures:");
    expect(report.lines[1]).toContain("spine-unit-log-1");
  });

  it("prints no annotations when gated off (local run)", () => {
    const printed: string[] = [];
    emitReport([outcome({ name: "unit", error: VITEST_SAMPLE })], {
      packages: PACKAGES,
      log: (line) => printed.push(line),
      annotations: false,
      summaryFile: false,
    });
    expect(printed.some((line) => line.startsWith("::error"))).toBe(false);
  });
});
