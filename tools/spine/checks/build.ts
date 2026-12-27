import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  affectedContext,
  affectedPackagesForScript,
  type Check,
  fail,
  logMode,
  runCmd,
  runTurboBuild,
  tailOf,
  tmpDir,
  workspacePackagesOrEmpty,
} from "../lib.js";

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
      } else if (plan.names.length === 0) {
        logMode("build", "affected", `base=${ctx.base} changed=${ctx.changed.length} no package build affected; nothing to build`);
        return;
      } else {
        logMode("build", "affected", `base=${ctx.base} changed=${ctx.changed.length} packages=${plan.names.join(",")}`);
        await runTurboBuild(plan.names, "build");
        return;
      }
    } else if (ctx.base !== undefined) {
      logMode("build", "full", `base=${ctx.base} global change ${ctx.globalReason}; running packages:build`);
    } else {
      logMode("build", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    const result = await runCmd("pnpm", ["packages:build"], { timeoutMs: 1_200_000 });
    if (result.code !== 0) fail(`packages:build exited ${result.code}\n${tailOf(result.output)}`);
  },
  plant: async () => {
    // Planted break (PLAN Stage 1): a type error in a runtime package must fail the build gate.
    await assertGateRejectsBadFile();
  },
};
