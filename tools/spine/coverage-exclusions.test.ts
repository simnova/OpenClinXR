import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { programPath } from "../openclinxr/safety/run-program.js";
import { REPO } from "./lib.js";
import { MEASURED_PYTHON, measuredPythonFor, PYTHON_COVERAGE_REPORT } from "./python-coverage.js";
import { countFilesWithoutData, globToRegExp, newCodeCoverage, parseSonarExclusionPatterns, untestedLinesWithoutData } from "./new-code-coverage.js";

const properties = readFileSync(join(REPO, "sonar-project.properties"), "utf8");
const coverageOnly = properties.split("\n").filter((line) => line.startsWith("sonar.coverage.exclusions=")).join("\n");
const patterns = parseSonarExclusionPatterns(coverageOnly).filter((pattern) => pattern.startsWith("packages/") || pattern.startsWith("apps/"));
const STARTS_A_SERVER = /\b(?:createServer|HTTPServer|TCPServer|FastAPI|Flask)\(|\.listen\(|\buvicorn\.run\(/u;

describe("what Sonar's coverage count leaves out", () => {
  it("names one package's Python or one arena scripts folder per pattern", () => {
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) {
      expect(pattern).toMatch(/^(?:packages\/openclinxr\/[\w-]+\/\*\*\/\*\.py|apps\/arena\/[\w-]+\/[\w-]+\/\*\.(?:py|mjs))$/u);
    }
    expect(parseSonarExclusionPatterns(coverageOnly).filter((pattern) => !patterns.includes(pattern) && !/test|spec/u.test(pattern))).toEqual(["tools/**", "scripts/**"]);
  });

  it("holds no server: code that answers requests stays counted", () => {
    const git = programPath("git") ?? "";
    const matchers = patterns.map(globToRegExp);
    const left = execFileSync(git, ["ls-files", "-co", "--exclude-standard", "--", "apps", "packages"], { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 28 })
      .split("\n")
      .filter((file) => matchers.some((matcher) => matcher.test(file)));
    expect(left.length).toBeGreaterThan(20);
    expect(left.filter((file) => STARTS_A_SERVER.test(readFileSync(join(REPO, file), "utf8")))).toEqual([]);
    expect(STARTS_A_SERVER.test(readFileSync(join(REPO, "apps/arena/api-python-backend/src/api_python_backend/main.py"), "utf8"))).toBe(true);
  });
});

describe("the measured Python servers", () => {
  it("are all of the Python servers under apps and packages", () => {
    const git = programPath("git") ?? "";
    const servers = execFileSync(git, ["ls-files", "-co", "--exclude-standard", "--", "apps/**/*.py", "packages/**/*.py"], { cwd: REPO, encoding: "utf8" })
      .split("\n")
      .filter((file) => file !== "" && !/(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$/u.test(file) && STARTS_A_SERVER.test(readFileSync(join(REPO, file), "utf8")));
    expect(servers).toEqual(["apps/arena/api-python-backend/src/api_python_backend/main.py"]);
    for (const server of servers) expect(MEASURED_PYTHON.some(({ dir }) => server.startsWith(`${dir}/`)), server).toBe(true);
    expect(properties).toContain(`\nsonar.python.coverage.reportPaths=${PYTHON_COVERAGE_REPORT}\n`);
  });

  it("run when their folder changes and on a full run", () => {
    expect(measuredPythonFor(undefined)).toEqual(MEASURED_PYTHON);
    expect(measuredPythonFor(["apps/arena/api-python-backend/src/api_python_backend/main.py"])).toEqual(MEASURED_PYTHON);
    expect(measuredPythonFor(["apps/arena/api-python-backend-old/x.py", "tools/a.py"])).toEqual([]);
  });
});

describe("untestedLinesWithoutData", () => {
  it("counts changed code in Python and plain scripts, without blank lines and comments", () => {
    expect(untestedLinesWithoutData("a/x.py", "import os\n\n# note\nrun()\n)\n", new Set([1, 2, 3, 4, 5]))).toEqual([1, 4]);
    expect(untestedLinesWithoutData("a/x.mjs", "// note\nrun();\nold();\n", new Set([1, 2]))).toEqual([2]);
    expect(untestedLinesWithoutData("a/types.ts", "export type A = 1;\n", new Set([1]))).toEqual([]);
  });

  it("lowers the percentage, and skips a deleted file", () => {
    const changed = new Map([["a/x.py", new Set([1, 2, 3])], ["a/gone.py", new Set([1])], ["a/y.ts", new Set([1])]]);
    const result = newCodeCoverage("SF:a/y.ts\nDA:1,1\nend_of_record\n", changed, []);
    expect(result.percent).toBe(100);
    countFilesWithoutData(result, changed, (file) => (file === "a/x.py" ? "one()\ntwo()\nthree()\n" : undefined));
    expect([result.percent, result.linesToCover]).toEqual([25, 4]);
    expect(result.files.find((file) => file.file === "a/x.py")?.uncoveredLines).toEqual([1, 2, 3]);
  });
});
