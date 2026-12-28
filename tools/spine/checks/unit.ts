import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { affectedContext, type Check, fail, logMode, renamedFilesSince, runCmd, tailOf, tmpDir } from "../lib.js";
import { repoWideTestFiles } from "../repo-wide-tests.js";

const EXCLUDES_FILE = "tools/spine/unit-excludes.txt";

/** Self-contained tools tests admitted to unit: temp-dir git/store fixtures, offline, no local asset store. */
const TOOLS_TESTS_IN_UNIT = new Set([
  "tools/openclinxr/asset-store/runtime-assets.test.ts",
  "tools/spine/checks/unit.test.ts",
  "tools/spine/lib.test.ts",
  "tools/spine/scheduler.test.ts",
  "tools/spine/checks/python.test.ts",
  "tools/spine/repo-wide-tests.test.ts",
]);

const PLANTED_FILE = "planted-failure.test.ts";

export function includedTestFiles(): string[] {
  const out = execFileSync("git", ["ls-files"], { encoding: "utf8" });
  const excluded = new Map<string, string>();
  for (const line of readFileSync(EXCLUDES_FILE, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [path, reason] = trimmed.split(/\s+/);
    if (path && reason) excluded.set(path, reason);
  }
  return out
    .split("\n")
    .filter((file) => file.endsWith(".test.ts"))
    .filter((file) => file.startsWith("packages/") || file.startsWith("apps/") || TOOLS_TESTS_IN_UNIT.has(file))
    .filter((file) => !file.includes("tools/openclinxr/evidence/"))
    .filter((file) => !/stations\/[^/]*-evidence\//.test(file))
    .filter((file) => !excluded.has(file));
}

/** Slow-runner-safe worker count: all local cores up to 8. */
export function unitMaxWorkers(): number {
  return Math.max(1, Math.min(8, availableParallelism()));
}

function failingTestNames(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("FAIL") || line.includes("×") || line.includes("✗"))
    .slice(0, 40);
}

const TS_FAMILY = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

/**
 * vitest --changed traces the module graph, which covers TS/JS imports
 * (including cross-package imports, resolved to source by the root config's
 * openclinxr-source condition). It cannot trace a fixture a test reads by
 * filesystem path, so a non-TS asset change under packages/ or apps/ runs
 * the full unit suite instead of trusting the trace.
 */
function untraceableAssetChanges(changed: string[]): string[] {
  return changed.filter(
    (file) =>
      (file.startsWith("packages/") || file.startsWith("apps/")) && !TS_FAMILY.test(file) && !file.endsWith(".md"),
  );
}

function codeChanges(changed: string[]): string[] {
  return changed.filter((file) => TS_FAMILY.test(file));
}

export const unitCheck: Check = {
  name: "unit",
  risk: "Exam, scoring, dialogue or rendering logic returns wrong results.",
  run: async () => {
    const files = includedTestFiles();
    if (files.length < 100) fail(`suspiciously few test files listed: ${files.length}`);
    const workers = unitMaxWorkers();
    const ctx = affectedContext();
    let changedArgs: string[] = [];
    let mode = "full";
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const assets = untraceableAssetChanges(ctx.changed);
      if (assets.length > 0) {
        logMode("unit", "full", `base=${ctx.base} non-TS asset change (${assets.slice(0, 3).join(", ")}) cannot be traced by vitest --changed; running the full ${files.length} files`);
      } else {
        // vitest --changed computes its own diff and may apply rename
        // detection, hiding the old path of a move; probe with rename
        // detection and fail closed (full) on any rename or probe error.
        let renamed: string[] = [];
        let renameProbeFailed = false;
        try {
          renamed = renamedFilesSince(ctx.base);
        } catch {
          renameProbeFailed = true;
        }
        if (renameProbeFailed) {
          logMode("unit", "full", `base=${ctx.base} rename probe failed; running the full ${files.length} files`);
        } else if (renamed.length > 0) {
          logMode(
            "unit",
            "full",
            `base=${ctx.base} rename detected (${renamed.slice(0, 3).join(", ")}); vitest --changed may miss the old path; running the full ${files.length} files`,
          );
        } else {
          changedArgs = ["--changed", ctx.base];
          mode = `affected base=${ctx.base} changedFiles=${ctx.changed.length}`;
          logMode("unit", "affected", `base=${ctx.base} changed=${ctx.changed.length}; vitest --changed selects from the same ${files.length} included files`);
        }
      }
    } else if (ctx.base !== undefined) {
      logMode("unit", "full", `base=${ctx.base} global change ${ctx.globalReason}; running the full ${files.length} files`);
    } else {
      logMode("unit", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    const runVitest = (args: string[], testFiles: string[] = files) =>
      runCmd(
        "pnpm",
        ["exec", "vitest", "run", ...args, "--maxWorkers", String(workers), "--fileParallelism", "--testTimeout", "30000", "--hookTimeout", "60000", ...testFiles],
        { timeoutMs: 900_000 },
      );
    let result = await runVitest(changedArgs);
    let selected =
      /Affected\s+(\d+)\s+of\s+\d+/.exec(result.output)?.[1] ?? /Test Files\s+(?:\d+ failed \|\s*)?(\d+) passed/.exec(result.output)?.[1];
    // A code change that selects nothing is suspicious: the changed file may
    // reach tests only through a dist build or a string path the trace
    // misses. Re-running full costs once and can never skip a covering test.
    let zeroSelectionGuard = false;
    if (changedArgs.length > 0 && result.code === 0 && selected === "0" && codeChanges(ctx.changed).length > 0) {
      console.log(
        `unit: --changed selected 0 test files despite ${codeChanges(ctx.changed).length} code change(s) (${codeChanges(ctx.changed).slice(0, 3).join(", ")}); re-running the full ${files.length} files`,
      );
      result = await runVitest([]);
      mode = "full (zero-selection guard)";
      zeroSelectionGuard = true;
      selected =
        /Test Files\s+(?:\d+ failed \|\s*)?(\d+) passed/.exec(result.output)?.[1] ?? selected;
    }
    console.log(`unit: mode=${mode} includedFiles=${files.length} selectedTestFiles=${selected ?? "unknown"}`);
    // Affected mode only: also run the repository-wide tests unconditionally.
    // They read files from disk (line pins, export ceilings, tree walks), so
    // --changed cannot see them. This is a second invocation because
    // explicit file filters intersect with --changed rather than unioning.
    // Full mode already runs them; the zero-selection guard re-ran full, so
    // neither case runs this set twice.
    let alwaysFiles: string[] = [];
    let alwaysResult: Awaited<ReturnType<typeof runVitest>> | undefined;
    if (changedArgs.length > 0 && zeroSelectionGuard) {
      alwaysFiles = repoWideTestFiles(files);
      console.log(`unit: affected mode always-run repo-wide tests=${alwaysFiles.length} covered by the full zero-selection-guard run`);
    } else if (changedArgs.length > 0) {
      alwaysFiles = repoWideTestFiles(files);
      if (alwaysFiles.length === 0) {
        fail("affected-mode always-run derivation selected 0 repo-wide tests; refusing to skip the disk-reading tests silently");
      }
      const alwaysStart = Date.now();
      alwaysResult = await runVitest([], alwaysFiles);
      const alwaysSecs = ((Date.now() - alwaysStart) / 1000).toFixed(1);
      console.log(
        `unit: affected mode always-run repo-wide tests=${alwaysFiles.length} duration=${alwaysSecs}s ${alwaysResult.code === 0 ? "PASS" : "FAIL"}`,
      );
    }
    const describeFailure = (label: string, code: number, overFiles: number, output: string) => {
      const names = failingTestNames(output);
      return (
        `${label}: vitest exited ${code} over ${overFiles} included files (mode=${mode}, maxWorkers=${workers})\n` +
        `failing tests:\n${names.length > 0 ? names.join("\n") : "(no FAIL lines captured)"}\n` +
        `last 60 lines:\n${tailOf(output, 60)}`
      );
    };
    const failures: string[] = [];
    if (result.code !== 0) failures.push(describeFailure("unit", result.code, files.length, result.output));
    if (alwaysResult !== undefined && alwaysResult.code !== 0) {
      failures.push(describeFailure("unit always-run repo-wide", alwaysResult.code, alwaysFiles.length, alwaysResult.output));
    }
    if (failures.length > 0) fail(failures.join("\n---\n"));
  },
  plant: async () => {
    const dir = tmpDir("spine-unit-plant-");
    const bad = join(dir, PLANTED_FILE);
    writeFileSync(bad, "import { expect, it } from 'vitest';\nit('planted wrong scoring result', () => {\n  expect(1 + 1).toBe(3);\n});\n");
    // Canonical root plus a filter relative to it: Vitest realpaths `--root`
    // (macOS: /var -> /private/var) but not the file filter, so an absolute
    // filter spelled through a symlink matches nothing ("No test files
    // found") and the plant fails for the wrong reason.
    const result = await runCmd("pnpm", ["exec", "vitest", "run", "--root", realpathSync(dir), PLANTED_FILE], { timeoutMs: 120_000 });
    if (result.code === 0) fail("vitest accepted a test with a wrong result");
    if (!result.output.includes("planted wrong scoring result")) {
      fail(`unit plant failed for the wrong reason (expected the planted test name in output)\n${tailOf(result.output, 20)}`);
    }
  },
};
