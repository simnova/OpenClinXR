import { readFileSync } from "node:fs";
import { join } from "node:path";
import { affectedContext, type Check, fail, KEPT_OUTPUT_CHARS, logMode, REPO, runCmd, tailOf } from "../lib.js";
import { parseChangedLines } from "../new-code-coverage.js";

/**
 * Sonar's two rules for these risks are off in the build tools (see
 * sonar-project.properties), so new tool code uses the helpers in
 * tools/openclinxr/safety. Only added lines are judged: editing an old asset
 * script changes its fingerprint and reruns hours of asset generation.
 */
const PROGRAM_BY_NAME = /\b(?:execFileSync|execFile|spawnSync|spawn)\(\s*["'`][\w.-]+["'`]/gu;
const SHELL_COMMAND = /\b(?:execSync|exec)\(\s*["'`]/gu;
const WRITE_MODE = String.raw`(?:mode\s*=\s*)?["'](?:[wax][bt+]*|r[bt]*\+[bt]*)["']`;
const PYTHON_WRITES = [
  /\.write_(?:text|bytes)\(/gu,
  new RegExp(String.raw`\bopen\((?:[^()]|\([^()]*\))*?,\s*${WRITE_MODE}`, "gu"),
  new RegExp(String.raw`\.open\(\s*${WRITE_MODE}`, "gu"),
  /\bshutil\.(?:copy\w*|move)\(/gu,
];
const HELPER_WRITE = /\boutput_path\(/u;
/** The build folders where sonar-project.properties turns the two rules off. */
const JUDGED = ["tools", "scripts", ...["stations", "factory-stations", "room-finish", "room-shell"].map((name) => `packages/openclinxr/${name}`)];
const CODE = ["py", "ts", "mts", "cts", "js", "mjs", "cjs"];
/** This file holds the planted lines. */
const OWN_FILE = "tools/spine/checks/tool-safety.ts";
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.py$/u;

/** Comments become blank, so words in them count for nothing and line numbers stay. */
function withoutComments(text: string, python: boolean): string {
  return text.replace(python ? /^[ \t]*#.*$/gmu : /^[ \t]*(?:\/\/|\/?\*).*$/gmu, "");
}

/** The first line of every match that touches an added line. */
function matchedAddedLines(code: string, patterns: readonly RegExp[], added: ReadonlySet<number>): number[] {
  const starts = patterns.flatMap((pattern) => [...code.matchAll(pattern)]).flatMap((match) => {
    const first = code.slice(0, match.index).split("\n").length;
    return match[0].split("\n").some((_text, offset) => added.has(first + offset)) ? [first] : [];
  });
  return [...new Set(starts)].sort((a, b) => a - b);
}

function judged(path: string): boolean {
  if (path.startsWith("tools/openclinxr/safety/") || path === OWN_FILE || TEST_FILE.test(path)) return false;
  return JUDGED.some((folder) => path.startsWith(`${folder}/`)) && CODE.some((ending) => path.endsWith(`.${ending}`));
}

export function unsafeToolLines(path: string, text: string, added: ReadonlySet<number>): string[] {
  if (!judged(path)) return [];
  const python = path.endsWith(".py");
  const code = withoutComments(text, python);
  // A script that resolves its output once with output_path() may write to it on any later line.
  if (python && HELPER_WRITE.test(code)) return [];
  const message = python
    ? "writes a file; pass its path through output_path() from tools/openclinxr/safety/safe_write.py"
    : "starts a program by name; use runProgram() or programPath() from tools/openclinxr/safety/run-program.ts";
  return matchedAddedLines(code, python ? PYTHON_WRITES : [PROGRAM_BY_NAME, SHELL_COMMAND], added).map((line) => `${path}:${line} ${message}`);
}

export const toolSafetyCheck: Check = {
  name: "tool-safety",
  risk: "A new build tool runs a program an npm package planted, or overwrites another worktree's files.",
  run: async () => {
    const { base } = affectedContext();
    if (base === undefined) {
      if (process.env["GITHUB_EVENT_NAME"] === "pull_request") fail("tool-safety: the pull request's base was not found, so its added lines cannot be judged; rerun the job");
      logMode("tool-safety", "skipped", "no base to compare with; only added lines are judged, and the pull request judged them");
      return;
    }
    const diff = await runCmd("git", ["diff", "-U0", "--diff-filter=d", "--merge-base", base, "--", ...JUDGED.flatMap((folder) => CODE.map((ending) => `:(glob)${folder}/**/*.${ending}`))], { timeoutMs: 120_000 });
    if (diff.code !== 0) fail(`tool-safety: git diff against ${base} failed (${tailOf(diff.output, 3)})`);
    if (diff.output.length >= KEPT_OUTPUT_CHARS) fail("tool-safety: the diff is too long to judge; split the change");
    const changed = parseChangedLines(diff.output);
    const found = [...changed].flatMap(([path, lines]) => unsafeToolLines(path, readFileSync(join(REPO, path), "utf8"), lines));
    logMode("tool-safety", "affected", `${changed.size} changed script(s) in the build folders`);
    if (found.length > 0) fail(`${found.length} new tool line(s) without the safety helpers: ${found.join("; ")}`);
  },
  plant: async () => {
    const program = unsafeToolLines("tools/a.ts", 'execFileSync("git", ["log"]);\n', new Set([1]));
    const write = unsafeToolLines("tools/a.py", 'open(out, "wb").write(data)\n', new Set([1]));
    if (program.length !== 1 || write.length !== 1) fail(`planted lines not caught: ${JSON.stringify({ program, write })}`);
  },
};
