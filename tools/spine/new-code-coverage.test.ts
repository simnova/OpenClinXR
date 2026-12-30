import { describe, expect, it } from "vitest";
import {
  NEW_CODE_COVERAGE_MINIMUM_PERCENT,
  newCodeCoverage,
  parseChangedLines,
  parseSonarExclusionPatterns,
} from "./new-code-coverage.js";

function lcovRecord(file: string, lines: [number, number][], branches: [number, number, string][] = []): string {
  const da = lines.map(([number, hits]) => `DA:${number},${hits}`).join("\n");
  const brda = branches.map(([number, index, taken]) => `BRDA:${number},0,${index},${taken}`).join("\n");
  return [`SF:${file}`, da, brda, "end_of_record"].filter((part) => part.length > 0).join("\n");
}

describe("newCodeCoverage percent", () => {
  it("counts covered lines plus covered branch conditions over lines plus conditions to cover, changed lines only", () => {
    const lcov = [
      lcovRecord(
        "packages/a/src/panel.tsx",
        [
          [10, 1],
          [11, 1],
          [12, 1],
          [13, 1],
          [14, 1],
          [15, 1],
          [99, 0],
        ],
        [
          [10, 0, "1"],
          [10, 1, "1"],
          [11, 0, "1"],
          [11, 1, "1"],
          [12, 0, "1"],
          [12, 1, "1"],
          [13, 0, "1"],
          [13, 1, "-"],
          [14, 0, "0"],
          [14, 1, "-"],
          [15, 0, "-"],
          [15, 1, "0"],
        ],
      ),
      lcovRecord(
        "packages/a/src/jobs.ts",
        [
          [20, 1],
          [21, 1],
        ],
        [
          [20, 0, "3"],
          [20, 1, "0"],
          [21, 0, "-"],
          [21, 1, "2"],
        ],
      ),
    ].join("\n");
    const changed = new Map([
      ["packages/a/src/panel.tsx", new Set([10, 11, 12, 13, 14, 15])],
      ["packages/a/src/jobs.ts", new Set([20, 21])],
    ]);
    const result = newCodeCoverage(lcov, changed, []);
    expect(result.linesToCover).toBe(8);
    expect(result.coveredLines).toBe(8);
    expect(result.branchesToCover).toBe(16);
    expect(result.coveredBranches).toBe(9);
    expect(result.percent).toBeCloseTo(70.8333333, 6);
    expect(NEW_CODE_COVERAGE_MINIMUM_PERCENT).toBe(80);
    const panel = result.files.find((file) => file.file.endsWith("panel.tsx"));
    const jobs = result.files.find((file) => file.file.endsWith("jobs.ts"));
    expect(panel?.uncoveredLines).toEqual([]);
    expect(panel?.uncoveredBranchLines).toEqual([13, 14, 15]);
    expect(panel?.branchesToCover).toBe(12);
    expect(jobs?.uncoveredBranchLines).toEqual([20, 21]);
    expect(jobs?.branchesToCover).toBe(4);
  });

  it("does not count a changed line to cover unless the record names it, and lists uncovered lines sorted", () => {
    const lcov = lcovRecord("packages/a/src/x.ts", [
      [3, 0],
      [1, 2],
      [2, 0],
    ]);
    const changed = new Map([["packages/a/src/x.ts", new Set([1, 2, 3, 4, 5])]]);
    const result = newCodeCoverage(lcov, changed, []);
    expect(result.linesToCover).toBe(3);
    expect(result.coveredLines).toBe(1);
    expect(result.percent).toBeCloseTo(33.3333333, 6);
    expect(result.files[0]?.uncoveredLines).toEqual([2, 3]);
  });

  it("counts a branch-only line to cover, covered when any branch on it was taken", () => {
    const lcov = lcovRecord(
      "packages/a/src/x.ts",
      [[1, 1]],
      [
        [2, 0, "0"],
        [2, 1, "3"],
        [3, 0, "-"],
      ],
    );
    const changed = new Map([["packages/a/src/x.ts", new Set([1, 2, 3])]]);
    const result = newCodeCoverage(lcov, changed, []);
    expect(result.linesToCover).toBe(3);
    expect(result.coveredLines).toBe(2);
    expect(result.branchesToCover).toBe(3);
    expect(result.coveredBranches).toBe(1);
    expect(result.files[0]?.uncoveredLines).toEqual([3]);
    expect(result.files[0]?.uncoveredBranchLines).toEqual([2, 3]);
  });

  it("merges duplicate records: covered if any record covers, counted once", () => {
    const lcov = [
      lcovRecord(
        "packages/a/src/x.ts",
        [
          [1, 0],
          [2, 1],
        ],
        [
          [1, 0, "-"],
          [2, 0, "0"],
        ],
      ),
      lcovRecord(
        "packages/a/src/x.ts",
        [
          [1, 5],
          [2, 0],
        ],
        [
          [1, 0, "4"],
          [2, 0, "1"],
        ],
      ),
    ].join("\n");
    const changed = new Map([["packages/a/src/x.ts", new Set([1, 2])]]);
    const result = newCodeCoverage(lcov, changed, []);
    expect(result.linesToCover).toBe(2);
    expect(result.branchesToCover).toBe(2);
    expect(result.coveredLines).toBe(2);
    expect(result.coveredBranches).toBe(2);
    expect(result.percent).toBe(100);
    expect(result.files[0]?.uncoveredLines).toEqual([]);
    expect(result.files[0]?.uncoveredBranchLines).toEqual([]);
  });

  it("ignores branches on unchanged lines and treats dash and zero as uncovered conditions", () => {
    const lcov = lcovRecord(
      "packages/a/src/x.ts",
      [
        [1, 1],
        [2, 1],
      ],
      [
        [1, 0, "-"],
        [1, 1, "0"],
        [1, 2, "7"],
        [2, 0, "-"],
      ],
    );
    const changed = new Map([["packages/a/src/x.ts", new Set([1])]]);
    const result = newCodeCoverage(lcov, changed, []);
    expect(result.branchesToCover).toBe(3);
    expect(result.coveredBranches).toBe(1);
    expect(result.files[0]?.uncoveredBranchLines).toEqual([1]);
  });

  it("matches a record whose SF path carries a prefix before the repo-relative path", () => {
    const lcov = lcovRecord("/some/workspace/packages/a/src/x.ts", [[1, 1]]);
    const changed = new Map([["packages/a/src/x.ts", new Set([1])]]);
    const result = newCodeCoverage(lcov, changed, []);
    expect(result.linesToCover).toBe(1);
    expect(result.percent).toBe(100);
  });

  it("returns a null percent with no coverable new lines", () => {
    const lcov = lcovRecord("packages/a/src/x.ts", [[9, 0]], [[9, 0, "-"]]);
    const changed = new Map([["packages/a/src/x.ts", new Set([1, 2])]]);
    const result = newCodeCoverage(lcov, changed, []);
    expect(result.percent).toBeNull();
    expect(result.linesToCover).toBe(0);
    expect(result.branchesToCover).toBe(0);
    expect(result.files).toEqual([]);
    expect(result.filesWithoutCoverageData).toEqual([]);
  });

  it("reports a changed file with no lcov record without counting it", () => {
    const result = newCodeCoverage("", new Map([["packages/a/src/x.ts", new Set([1])]]), []);
    expect(result.percent).toBeNull();
    expect(result.filesWithoutCoverageData).toEqual(["packages/a/src/x.ts"]);
  });
});

