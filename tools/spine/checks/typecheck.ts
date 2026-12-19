import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { affectedBase, changedFilesSince, type Check, fail, runCmd, tailOf, tmpDir, touchesRootConfig } from "../lib.js";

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
  return filters.sort();
}

export const typecheckCheck: Check = {
  name: "typecheck",
  risk: "A change in one package breaks another package that uses it.",
  run: async () => {
    const turboCacheDir = process.env["TURBO_CACHE_DIR"] || `${process.env["HOME"] ?? ""}/.cache/openclinxr/turbo`;
    const base = affectedBase();
    if (base !== undefined && !touchesRootConfig(changedFilesSince(base))) {
      console.log(`typecheck: SPINE_AFFECTED_BASE=${base}; running packages:typecheck:affected`);
      const affected = await runCmd("pnpm", ["packages:typecheck:affected"], {
        timeoutMs: 1_200_000,
        env: {
          TURBO_TELEMETRY_DISABLED: "1",
          DO_NOT_TRACK: "1",
          TURBO_SCM_BASE: base,
          TURBO_CACHE_DIR: turboCacheDir,
        },
      });
      if (affected.code !== 0) fail(`packages:typecheck:affected exited ${affected.code}\n${tailOf(affected.output)}`);
      return;
    }
    if (base !== undefined) console.log(`typecheck: SPINE_AFFECTED_BASE=${base} touches a root config; running the full typecheck`);
    const result = await runCmd(
      "pnpm",
      ["exec", "turbo", "run", "typecheck", ...nonEvidenceTypecheckFilters()],
      {
        timeoutMs: 1_200_000,
        env: {
          TURBO_TELEMETRY_DISABLED: "1",
          DO_NOT_TRACK: "1",
          TURBO_CACHE_DIR: turboCacheDir,
        },
      },
    );
    if (result.code !== 0) fail(`typecheck exited ${result.code}\n${tailOf(result.output)}`);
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
