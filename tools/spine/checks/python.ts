import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runProgram } from "../../openclinxr/safety/run-program.js";
import { MEASURED_PYTHON, pythonCommand } from "../python-coverage.js";
import { affectedContext, type Check, fail, logMode, pythonRelevantFile, REPO, runCmd, tailOf, tmpDir } from "../lib.js";

/**
 * Python tests (asset-pipeline garment refit, skin, hair, teeth, Anny, body and room steps, the
 * voice server) ran in nothing: the unit check lists only packages/ and apps/ .test.ts files. Each file runs as
 * `python3 <path>` from the repo root, which is how its own docstring says to run it.
 */
const GAPS_FILE = "tools/spine/known-gaps.txt";
const GAP_PREFIX = "python: ";
const REQUIREMENTS = "tools/spine/python-requirements.txt";
const SERVER_REQUIREMENTS = MEASURED_PYTHON.map(({ dir }) => `${dir}/requirements-test.txt`);
/** Import names of the requirement files, checked before any test runs. */
const IMPORTS = ["numpy", "PIL", "scipy", "trimesh", "cv2", "skimage", "embreex", "fastapi", "httpx2", "coverage"];
/** Tests that compare against renders kept only in the asset store on the build Mac; elsewhere they are named as not run. */
const NEEDS_LOCAL_FOLDER: Readonly<Record<string, string>> = {
  "packages/openclinxr/stations/render-parity/src/drivers/compare_test.py": "/Volumes/files/openclinxr-assets/store/aisha-parity",
  "packages/openclinxr/stations/render-parity/src/drivers/eye_shade_proof_test.py": "/Volumes/files/openclinxr-assets/store/aisha-parity",
};
const CONCURRENCY = 4;
const FILE_TIMEOUT_MS = 600_000;
/** A whole-file failure (import error, script-style test exiting non-zero) has no test name. */
const WHOLE_FILE = "*";

