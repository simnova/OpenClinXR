import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path, { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Runs the MiniMax H3 station's Python unittest suite (tools/.../minimax-h3/tests, including
 * test_architecture.py rules A1-A7) so the package's turbo `test` task gates it. Before this only a
 * manual `python3 -m unittest discover -s tests` ran it. Same mise spawn as teeth-swap/python-suites.test.ts.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
// src -> minimax-skin -> stations -> openclinxr -> packages -> repo root
const REPO_ROOT = path.resolve(HERE, "../../../../..");
const STATION = path.join(REPO_ROOT, "tools/openclinxr/asset-pipeline/skin/minimax-h3");
// 30 tests at aa33bc155; a discovery that finds fewer (or none) must not pass as OK.
const MIN_TESTS = 30;

describe("minimax-h3 python suite", () => {
  it("every station unittest passes", () => {
    if (!existsSync(path.join(REPO_ROOT, "mise.toml")) || !existsSync(path.join(STATION, "tests"))) {
      throw new Error(`minimax-h3 suite: derived paths missing: ${REPO_ROOT}, ${STATION}/tests`);
    }
    const proc = spawnSync("mise", ["exec", "--", "python3", "-m", "unittest", "discover", "-s", "tests"], {
      cwd: STATION, // `python -m` puts cwd on sys.path, so `from lib import ...` resolves like a manual run
      encoding: "utf8",
      env: { ...process.env, MISE_EXEC_AUTO_INSTALL: "false" },
      timeout: 180_000,
    });
    const tail = `${proc.stdout ?? ""}${proc.stderr ?? ""}`.slice(-3000);
    expect(proc.status, tail).toBe(0);
    const ran = Number(/Ran (\d+) tests?/.exec(tail)?.[1] ?? 0);
    expect(ran, tail).toBeGreaterThanOrEqual(MIN_TESTS);
  }, 200_000);
});
