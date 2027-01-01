import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { runProgram } from "../../openclinxr/safety/run-program.js";
import { pythonCommand } from "../python-coverage.js";
import { referencesOutsideDependencies, tsconfigReferences } from "../build-order.js";
import { affectedContext, type Check, fail, logMode, REPO, workspacePackages } from "../lib.js";

export function pythonStdlib(): string[] {
  const [python = "python3", ...args] = pythonCommand();
  // A hook can inherit mise bin directories behind system Python without shell activation state.
  return runProgram(python, [...args, "-c", "import sys; print(*sys.stdlib_module_names, sep='\\n')"], {
    env: { ...process.env, MISE_ACTIVATE_AGGRESSIVE: "1" },
  }).trim().split("\n");
}

/**
 * Deleted helpers break callers the type checker cannot see: Python imports and
 * script paths in strings. Both body_param bakes were broken this way for months.
 */
const LAUNCH = /["'`]((?:tools|apps|packages)\/[\w@./-]+\.(?:py|mjs|mts|cts|ts|tsx|blend))["'`]/g;
const PY_IMPORT = /^[ \t]*(?:import[ \t]+(\w+)|from[ \t]+(\w+)[\w.]*[ \t]+import)\b/gm;
const SCRIPT_PATH = /(?:^|\s)((?:tools|apps|packages)\/[\w@./-]+\.(?:ts|mts|mjs|js|py))(?=\s|$)/g;

/** `history` is every Python module name this repo has ever tracked, so third-party imports are not reported. */
export function findBreaks(files: Map<string, string>, tracked: Set<string>, scripts: Record<string, string>, history: Set<string>): string[] {
  const modules = new Set<string>();
  const breaks = new Set<string>();
  for (const path of tracked) {
    if (!path.endsWith(".py")) continue;
    modules.add(path.slice(path.lastIndexOf("/") + 1, -3));
    for (const part of dirname(path).split("/")) modules.add(part);
  }
  for (const [path, text] of files) {
    if (path.endsWith(".py")) {
      for (const match of text.matchAll(PY_IMPORT)) {
        const name = match[1] ?? match[2] ?? "";
        if (history.has(name) && !modules.has(name)) breaks.add(`${path} imports missing ${name}`);
      }
    }
    for (const line of text.split("\n")) {
      if (/^\s*(?:#|\/\/|\*|\/\*)/.test(line)) continue;
      for (const match of line.matchAll(LAUNCH)) {
        const target = normalize(match[1] ?? "");
        if (!target.includes("/dist/") && !tracked.has(target)) breaks.add(`${path} names missing ${target}`);
      }
    }
  }
  for (const [name, command] of Object.entries(scripts)) {
    for (const match of command.matchAll(SCRIPT_PATH)) {
      const target = match[1] ?? "";
      if (!target.includes("/dist/") && !tracked.has(target)) breaks.add(`package.json script ${name} targets missing ${target}`);
    }
  }
  return [...breaks].sort((a, b) => Number(a > b) - Number(a < b));
}

const git = (...args: string[]): string[] =>
  execFileSync("git", args, { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 28 }).split("\n").filter(Boolean);

export const referencesCheck: Check = {
  name: "references",
  risk: "A script calls a file that was deleted; types do not show it.",
  run: async () => {
    const ctx = affectedContext();
    logMode("references", "full", `repository-wide check always runs full${ctx.base ? ` (affected base=${ctx.base} does not narrow it)` : ""}`);
    const unordered = referencesOutsideDependencies(workspacePackages(), tsconfigReferences);
    if (unordered.length > 0) fail(`two compilers can write one dist folder at once; add the dependency or drop the reference:\n${unordered.join("\n")}`);
    const tracked = new Set(git("ls-files"));
    const files = new Map<string, string>();
    for (const path of tracked) {
      if (!/^(?:tools|apps|packages)\/.*\.(?:ts|tsx|mjs|py|sh)$/.test(path)) continue;
      if (/\.(?:test|spec)\.|fixtures?\/|\/architecture-rules(?:-lib)?\/|^tools\/spine\//.test(path)) continue;
      files.set(path, readFileSync(join(REPO, path), "utf8"));
    }
    const removed = git("log", "--diff-filter=D", "--no-renames", "--format=", "--name-only", "--", "*.py");
    const history = new Set(removed.map((path) => path.slice(path.lastIndexOf("/") + 1, -3)));
    // A deleted local file may share its name with a standard-library module.
    for (const name of pythonStdlib()) history.delete(name);
    const scripts = (JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    const breaks = findBreaks(files, tracked, scripts, history);
    const prefix = "references: ";
    const known = new Set(
      readFileSync(join(REPO, "tools/spine/known-gaps.txt"), "utf8").split("\n").filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length)),
    );
    const fresh = breaks.filter((entry) => !known.has(entry));
    const stale = [...known].filter((entry) => !breaks.includes(entry));
    if (fresh.length > 0) fail(`${fresh.length} references to files that do not exist:\n${fresh.join("\n")}`);
    if (stale.length > 0) fail(`known-gaps.txt lists references that now resolve; remove them:\n${stale.join("\n")}`);
    console.log(`  references: ${known.size} known gaps, 0 new`);
  },
  plant: async () => {
    const files = new Map([["tools/a.py", "import gone_helper\n"], ["tools/b.ts", 'run("tools/gone.py");\n']]);
    const found = findBreaks(files, new Set(files.keys()), { x: "tsx tools/gone.ts --flag" }, new Set(["gone_helper"]));
    if (found.length !== 3) fail(`expected three planted breaks, found ${found.length}: ${found.join("; ")}`);
  },
};