export function isPythonTest(path: string): boolean {
  if (!/^(?:tools|apps|packages)\//u.test(path) || !path.endsWith(".py")) return false;
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.endsWith("_test.py") || base.startsWith("test_");
}

/** In path order, as git lists them. */
function pythonTestFiles(): string[] {
  return runProgram("git", ["ls-files", "tools", "apps", "packages"], { cwd: REPO })
    .split("\n")
    .filter(isPythonTest);
}

export type FileResult = { path: string; code: number; failing: string[]; output: string };

/** unittest prints "FAIL: name (module.Class.name)" / "ERROR: name (...)" per failing test. */
export function failingTests(code: number, output: string): string[] {
  if (code === 0) return [];
  const names = new Set<string>();
  for (const match of output.matchAll(/^(?:FAIL|ERROR): (\S+) \(/gm)) names.add(match[1] ?? WHOLE_FILE);
  return names.size > 0 ? [...names].sort((a, b) => Number(a > b) - Number(a < b)) : [WHOLE_FILE];
}

async function runFile(
  python: string[],
  path: string,
  cwd: string,
  opts: { timeoutMs?: number | undefined; signal?: AbortSignal | undefined } = {},
): Promise<FileResult> {
  const [cmd, ...args] = python;
  const result = await runCmd(cmd ?? "python3", [...args, path], {
    cwd,
    timeoutMs: opts.timeoutMs ?? FILE_TIMEOUT_MS,
    // Unbuffered: a timed-out file's output so far must survive in runCmd's
    // captured tail instead of dying in a block buffer.
    env: { PYTHONUNBUFFERED: "1" },
    signal: opts.signal,
  });
  return { path, code: result.code, failing: failingTests(result.code, result.output), output: result.output };
}

/**
 * Run every file under the shared AbortController. The first rejection (a
 * file timeout, in practice) aborts the signal: sibling loops stop starting
 * new files and in-flight siblings are killed through runCmd's abort path,
 * then that first error is thrown once every worker has settled — so a
 * timeout still fails the check and no python process is left running
 * behind the thrown error. Siblings rejected by the abort itself are
 * swallowed; only the originating failure is reported. The opts overrides
 * exist for the timeout-cleanup test; production callers use the defaults.
 */
export async function runAll(
  python: string[],
  files: string[],
  cwd: string,
  opts: { timeoutMs?: number; concurrency?: number } = {},
): Promise<FileResult[]> {
  const results: FileResult[] = [];
  const controller = new AbortController();
  let failure: Error | undefined;
  let next = 0;
  const worker = async () => {
    while (!controller.signal.aborted && next < files.length) {
      const path = files[next++] as string;
      try {
        results.push(await runFile(python, path, cwd, { timeoutMs: opts.timeoutMs, signal: controller.signal }));
      } catch (error) {
        if (controller.signal.aborted) return;
        failure ??= error instanceof Error ? error : new Error(String(error));
        controller.abort(new Error(`python sibling aborted after failure in ${path}`));
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? CONCURRENCY, files.length) }, worker));
  if (failure !== undefined) throw failure;
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

/** Gap keys are "<path> <test>"; the rest of the line is the recorded reason. */
export function readGaps(text: string): Set<string> {
  return new Set(
    text
      .split("\n")
      .filter((line) => line.startsWith(GAP_PREFIX))
      .map((line) => line.slice(GAP_PREFIX.length).trim().split(/\s+/).slice(0, 2).join(" ")),
  );
}

/** New failures fail the check; a recorded gap that now passes (or no longer exists) is stale. */
export function judge(results: FileResult[], gaps: Set<string>): { unrecorded: FileResult[]; stale: string[]; known: string[] } {
  const live = new Set<string>();
  const unrecorded: FileResult[] = [];
  for (const result of results) {
    const keys = result.failing.map((name) => `${result.path} ${name}`);
    for (const key of keys) live.add(key);
    if (keys.some((key) => !gaps.has(key))) unrecorded.push(result);
  }
  return { unrecorded, stale: [...gaps].filter((gap) => !live.has(gap)), known: [...gaps].filter((gap) => live.has(gap)) };
}

function report(verdict: ReturnType<typeof judge>, count: number): void {
  const lines: string[] = [];
  for (const result of verdict.unrecorded) {
    lines.push(`${result.path} exited ${result.code}; failing: ${result.failing.join(", ")}\n${tailOf(result.output, 30)}`);
  }
  if (verdict.stale.length > 0) {
    lines.push(`${GAPS_FILE} lists python failures that now pass; remove them:\n${verdict.stale.join("\n")}`);
  }
  if (lines.length > 0) fail(`python tests over ${count} files:\n${lines.join("\n\n")}`);
}

export const pythonCheck: Check = {
  name: "python",
  risk: "Garment refit, skin, hair and teeth bakers regress with no test run to catch it.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      // These tests live under tools/ but also read package .py helpers and
      // shipped assets by path, hence lib.pythonRelevantFile. When it runs,
      // affected mode still runs the whole python suite: the files import
      // and exec siblings by bare name, so a per-file subset cannot be
      // proven complete (and the known-gaps staleness rule needs a full run).
      const relevant = ctx.changed.filter(pythonRelevantFile);
      if (relevant.length === 0) {
        logMode("python", "skipped", `base=${ctx.base} changed=${ctx.changed.length} no .py, tools/ or apps/ui-xr/public files changed`);
        return;
      }
      logMode("python", "affected", `base=${ctx.base} python-relevant change (${relevant.slice(0, 3).join(", ")}); running the full python suite`);
    } else if (ctx.base !== undefined) {
      logMode("python", "full", `base=${ctx.base} global change ${ctx.globalReason}`);
    } else {
      logMode("python", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    const python = pythonCommand();
    const probe = await runCmd(python[0] ?? "python3", [...python.slice(1), "-c", `import ${IMPORTS.join(", ")}`], {
      env: { PYTHONUNBUFFERED: "1" },
    });
    if (probe.code !== 0) fail(`python deps missing; install ${[REQUIREMENTS, ...SERVER_REQUIREMENTS].join(" and ")}\n${tailOf(probe.output, 10)}`);
    const listed = pythonTestFiles();
    const files = listed.filter((path) => existsSync(NEEDS_LOCAL_FOLDER[path] ?? REPO));
    for (const path of listed.filter((candidate) => !files.includes(candidate))) console.log(`  python: not run, needs ${NEEDS_LOCAL_FOLDER[path]}: ${path}`);
    if (files.length < 20) fail(`suspiciously few python test files listed: ${files.length}`);
    const results = await runAll(python, files, REPO);
    const verdict = judge(results, readGaps(readFileSync(join(REPO, GAPS_FILE), "utf8")));
    report(verdict, files.length);
    console.log(`  python: ${files.length} files, ${verdict.known.length} known red tests reported`);
    for (const gap of verdict.known) console.log(`    known red: ${gap}`);
  },
  plant: async () => {
    // (1) discovery names both conventions under tools/, apps/ and packages/, and nothing outside them.
    for (const path of ["tools/a/garment_refit_tuck_test.py", "tools/a/test_hairbox.py", "apps/a/x_test.py", "packages/a/test_x.py"]) {
      if (!isPythonTest(path)) fail(`discovery misses ${path}`);
    }
    if (isPythonTest("docs/a/x_test.py") || isPythonTest("tools/a/helper.py")) fail("discovery over-matches");
    // (2) a real failing unittest and a failing script-style test, run through the same runner.
    const dir = tmpDir("spine-python-plant-");
    writeFileSync(
      join(dir, "planted_refit_test.py"),
      "import unittest\n\nclass T(unittest.TestCase):\n    def test_planted_wrong_tuck(self):\n        self.assertEqual(1 + 1, 3)\n\n    def test_fine(self):\n        pass\n\nif __name__ == '__main__':\n    unittest.main()\n",
    );
    writeFileSync(join(dir, "test_planted_script.py"), "import sys\nprint('planted script failure')\nsys.exit(1)\n");
    const results = await runAll(pythonCommand(), ["planted_refit_test.py", "test_planted_script.py"], dir);
    const [unit, script] = results;
    if (unit?.failing.join() !== "test_planted_wrong_tuck") {
      fail(`planted unittest failure not attributed by name (got ${unit?.failing.join() ?? "none"})\n${tailOf(unit?.output ?? "", 20)}`);
    }
    if (script?.failing.join() !== WHOLE_FILE) fail(`planted script failure not caught (got ${script?.failing.join() ?? "none"})`);
    const caught = judge(results, new Set());
    if (caught.unrecorded.length !== 2) fail("judge accepted an unrecorded python failure");
    // (3) a recorded gap covers only its own test: a second failure in the same file still fails.
    if (judge(results, new Set(["planted_refit_test.py test_fine", `test_planted_script.py ${WHOLE_FILE}`])).unrecorded.length !== 1) {
      fail("a gap for one test hid another test's failure");
    }
    // (4) a gap whose test passes is stale.
    if (judge(results, new Set(["planted_refit_test.py test_fine"])).stale.length !== 1) fail("a stale python gap was NOT caught");
  },
};
