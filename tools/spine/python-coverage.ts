import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { programPath } from "../openclinxr/safety/run-program.js";
import { fail, REPO, runCmd, tailOf } from "./lib.js";

/**
 * Python servers Sonar gets coverage for. Each folder holds a pyproject.toml with
 * `[tool.coverage.run]` and the one test file that drives the server's own routes.
 */
export const MEASURED_PYTHON: readonly { dir: string; test: string }[] = [
  { dir: "apps/arena/api-python-backend", test: "apps/arena/api-python-backend/tests/test_main.py" },
];

/** The report named by `sonar.python.coverage.reportPaths` in sonar-project.properties. */
export const PYTHON_COVERAGE_REPORT = "coverage/python.xml";

/**
 * mise owns the interpreter locally; CI installs the same minor with actions/setup-python.
 * A hook can inherit mise's folders behind the system Python, so mise is told to put its own first.
 */
export function pythonCommand(): string[] {
  return programPath("mise") === undefined ? ["python3"] : ["env", "MISE_ACTIVATE_AGGRESSIVE=1", "mise", "exec", "--", "python3"];
}

/** The measured servers a change touches; all of them on a full run (`changed` undefined). */
export function measuredPythonFor(changed: readonly string[] | undefined): readonly { dir: string; test: string }[] {
  return MEASURED_PYTHON.filter(({ dir }) => changed === undefined || changed.some((file) => file.startsWith(`${dir}/`)));
}

/**
 * Runs the touched servers' tests under coverage.py, writes the XML report Sonar reads and
 * returns the same result as lcov for the new-code judgement. No server touched: "".
 */
export async function pythonCoverageLcov(changed: readonly string[] | undefined): Promise<string> {
  rmSync(join(REPO, PYTHON_COVERAGE_REPORT), { force: true });
  const servers = measuredPythonFor(changed);
  if (servers.length === 0) return "";
  if (servers.length > 1) fail("python coverage: one server is supported; combine the data files before adding another");
  mkdirSync(join(REPO, "coverage"), { recursive: true });
  const [python = "python3", ...pythonArgs] = pythonCommand();
  const lcov = "coverage/python.lcov";
  for (const { dir, test } of servers) {
    const settings = `--rcfile=${dir}/pyproject.toml`;
    for (const args of [["run", settings, test], ["xml", settings, "-o", PYTHON_COVERAGE_REPORT], ["lcov", settings, "-o", lcov]]) {
      const result = await runCmd(python, [...pythonArgs, "-m", "coverage", ...args], { cwd: REPO, env: { COVERAGE_FILE: "coverage/.python-coverage" }, timeoutMs: 300_000 });
      if (result.code !== 0) fail(`python coverage: coverage ${args[0]} for ${dir} exited ${result.code}; needs ${dir}/requirements-test.txt\n${tailOf(result.output, 30)}`);
    }
    console.log(`sonar-coverage: ${dir} measured with coverage.py`);
  }
  const report = join(REPO, lcov);
  return existsSync(report) ? readFileSync(report, "utf8") : "";
}
