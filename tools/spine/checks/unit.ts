import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { affectedContext, type Check, fail, logMode, REPO, runCmd, runTurboUnit, tailOf, tmpDir, turboCacheDir, workspacePackagesOrEmpty } from "../lib.js";
import { repoWideTestFiles } from "../repo-wide-tests.js";

const EXCLUDES_FILE = "tools/spine/unit-excludes.txt";

/** Self-contained tools tests admitted to unit: temp-dir git/store fixtures, offline, no local asset store. */
const TOOLS_TESTS_IN_UNIT = new Set([
  "tools/openclinxr/asset-store/runtime-assets.test.ts",
  "tools/openclinxr/admin-replay-from-emission.test.ts",
  "tools/openclinxr/encounter-runtime-emission.test.ts",
  "tools/openclinxr/asset-pipeline/eyes/the-iris-texture-stays-centred-on-the-uv.test.ts",
  "tools/openclinxr/factory/actor-audio-package-integration/historical-test-compatibility.test.ts",
  "tools/openclinxr/factory/equipment-lane/source-contract.test.ts",
  "tools/openclinxr/factory/the-placement-node-carries-the-authored-offset.test.ts",
  "tools/agent-run.test.ts",
  "tools/spine/checks/unit.test.ts",
  "tools/spine/lib.test.ts",
  "tools/spine/network.test.ts",
  "tools/spine/vitest-summary.test.ts",
  "tools/spine/report.test.ts",
  "tools/spine/ci-why.test.ts",
  "tools/spine/scheduler.test.ts",
  "tools/spine/checks/python.test.ts",
  "tools/spine/checks/golden-path.test.ts",
  "tools/spine/checks/architecture.test.ts",
  "tools/spine/checks/audit.test.ts",
  "tools/spine/checks/hosted-api.test.ts",
  "tools/spine/checks/pages.test.ts",
  "tools/spine/checks/workflows.test.ts",
  "tools/spine/checks/sonar.test.ts",
  "tools/spine/build-order.test.ts",
  "tools/spine/coverage-exclusions.test.ts",
  "tools/spine/coverage-results.test.ts",
  "tools/spine/new-code-coverage.test.ts",
  "tools/spine/checks/snyk.test.ts",
  "tools/spine/checks/tool-safety.test.ts",
  "tools/spine/checks/hygiene.test.ts",
  "tools/openclinxr/safety/run-program.test.ts",
  "tools/openclinxr/recipe-graph/local-request.test.ts",
  "tools/spine/repo-wide-tests.test.ts",
  "tools/openclinxr/factory/the-persisted-scene-reaches-the-normal-xr-consumer.test.ts",
]);

const ARCH_RULES_PREFIX = "packages/openclinxr-verification/architecture-rules/";

/** Tests of speed (`pnpm test:perf`) and of repeated load. Neither runs on a pull request. */
const SPEED_TEST = /\.(perf|stress)\.test\.tsx?$/;

const CLOCK = String.raw`(?:performance\.now|Date\.now|process\.hrtime(?:\.bigint)?)\(\)`;

/** Lines that fail when real time runs over a limit, so a busy machine fails them. */
export function wallClockLimits(source: string): string[] {
  const measured = [...source.matchAll(new RegExp(String.raw`(\w+)\s*=\s*[^=\n]*${CLOCK}\s*-`, "g"))].map((match) => match[1]);
  const elapsed = [String.raw`[^;\n]*${CLOCK}\s*-`, ...measured.map((name) => String.raw`(?:Math\.\w+\()?${name}\b`)].join("|");
  const limit = new RegExp(String.raw`expect\((?:${elapsed})[^;\n]*\.toBeLessThan`);
  return source.split("\n").map((line) => line.trim()).filter((line) => limit.test(line));
}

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
    .filter((file) => !SPEED_TEST.test(file) && !excluded.has(file));
}

/** Slow-runner-safe worker count: all local cores up to 8. */
export function unitMaxWorkers(): number {
  return Math.max(1, Math.min(8, availableParallelism()));
}

/** The failed tests' lines, each FAIL line with the line after it (the error itself). */
export function failingTestNames(output: string): string[] {
  const lines = output.split("\n").map((line) => line.trim());
  return lines
    .filter((line, i) => line.includes("FAIL") || line.includes("×") || line.includes("✗") || (lines[i - 1]?.includes("FAIL") ?? false))
    .slice(0, 40);
}

/**
 * What each failed Turbo task printed: its `::group::` block on GitHub, its
 * prefixed lines elsewhere. A suite that dies outside a test prints no FAIL line.
 */
