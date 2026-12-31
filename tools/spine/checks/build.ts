import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  affectedContext,
  affectedPackagesForScript,
  type Check,
  dependenciesClosure,
  fail,
  logMode,
  packageForFile,
  runCmd,
  runPackagesBuild,
  runTurboBuild,
  tailOf,
  tmpDir,
  type WorkspacePackage,
  workspacePackagesOrEmpty,
} from "../lib.js";
import { repoWideTestFiles } from "../repo-wide-tests.js";
import { includedTestFiles } from "./unit.js";

/**
 * Turbo build filters for an affected run: the diff-affected build packages
 * plus every workspace package owning a repo-wide (always-run) test that can
 * pull a build into the run — its own `build` script, or a build script on a
 * (transitive) workspace dependency.
 *
 * `runTurboBuild` passes each name as `turbo run build --filter=<pkg>`, and
 * the `build` task declares `dependsOn: ["^build", ...]` (turbo.json), so
 * filtering an owner also builds its declared workspace dependencies (e.g.
 * `@openclinxr/xr-sync-server` pulls in `@openclinxr/xr-sync-client`, and
 * `@openclinxr/ui-xr-iwsdk-spike` pulls in `@openclinxr/iwsdk-spike`).
 * Without the owners, a diff that touches none of them (an apps/api-only
 * change) leaves those `dist/` trees unbuilt on a clean checkout, and the
 * repo-wide tests that affected-mode unit always runs fail against the
 * missing builds.
 */
export function buildTargetsForAffectedRun(
  affectedNames: readonly string[],
  packages: readonly WorkspacePackage[],
  repoWideFiles: readonly string[],
): string[] {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg] as const));
  const targets = new Set<string>(affectedNames);
  const owners = new Set<string>();
  for (const file of repoWideFiles) {
    const owner = packageForFile(file, packages);
    if (owner) owners.add(owner.name);
  }
  for (const name of owners) {
    const closure = dependenciesClosure([name], packages);
    const canPullBuild = [...closure].some((dep) => byName.get(dep)?.scripts.includes("build") ?? false);
    if (canPullBuild) targets.add(name);
  }
  return [...targets].sort((a, b) => Number(a > b) - Number(a < b));
}

async function assertGateRejectsBadFile(): Promise<void> {
  const dir = tmpDir("spine-build-plant-");
  const bad = join(dir, "bad-type.ts");
  writeFileSync(bad, "export const plantedTypeError: number = 'not a number';\n");
  const result = await runCmd("pnpm", ["exec", "tsc", "--noEmit", "--strict", bad], { timeoutMs: 120_000 });
  if (result.code === 0) fail("type gate accepted a file with a type error");
  if (!/error TS\d+/.test(result.output)) {
    fail(`type gate failed for the wrong reason (expected a TS type error, got exit ${result.code})\n${tailOf(result.output, 20)}`);
  }
}

export const buildCheck: Check = {
  name: "build",
  risk: "A clean checkout no longer builds, so nothing can be deployed.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const packages = workspacePackagesOrEmpty();
      // tests/ is not a build input of any package (turbo build inputs exclude
      // it), so a test-helper change alone does not force a full build. Every
      // other code file outside the graph does.
      const plan = affectedPackagesForScript(ctx.changed, packages, "build", { excludeUnknownPrefixes: ["tests/"] });
      if (packages.length === 0 || plan.unknown.length > 0) {
        const why =
          packages.length === 0
            ? "workspace graph unavailable"
            : `changed code outside every package (${plan.unknown.slice(0, 3).join(", ")})`;
        logMode("build", "full", `base=${ctx.base} ${why}; running packages:build`);
      } else {
        // Affected-mode unit always runs the repo-wide tests, so their
        // owners (and, via turbo `^build`, the owners' workspace
        // dependencies) must be built even when the diff touches none of
        // them — otherwise a clean checkout has no `dist/` for those tests
        // to read. When nothing is affected and no repo-wide owner can pull
        // a build, there is still nothing to do.
        const targets = buildTargetsForAffectedRun(plan.names, packages, repoWideTestFiles(includedTestFiles()));
        if (targets.length === 0) {
          logMode("build", "affected", `base=${ctx.base} changed=${ctx.changed.length} no package build affected; nothing to build`);
          return;
        }
        logMode("build", "affected", `base=${ctx.base} changed=${ctx.changed.length} packages=${targets.join(",")}`);
        await runTurboBuild(targets, "build");
        return;
      }
    } else if (ctx.base !== undefined) {
      logMode("build", "full", `base=${ctx.base} global change ${ctx.globalReason}; running packages:build`);
    } else {
      logMode("build", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    const result = await runPackagesBuild(1_200_000);
    if (result.code !== 0) fail(`packages:build exited ${result.code}\n${tailOf(result.output)}`);
  },
  plant: async () => {
    // Planted break (PLAN Stage 1): a type error in a runtime package must fail the build gate.
    await assertGateRejectsBadFile();
  },
};
