import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Check, fail, logMode, REPO, runCmd, tailOf } from "../lib.js";
import { passedFilesPerRun } from "../vitest-summary.js";

const PACKAGE = "packages/openclinxr-verification/architecture-rules";

/** Rules the unit check leaves out because they need this package's own test settings. */
export function rulesLeftOutOfUnit(excludes: string): string[] {
  return excludes
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0] ?? "")
    .filter((path) => path.startsWith(`${PACKAGE}/`))
    .map((path) => path.slice(PACKAGE.length + 1));
}

function runRules(files: readonly string[]) {
  return runCmd("pnpm", ["exec", "vitest", "run", "--config", "vitest.arch.config.ts", "--root", ".", ...files], {
    cwd: join(REPO, PACKAGE),
    timeoutMs: 300_000,
  });
}

export const architectureCheck: Check = {
  name: "architecture",
  risk: "The repository's structure rules or its hook and workflow settings change unnoticed.",
  run: async () => {
    const files = rulesLeftOutOfUnit(readFileSync(join(REPO, "tools/spine/unit-excludes.txt"), "utf8"));
    if (files.length === 0) fail("architecture: no rule files listed in tools/spine/unit-excludes.txt; remove this check if the unit check now runs them all");
    logMode("architecture", "full", `the rules read the whole repository; files=${files.length}`);
    const result = await runRules(files);
    if (result.code !== 0) fail(`architecture rules exited ${result.code}\n${tailOf(result.output, 60)}`);
    if (passedFilesPerRun(result.output)[0] !== files.length) fail(`architecture: not every listed rule file ran\n${tailOf(result.output, 20)}`);
  },
  plant: async () => {
    const planted = "src/archunit-tests/spine-plant.test.ts";
    try {
      writeFileSync(join(REPO, PACKAGE, planted), "import { expect, it } from 'vitest';\nit('planted broken rule', () => { expect(1).toBe(2); });\n");
      const result = await runRules([planted]);
      if (result.code === 0) fail("the structure rule settings accepted a broken rule");
      if (!result.output.includes("planted broken rule")) fail(`architecture plant failed for the wrong reason\n${tailOf(result.output, 20)}`);
    } finally {
      rmSync(join(REPO, PACKAGE, planted), { force: true });
    }
  },
};