export function failedTaskOutput(output: string, maxLines = 60): string {
  const lines = output.split("\n");
  const failed = lines.find((line) => /^\s*Failed:\s/.test(line))?.replace(/^\s*Failed:\s+/, "").split(/,\s*/) ?? [];
  return failed
    .map((task) => {
      const label = task.trim().replace("#", ":");
      const start = lines.findIndex((line) => line.trim() === `::group::${label}`);
      const end = lines.findIndex((line, i) => i > start && line.startsWith("::endgroup::"));
      const own = start >= 0 ? lines.slice(start + 1, end < 0 ? undefined : end) : lines.filter((line) => line.startsWith(`${label}: `));
      // The start of a very long report can be cut off; its end is still the best evidence there is.
      return own.length > 0 ? `${label}:\n${own.slice(-maxLines).join("\n")}` : `${label} (its start was cut off, last lines of the whole run):\n${lines.slice(-maxLines).join("\n")}`;
    })
    .join("\n");
}

/** Lane B: always-run uncached (architecture-rules included tests + root tools tests). */
export function laneBTestFiles(expected: readonly string[]): string[] {
  return expected.filter((file) => TOOLS_TESTS_IN_UNIT.has(file) || file.startsWith(ARCH_RULES_PREFIX));
}

function testUnitFilesFromPackageScript(pkgDir: string): string[] {
  const pkgPath = join(REPO, pkgDir, "package.json");
  let parsed: { scripts?: Record<string, string> };
  try {
    parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
  } catch {
    return [];
  }
  const script = parsed.scripts?.["test:unit"];
  if (!script) return [];
  return script
    .split(/\s+/)
    .filter((token) => token.endsWith(".test.ts") || token.endsWith(".test.tsx"))
    .map((token) => join(pkgDir, token));
}

/** Union of all per-package test:unit files (repo-relative). */
export function perPackageTestUnitFiles(): string[] {
  const packages = workspacePackagesOrEmpty();
  const files: string[] = [];
  for (const pkg of packages) {
    // architecture-rules is Lane B only and must not have test:unit
    if (pkg.dir === ARCH_RULES_PREFIX.replace(/\/$/, "")) continue;
    files.push(...testUnitFilesFromPackageScript(pkg.dir));
  }
  return files.sort((a, b) => Number(a > b) - Number(a < b));
}

function assertFileSetParity(expected: readonly string[]): void {
  // Unit parity covers .test.ts files. The 3 admin packages also carry .test.tsx
  // in their test:unit scripts (run by admin-ui turbo lane); those are excluded here.
  const perPkg = perPackageTestUnitFiles().filter((file) => file.endsWith(".test.ts"));
  const laneB = laneBTestFiles(expected).sort((a, b) => Number(a > b) - Number(a < b));
  const union = [...new Set([...perPkg, ...laneB])].sort((a, b) => Number(a > b) - Number(a < b));
  const expectedSorted = [...expected].sort((a, b) => Number(a > b) - Number(a < b));
  const missing = expectedSorted.filter((file) => !union.includes(file));
  const extra = union.filter((file) => !expectedSorted.includes(file));
  const dupes = perPkg.filter((file, i) => perPkg.indexOf(file) !== i);
  if (missing.length > 0 || extra.length > 0 || dupes.length > 0) {
    const parts: string[] = ["unit: test:unit file-set parity check FAILED"];
    if (missing.length > 0) parts.push(`missing (${missing.length}):\n${missing.slice(0, 40).join("\n")}`);
    if (extra.length > 0) parts.push(`extra (${extra.length}):\n${extra.slice(0, 40).join("\n")}`);
    if (dupes.length > 0) parts.push(`duplicates (${dupes.length}):\n${dupes.slice(0, 40).join("\n")}`);
    parts.push(`expected=${expectedSorted.length} perPackageTs=${perPkg.length} laneB=${laneB.length} union=${union.length}`);
    fail(parts.join("\n"));
  }
  console.log(
    `unit: file-set parity OK expected=${expectedSorted.length} perPackageTs=${perPkg.length} laneB=${laneB.length} union=${union.length}`,
  );
}

