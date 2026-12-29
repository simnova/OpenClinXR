import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  affectedContext,
  affectedPackageNames,
  type Check,
  fail,
  logMode,
  REPO,
  type RunResult,
  runCmd,
  tailOf,
  turboCacheDir,
  unknownCodeFiles,
  workspacePackagesOrEmpty,
} from "../lib.js";
import { failedTaskOutput } from "./unit.js";

type AdminPackage = { name: string; dir: string };

/** The private parts of the admin packages (`ui-…-lib/<part>`), so a test moved into a part is still run here. */
function adminParts(): AdminPackage[] {
  return execFileSync("git", ["ls-files", "packages/openclinxr/ui-*-lib/*/package.json"], { cwd: REPO, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((manifest) => ({ name: (JSON.parse(readFileSync(join(REPO, manifest), "utf8")) as { name: string }).name, dir: dirname(manifest) }))
    .filter((part) => tsxFiles(part.dir).length > 0);
}

const PLANT_PACKAGE: AdminPackage = { name: "@openclinxr/ui-route-admin", dir: "packages/openclinxr/ui-route-admin" };
const PACKAGES: readonly AdminPackage[] = [
  { name: "@openclinxr/ui-recipe-view", dir: "packages/openclinxr/ui-recipe-view" },
  PLANT_PACKAGE,
  { name: "@openclinxr/ui-admin", dir: "apps/ui-admin" },
  { name: "@openclinxr/model-vetting-studio", dir: "apps/arena/model-vetting-studio" },
  ...adminParts(),
];

/** .test.tsx only: each package's .test.ts files already run in the unit check. */
function tsxFiles(dir: string): string[] {
  const prefix = `${dir}/`;
  return execFileSync("git", ["ls-files", dir], { cwd: REPO, encoding: "utf8" })
    .split("\n")
    .filter((file) => file.startsWith(prefix) && file.endsWith(".test.tsx"))
    .map((file) => file.slice(prefix.length))
    .sort();
}

/** jsdom's pseudo-element notice and antd's deprecation notices are noise; hundreds of them hid a failing test's name. */
function clean(output: string): string {
  return output
    .split("\n")
    .filter((line) => !line.includes("Not implemented: Window's getComputedStyle()") && !/Warning: \[antd: .*deprecated/.test(line))
    .join("\n");
}

async function runPackage(pkg: AdminPackage, files: string[]): Promise<RunResult> {
  return runCmd("pnpm", ["--filter", pkg.name, "exec", "vitest", "run", "--root", ".", ...files], {
    timeoutMs: 900_000,
  });
}

export const adminUiCheck: Check = {
  name: "admin-ui",
  risk: "The case authoring and faculty admin screens break with no test run to catch it.",
  run: async () => {
    const ctx = affectedContext();
    let selected: AdminPackage[] = [...PACKAGES];
    let mode = "full";
    let useAffected = false;
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const packages = workspacePackagesOrEmpty();
      if (packages.length === 0) {
        mode = `affected base=${ctx.base} workspace graph unavailable; full`;
        logMode("admin-ui", "full", mode);
      } else {
        const unknown = unknownCodeFiles(ctx.changed, packages);
        if (unknown.length > 0) {
          mode = `affected base=${ctx.base} changed code outside the workspace graph (${unknown.slice(0, 3).join(", ")}); all admin packages`;
          logMode("admin-ui", "affected", mode);
        } else {
          // Dependents, not only the changed package: these suites resolve
          // workspace deps through dist, so a dependency change can break
          // them without any file in the admin directory changing.
          const affected = affectedPackageNames(ctx.changed, packages);
          selected = PACKAGES.filter((pkg) => affected.has(pkg.name));
          mode = `affected base=${ctx.base} changed=${ctx.changed.length} packages=${selected.map((pkg) => pkg.name).join(",") || "none"}`;
          if (selected.length === 0) {
            logMode("admin-ui", "skipped", mode);
            console.log("admin-ui: no admin-ui package or dependency affected; skipping .test.tsx files");
            return;
          }
          logMode("admin-ui", "affected", mode);
          useAffected = true;
        }
      }
    } else if (ctx.base !== undefined) {
      mode = `affected base=${ctx.base} global change ${ctx.globalReason}; full`;
      logMode("admin-ui", "full", mode);
    } else {
      logMode("admin-ui", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }

    // Safety: ensure the expected .test.tsx set is present (full mode guard).
    const allTsxPlan = PACKAGES.map((pkg) => ({ pkg, files: tsxFiles(pkg.dir) })).filter((entry) => entry.files.length > 0);
    const allTsxCount = allTsxPlan.reduce((sum, entry) => sum + entry.files.length, 0);
    if (allTsxCount < 50) {
      fail(`suspiciously few .test.tsx files listed: ${allTsxCount} (full mode needs at least 50)`);
    }

    // Failed suites only: runCmd keeps the last 60,000 characters, and passing suites pushed the error out.
    const turboArgs = ["exec", "turbo", "run", "test:unit", "--output-logs=errors-only", ...PACKAGES.flatMap((pkg) => ["--filter", pkg.name]), "--concurrency", "4"];
    const turboEnv: Record<string, string> = { TURBO_CACHE_DIR: turboCacheDir() };
    if (useAffected && ctx.base !== undefined) {
      turboArgs.push("--affected");
      turboEnv["TURBO_SCM_BASE"] = ctx.base;
    }
    console.log(`admin-ui: running turbo test:unit for ${PACKAGES.map((p) => p.name).join(", ")} (${mode})`);
    const result = await runCmd("pnpm", turboArgs, { timeoutMs: 900_000, env: turboEnv });
    if (result.code !== 0) {
      fail(`admin-ui turbo test:unit failed (mode=${mode}, exit=${result.code})\n${failedTaskOutput(clean(result.output)) || tailOf(clean(result.output), 60)}`);
    }
    console.log(`admin-ui: turbo test:unit PASS (mode=${mode}, tsxFilesTracked=${allTsxCount})`);
  },
  plant: async () => {
    // Planted break: a failing .test.tsx inside one admin package must be reported by the same runner.
    const pkg = PLANT_PACKAGE;
    const rel = "src/spine-admin-ui-plant.test.tsx";
    const planted = join(REPO, pkg.dir, rel);
    try {
      writeFileSync(
        planted,
        [
          'import { expect, it } from "vitest";',
          'it("planted admin-ui failure", () => {',
          "  const element = <div>plant</div>;",
          "  expect(element).toBeTruthy();",
          "  expect(1 + 1).toBe(3);",
          "});",
          "",
        ].join("\n"),
      );
      const result = await runPackage(pkg, [rel]);
      const output = clean(result.output);
      if (result.code === 0) fail("admin-ui runner accepted a failing planted .test.tsx");
      if (!output.includes("planted admin-ui failure")) {
        fail(`admin-ui plant failed for the wrong reason (expected the planted test name in output)\n${tailOf(output, 20)}`);
      }
    } finally {
      rmSync(planted, { force: true });
    }
  },
};
