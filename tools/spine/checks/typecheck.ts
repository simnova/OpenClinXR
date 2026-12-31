import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  affectedContext,
  affectedPackagesForScript,
  type Check,
  fail,
  logMode,
  runCmd,
  tailOf,
  tmpDir,
  turboCacheDir,
  withTurboMutex,
  workspacePackagesOrEmpty,
} from "../lib.js";

function nonEvidenceTypecheckFilters(): string[] {
  const out = execFileSync("git", ["ls-files", "packages/*/package.json", "apps/*/package.json"], {
    encoding: "utf8",
  });
  const filters: string[] = [];
  for (const file of out.split("\n").filter(Boolean)) {
    if (file.includes("-evidence")) continue;
    try {
      const pkg = JSON.parse(readFileSync(file, "utf8")) as { name?: unknown; scripts?: Record<string, string> };
      if (typeof pkg.name === "string" && pkg.scripts?.["typecheck"]) filters.push(`--filter=${pkg.name}`);
    } catch {
      // unreadable manifest: the build check owns that failure
    }
  }
  if (filters.length === 0) fail("no non-evidence packages with a typecheck script found");
  return filters.sort((a, b) => Number(a > b) - Number(a < b));
}

async function runTurboTypecheck(filters: string[], label: string): Promise<void> {
  // Serialised with every other turbo invocation (see withTurboMutex in lib.ts).
  const result = await withTurboMutex(() =>
    runCmd("pnpm", ["exec", "turbo", "run", "typecheck", ...filters], {
      timeoutMs: 1_200_000,
      env: { TURBO_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1", TURBO_CACHE_DIR: turboCacheDir() },
    }),
  );
  if (result.code !== 0) fail(`${label} exited ${result.code}\n${tailOf(result.output)}`);
}

/** The tools folder is no package, so Turbo's typecheck never reaches it: its settings, and the rule against loosening them. */
async function typecheckTools(): Promise<void> {
  const scripts = ["typecheck:strict", "typecheck:relaxed", "typecheck:guardrails"];
  const results = await Promise.all(scripts.map((script) => runCmd("pnpm", [script], { timeoutMs: 300_000 })));
  const failures = results.flatMap((result, i) => (result.code === 0 ? [] : [`pnpm ${scripts[i]} exited ${result.code}\n${tailOf(result.output, 40)}`]));
  if (failures.length > 0) fail(failures.join("\n"));
}

export const typecheckCheck: Check = {
  name: "typecheck",
  risk: "A change in one package breaks another package that uses it.",
  run: async () => {
    await typecheckTools();
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const packages = workspacePackagesOrEmpty();
      const plan = affectedPackagesForScript(ctx.changed, packages, "typecheck");
      // Full mode deliberately excludes -evidence packages; affected mode
      // keeps that exclusion so the two modes gate the same set.
      const names = plan.names.filter((name) => !name.includes("-evidence"));
      if (packages.length === 0 || plan.unknown.length > 0) {
        const why =
          packages.length === 0
            ? "workspace graph unavailable"
            : `changed code outside every package (${plan.unknown.slice(0, 3).join(", ")})`;
        logMode("typecheck", "full", `base=${ctx.base} ${why}; running the full typecheck`);
      } else if (names.length === 0) {
        logMode("typecheck", "affected", `base=${ctx.base} changed=${ctx.changed.length} no typechecked package affected; nothing to typecheck`);
        return;
      } else {
        logMode("typecheck", "affected", `base=${ctx.base} changed=${ctx.changed.length} packages=${names.join(",")}`);
        await runTurboTypecheck(
          names.map((name) => `--filter=${name}`),
          "typecheck (affected)",
        );
        return;
      }
    } else if (ctx.base !== undefined) {
      logMode("typecheck", "full", `base=${ctx.base} global change ${ctx.globalReason}; running the full typecheck`);
    } else {
      logMode("typecheck", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    await runTurboTypecheck(nonEvidenceTypecheckFilters(), "typecheck");
  },
  plant: async () => {
    const dir = tmpDir("spine-typecheck-plant-");
    const bad = join(dir, "bad-type.ts");
    writeFileSync(bad, "export function planted(): string { return 42 as unknown as number; }\n");
    const result = await runCmd("pnpm", ["exec", "tsc", "--noEmit", "--strict", bad], { timeoutMs: 120_000 });
    if (result.code === 0) fail("typecheck gate accepted a file with a type error");
    if (!/error TS\d+/.test(result.output)) {
      fail(`typecheck gate failed for the wrong reason (expected a TS type error, got exit ${result.code})\n${tailOf(result.output, 20)}`);
    }
  },
};