describe("exclusions", () => {
  it("reads both exclusion keys from sonar-project.properties text and skips comments and other keys", () => {
    const text = [
      "# sonar.coverage.exclusions=commented/out.ts",
      "sonar.projectKey=example",
      "sonar.exclusions=**/node_modules/**, **/*.generated.ts",
      "sonar.coverage.exclusions=**/*.test.ts,tools/**",
      "sonar.other=tools/**",
    ].join("\n");
    expect(parseSonarExclusionPatterns(text)).toEqual(["**/node_modules/**", "**/*.generated.ts", "**/*.test.ts", "tools/**"]);
  });

  it("leaves out files matching the exclusion patterns", () => {
    const files = [
      "tools/spine/run.ts",
      "packages/a/src/x.test.ts",
      "packages/a/src/x.generated.ts",
      "packages/a/tests/x.ts",
      "packages/a/src/x.ts",
    ];
    const lcov = files.map((file) => lcovRecord(file, [[1, 0]])).join("\n");
    const changed = new Map(files.map((file) => [file, new Set([1])] as const));
    const result = newCodeCoverage(lcov, changed, ["tools/**", "**/*.test.ts", "**/*.generated.ts", "**/tests/**"]);
    expect(result.files.map((file) => file.file)).toEqual(["packages/a/src/x.ts"]);
    expect(result.linesToCover).toBe(1);
    expect(result.filesWithoutCoverageData).toEqual([]);
  });

  it("matches a test pattern at the repository root as well as in a folder", () => {
    const lcov = [lcovRecord("x.test.ts", [[1, 0]]), lcovRecord("src/y.test.ts", [[1, 0]])].join("\n");
    const changed = new Map([
      ["x.test.ts", new Set([1])],
      ["src/y.test.ts", new Set([1])],
    ]);
    const result = newCodeCoverage(lcov, changed, ["**/*.test.ts"]);
    expect(result.percent).toBeNull();
    expect(result.files).toEqual([]);
  });
});

describe("parseChangedLines", () => {
  it("reads new-side hunk ranges, an omitted count as one, and a zero count as none", () => {
    const diff = [
      "diff --git a/packages/a/src/x.ts b/packages/a/src/x.ts",
      "--- a/packages/a/src/x.ts",
      "+++ b/packages/a/src/x.ts",
      "@@ -10,0 +11,2 @@ export function x() {",
      "+const a = 1;",
      "+const b = 2;",
      "@@ -20,3 +22 @@ export function y() {",
      "+const c = 3;",
      "@@ -30,2 +30,0 @@ export function z() {",
      "-const gone = 4;",
      "diff --git a/packages/a/src/gone.ts b/packages/a/src/gone.ts",
      "--- a/packages/a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-const gone = 5;",
    ].join("\n");
    const changed = parseChangedLines(diff);
    expect([...(changed.get("packages/a/src/x.ts") ?? [])].sort((a, b) => a - b)).toEqual([11, 12, 22]);
    expect(changed.has("packages/a/src/gone.ts")).toBe(false);
  });

  it("reads every line of a new file", () => {
    const diff = ["diff --git a/packages/a/src/new.ts b/packages/a/src/new.ts", "new file mode 100644", "--- /dev/null", "+++ b/packages/a/src/new.ts", "@@ -0,0 +1,3 @@", "+a", "+b", "+c"].join(
      "\n",
    );
    expect([...(parseChangedLines(diff).get("packages/a/src/new.ts") ?? [])]).toEqual([1, 2, 3]);
  });
});
