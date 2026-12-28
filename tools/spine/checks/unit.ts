import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { affectedContext, type Check, fail, logMode, renamedFilesSince, runCmd, tailOf, tmpDir } from "../lib.js";

const EXCLUDES_FILE = "tools/spine/unit-excludes.txt";

/** Self-contained tools tests admitted to unit: temp-dir git/store fixtures, offline, no local asset store. */
const TOOLS_TESTS_IN_UNIT = new Set([
  "tools/openclinxr/asset-store/runtime-assets.test.ts",
  "tools/spine/lib.test.ts",
]);

function includedTestFiles(): string[] {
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

type TurboSpineUnitCache = { status: string; hash?: string; timeSavedMs?: number; summaryPath?: string };

/**
 * IS83 prototype measurement: pull the "//#spine-unit" cache verdict out of
 * a Turbo run. Primary signal is the --summarize JSON (tasks[].cache.status
 * is HIT/MISS, timeSaved is ms); fallbacks read Turbo's stdout lines
 * ("cache hit, replaying logs <hash>", "cache miss, executing <hash>",
 * "Cached: N cached, 1 total", "FULL TURBO"). Never throws: on any parse
 * failure the caller still logs cache=unknown plus the stdout tail.
 */
function turboSpineUnitCache(output: string): TurboSpineUnitCache {
  const summaryPath = /Summary:\s*(\S+\.json)/.exec(output)?.[1];
  if (summaryPath) {
    try {
      const parsed = JSON.parse(readFileSync(summaryPath, "utf8")) as {
        tasks?: Array<{ taskId?: unknown; hash?: unknown; cache?: { status?: unknown; timeSaved?: unknown } }>;
      };
      const task = parsed.tasks?.find(
        (entry) => entry.taskId === "//#spine-unit" || (typeof entry.taskId === "string" && entry.taskId.endsWith("#spine-unit")),
      );
      if (task) {
        return {
          status: typeof task.cache?.status === "string" ? task.cache.status : "unknown",
          ...(typeof task.hash === "string" ? { hash: task.hash } : {}),
          ...(typeof task.cache?.timeSaved === "number" ? { timeSavedMs: task.cache.timeSaved } : {}),
          summaryPath,
        };
      }
    } catch {
      // Fall through to stdout signals; the summary file is evidence, not a gate.
    }
  }
  const taskLine = /spine-unit:\s*cache (hit|miss)[^\n]*?([0-9a-f]{8,})/.exec(output);
  const taskHitMiss = taskLine?.[1];
  const taskHash = taskLine?.[2];
  if (taskHitMiss) {
    return {
      status: taskHitMiss.toUpperCase(),
      ...(taskHash ? { hash: taskHash } : {}),
      ...(summaryPath ? { summaryPath } : {}),
    };
  }
  const cachedLine = /Cached:\s*(\d+) cached, (\d+) total/.exec(output);
  const cachedCount = cachedLine?.[1];
  const cachedTotal = cachedLine?.[2];
  if (cachedCount !== undefined && cachedTotal === "1") {
    return { status: Number(cachedCount) > 0 ? "HIT" : "MISS", ...(summaryPath ? { summaryPath } : {}) };
  }
  if (/FULL TURBO/.test(output)) return { status: "HIT", ...(summaryPath ? { summaryPath } : {}) };
  if (/cache hit/.test(output)) return { status: "HIT", ...(summaryPath ? { summaryPath } : {}) };
  if (/cache miss/.test(output)) return { status: "MISS", ...(summaryPath ? { summaryPath } : {}) };
  return { status: "unknown", ...(summaryPath ? { summaryPath } : {}) };
}

export const unitCheck: Check = {
  name: "unit",
  risk: "Exam, scoring, dialogue or rendering logic returns wrong results.",
  run: async () => {
    // IS83 PROTOTYPE (env-flagged, default off): route the full-mode unit
    // run through the monolithic "//#spine-unit" Turbo task so a second run
    // on an unchanged tree can replay the cached result. Never used in
    // affected mode: test selection there depends on SPINE_AFFECTED_BASE,
    // which a tree hash cannot represent. Turbo never caches failures, so a
    // cache hit can only replay a run whose identical inputs previously
    // passed; a failing run still fails here via the exit code below.
    if (process.env["SPINE_UNIT_TURBO_CACHE"] === "1" && process.env["SPINE_UNIT_CACHE_INNER"] !== "1" && affectedContext().base === undefined) {
      const turboCacheDir = process.env["TURBO_CACHE_DIR"] || `${process.env["HOME"] ?? ""}/.cache/openclinxr/turbo`;
      console.log("unit: mode=turbo-cache-prototype (SPINE_UNIT_TURBO_CACHE=1, full mode only)");
      // Build first, as the full spine does: unit tests read dist/ (and the
      // root vitest config picks the xr-dialogue alias by dist existence),
      // so the cached task must never observe a tree without the build.
      const buildStart = Date.now();
      const build = await runCmd("pnpm", ["packages:build"], { timeoutMs: 900_000, env: { TURBO_CACHE_DIR: turboCacheDir } });
      const buildSeconds = ((Date.now() - buildStart) / 1000).toFixed(1);
      if (build.code !== 0) {
        fail(`turbo spine-unit prototype: packages:build exited ${build.code} after ${buildSeconds}s\n${tailOf(build.output, 30)}`);
      }
      // --summarize writes .turbo/runs/<id>.json with per-task cache status.
      // runCmd keeps only the last 60k chars of output, which can drop the
      // early "cache hit/miss, executing <hash>" line of a full-suite run,
      // so the summary JSON is the authoritative HIT/MISS signal and the
      // stdout tail (Cached:/FULL TURBO lines) is the backup.
      const turboStart = Date.now();
      const result = await runCmd(
        "pnpm",
        ["exec", "turbo", "run", "//#spine-unit", "--summarize"],
        { timeoutMs: 900_000, env: { TURBO_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1", TURBO_CACHE_DIR: turboCacheDir } },
      );
      const turboSeconds = ((Date.now() - turboStart) / 1000).toFixed(1);
      const cache = turboSpineUnitCache(result.output);
      console.log(
        `unit: turbo-cache-prototype build=${buildSeconds}s turbo=${turboSeconds}s cache=${cache.status}` +
          ` hash=${cache.hash ?? "unknown"} timeSavedMs=${cache.timeSavedMs ?? "unknown"} summary=${cache.summaryPath ?? "unavailable"}`,
      );
      if (result.code !== 0) {
        fail(
          `turbo spine-unit exited ${result.code} (cache=${cache.status}, turbo=${turboSeconds}s)\n` +
            `${tailOf(result.output, 60)}`,
        );
      }
      console.log(tailOf(result.output, 30));
      return;
    }
    const files = includedTestFiles();
    if (files.length < 100) fail(`suspiciously few test files listed: ${files.length}`);
    const workersEnv = Number(process.env["SPINE_UNIT_WORKERS"]);
    const workers = Number.isSafeInteger(workersEnv) && workersEnv >= 1 ? workersEnv : unitMaxWorkers();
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
    const runVitest = (args: string[]) =>
      runCmd(
        "pnpm",
        ["exec", "vitest", "run", ...args, "--maxWorkers", String(workers), "--fileParallelism", "--testTimeout", "30000", "--hookTimeout", "60000", ...files],
        { timeoutMs: 900_000 },
      );
    let result = await runVitest(changedArgs);
    let selected =
      /Affected\s+(\d+)\s+of\s+\d+/.exec(result.output)?.[1] ?? /Test Files\s+(?:\d+ failed \|\s*)?(\d+) passed/.exec(result.output)?.[1];
    // A code change that selects nothing is suspicious: the changed file may
    // reach tests only through a dist build or a string path the trace
    // misses. Re-running full costs once and can never skip a covering test.
    if (changedArgs.length > 0 && result.code === 0 && selected === "0" && codeChanges(ctx.changed).length > 0) {
      console.log(
        `unit: --changed selected 0 test files despite ${codeChanges(ctx.changed).length} code change(s) (${codeChanges(ctx.changed).slice(0, 3).join(", ")}); re-running the full ${files.length} files`,
      );
      result = await runVitest([]);
      mode = "full (zero-selection guard)";
      selected =
        /Test Files\s+(?:\d+ failed \|\s*)?(\d+) passed/.exec(result.output)?.[1] ?? selected;
    }
    console.log(`unit: mode=${mode} includedFiles=${files.length} selectedTestFiles=${selected ?? "unknown"}`);
    if (result.code !== 0) {
      const names = failingTestNames(result.output);
      fail(
        `vitest exited ${result.code} over ${files.length} included files (mode=${mode}, maxWorkers=${workers})\n` +
          `failing tests:\n${names.length > 0 ? names.join("\n") : "(no FAIL lines captured)"}\n` +
          `last 60 lines:\n${tailOf(result.output, 60)}`,
      );
    }
  },
  plant: async () => {
    const dir = tmpDir("spine-unit-plant-");
    const bad = join(dir, "planted-failure.test.ts");
    writeFileSync(bad, "import { expect, it } from 'vitest';\nit('planted wrong scoring result', () => {\n  expect(1 + 1).toBe(3);\n});\n");
    const result = await runCmd("pnpm", ["exec", "vitest", "run", "--root", dir, bad], { timeoutMs: 120_000 });
    if (result.code === 0) fail("vitest accepted a test with a wrong result");
    if (!result.output.includes("planted wrong scoring result")) {
      fail(`unit plant failed for the wrong reason (expected the planted test name in output)\n${tailOf(result.output, 20)}`);
    }
  },
};
