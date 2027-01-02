import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COVERAGE_RESULTS_DIR,
  coverageResultName,
  coverageWorkers,
  dropOtherCoverageResults,
  inPool,
  keepCoverageResult,
  readCoverageResult,
  unitTestFingerprints,
} from "./coverage-results.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("kept coverage reports", () => {
  it("reads each package's unit test fingerprint and leaves other tasks out", () => {
    const dryRun = `> a line pnpm may print first\n${JSON.stringify({
      tasks: [
        { task: "build", directory: "packages/a", hash: "1" },
        { task: "test:unit", directory: "packages/a", hash: "2" },
        { task: "test:unit", directory: "packages/b", hash: "3" },
      ],
    })}`;
    expect([...unitTestFingerprints(dryRun)]).toEqual([["packages/a", "2"], ["packages/b", "3"]]);
  });

  it("names a new report when the package, its fingerprint or the way of measuring changes", () => {
    const names = [
      coverageResultName("packages/a", "2", ["config", "v24"]),
      coverageResultName("packages/a", "3", ["config", "v24"]),
      coverageResultName("packages/a", "2", ["other config", "v24"]),
      coverageResultName("packages/b", "2", ["config", "v24"]),
    ];
    expect(new Set(names).size).toBe(4);
    expect(coverageResultName("packages/a", "2", ["config", "v24"])).toBe(names[0]);
  });

  it("returns a kept report, including an empty one, and drops those a full run did not use", () => {
    const folder = mkdtempSync(join(tmpdir(), "coverage-results-"));
    try {
      expect(readCoverageResult("a.info", folder)).toBeUndefined();
      keepCoverageResult("a.info", "SF:src/a.ts\n", folder);
      keepCoverageResult("empty.info", "", folder);
      keepCoverageResult("old.info", "SF:src/old.ts\n", folder);
      expect(readCoverageResult("a.info", folder)).toBe("SF:src/a.ts\n");
      expect(readCoverageResult("empty.info", folder)).toBe("");
      dropOtherCoverageResults(new Set(["a.info", "empty.info"]), folder);
      expect(readdirSync(folder).sort((a, b) => a.localeCompare(b))).toEqual(["a.info", "empty.info"]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("runs no more than the allowed number at once and keeps the order", async () => {
    let running = 0;
    let most = 0;
    const results = await inPool([3, 1, 2, 1], 2, async (turns) => {
      running += 1;
      most = Math.max(most, running);
      for (let turn = 0; turn < turns; turn++) await Promise.resolve();
      running -= 1;
      return turns * 10;
    });
    expect(results).toEqual([30, 10, 20, 10]);
    expect(most).toBe(2);
  });

  it("gives each package half the processors unless a limit is set", () => {
    expect(coverageWorkers(4, "")).toBe("2");
    expect(coverageWorkers(1, "")).toBe("1");
    expect(coverageWorkers(10, "3")).toBe("3");
  });

  it("is carried between main's runs by the Sonar workflow, and saved only from main", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/sonar.yml"), "utf8");
    expect(workflow.split(`path: ${COVERAGE_RESULTS_DIR}`)).toHaveLength(3);
    const save = workflow.slice(workflow.indexOf("- name: Save coverage results cache"));
    expect(save).toContain("github.event_name == 'push' && github.ref == 'refs/heads/main'");
  });
});