export const unitCheck: Check = {
  name: "unit",
  risk: "Exam, scoring, dialogue or rendering logic returns wrong results.",
  run: async () => {
    const files = includedTestFiles();
    if (files.length < 100) fail(`suspiciously few test files listed: ${files.length}`);
    const workers = unitMaxWorkers();
    const ctx = affectedContext();

    // Automated parity check: per-package test:unit union + Lane B == includedTestFiles()
    assertFileSetParity(files);

    const timed = files.flatMap((file) => wallClockLimits(readFileSync(join(REPO, file), "utf8")).map((line) => `${file}: ${line}`));
    if (timed.length > 0) {
      fail(`unit: a functional test must not fail on elapsed real time. Use a fake clock or the test's own timeout, or move it to a *.perf.test.ts file:\n${timed.join("\n")}`);
    }

    const laneB = laneBTestFiles(files);
    if (laneB.length === 0) fail("unit: Lane B selected 0 files; refusing to skip architecture-rules/tools tests");

    // Failed suites only: runCmd keeps the last 60,000 characters, and passing suites pushed the error out.
    let mode = "full";
    const turboArgs = ["--concurrency", String(workers)];
    const turboEnv: Record<string, string> = { TURBO_CACHE_DIR: turboCacheDir() };
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      turboArgs.unshift("--affected");
      turboEnv["TURBO_SCM_BASE"] = ctx.base;
      mode = `affected base=${ctx.base} changedFiles=${ctx.changed.length}`;
      logMode("unit", "affected", `base=${ctx.base} changed=${ctx.changed.length}; turbo --affected selects per-package test:unit tasks (file-set parity pre-checked)`);
    } else if (ctx.base !== undefined) {
      logMode("unit", "full", `base=${ctx.base} global change ${ctx.globalReason}; running full turbo test:unit (cached where possible)`);
    } else {
      logMode("unit", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }

    const turboResult = await runTurboUnit(turboArgs, turboEnv);
    const turboOk = turboResult.code === 0;
    console.log(`unit: turbo test:unit ${turboOk ? "PASS" : "FAIL"} mode=${mode}`);

    // Affected mode only: repository-wide tests read source/config files from
    // disk, so a change in another package is invisible to turbo --affected
    // package selection (IS-86). They always run, uncached, in affected mode.
    // Full mode already runs every package's test:unit plus Lane B.
    let alwaysFiles: string[] = [];
    let alwaysResult: Awaited<ReturnType<typeof runCmd>> | undefined;
    if (mode.startsWith("affected")) {
      alwaysFiles = repoWideTestFiles(files).filter((file) => !laneB.includes(file));
      if (alwaysFiles.length === 0) {
        fail("affected-mode always-run derivation selected 0 repo-wide tests; refusing to skip the disk-reading tests silently");
      }
      const alwaysStart = Date.now();
      alwaysResult = await runCmd(
        "pnpm",
        [
          "exec",
          "vitest",
          "run",
          "--maxWorkers",
          String(workers),
          "--fileParallelism",
          "--testTimeout",
          "30000",
          "--hookTimeout",
          "60000",
          ...alwaysFiles,
        ],
        { timeoutMs: 900_000 },
      );
      const alwaysSecs = ((Date.now() - alwaysStart) / 1000).toFixed(1);
      console.log(
        `unit: affected mode always-run repo-wide tests=${alwaysFiles.length} duration=${alwaysSecs}s ${alwaysResult.code === 0 ? "PASS" : "FAIL"}`,
      );
    }

    // Lane B always runs uncached (architecture-rules + root tools tests).
    const laneBStart = Date.now();
    const laneBResult = await runCmd(
      "pnpm",
      [
        "exec",
        "vitest",
        "run",
        "--maxWorkers",
        String(workers),
        "--fileParallelism",
        "--testTimeout",
        "30000",
        "--hookTimeout",
        "60000",
        ...laneB,
      ],
      { timeoutMs: 900_000 },
    );
    const laneBSecs = ((Date.now() - laneBStart) / 1000).toFixed(1);
    console.log(`unit: laneB (architecture-rules + tools) files=${laneB.length} duration=${laneBSecs}s ${laneBResult.code === 0 ? "PASS" : "FAIL"}`);

    const failures: string[] = [];
    if (!turboOk) {
      // Turbo's last lines are its own summary and other packages' output, not the failure.
      const names = failingTestNames(turboResult.output);
      failures.push(
        `unit turbo test:unit failed (mode=${mode}, exit=${turboResult.code})\n` +
          `failing tests:\n${names.length > 0 ? names.join("\n") : "(no FAIL lines captured)"}\n` +
          `failed packages' output:\n${failedTaskOutput(turboResult.output) || tailOf(turboResult.output, 60)}`,
      );
    }
    if (alwaysResult !== undefined && alwaysResult.code !== 0) {
      const names = failingTestNames(alwaysResult.output);
      failures.push(
        `unit always-run repo-wide failed (exit=${alwaysResult.code}, files=${alwaysFiles.length})\n` +
          `failing tests:\n${names.length > 0 ? names.join("\n") : "(no FAIL lines captured)"}\n` +
          `last 60 lines:\n${tailOf(alwaysResult.output, 60)}`,
      );
    }
    if (laneBResult.code !== 0) {
      const names = failingTestNames(laneBResult.output);
      failures.push(
        `unit laneB failed (exit=${laneBResult.code}, files=${laneB.length})\n` +
          `failing tests:\n${names.length > 0 ? names.join("\n") : "(no FAIL lines captured)"}\n` +
          `last 60 lines:\n${tailOf(laneBResult.output, 60)}`,
      );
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
