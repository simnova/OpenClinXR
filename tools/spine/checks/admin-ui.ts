import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  REPO,
  affectedBase,
  changedFilesSince,
  type Check,
  type RunResult,
  fail,
  runCmd,
  tailOf,
  touchesRootConfig,
} from "../lib.js";

const PACKAGES = [
  { name: "@openclinxr/ui-route-admin", dir: "packages/openclinxr/ui-route-admin" },
  { name: "@openclinxr/ui-admin", dir: "apps/ui-admin" },
  { name: "@openclinxr/model-vetting-studio", dir: "apps/arena/model-vetting-studio" },
] as const;

type AdminPackage = (typeof PACKAGES)[number];

/** .test.tsx only: each package's .test.ts files already run in the unit check. */
function tsxFiles(dir: string): string[] {
  const prefix = `${dir}/`;
  return execFileSync("git", ["ls-files", dir], { cwd: REPO, encoding: "utf8" })
    .split("\n")
    .filter((file) => file.startsWith(prefix) && file.endsWith(".test.tsx"))
    .map((file) => file.slice(prefix.length))
    .sort();
}

/** jsdom prints this for antd pseudo-elements; it is noise, not a failure. */
function clean(output: string): string {
  return output
    .split("\n")
    .filter((line) => !line.includes("Not implemented: Window's getComputedStyle()"))
    .join("\n");
}

function ranTestFiles(output: string): number {
  const match = /Test Files[^\n]*\((\d+)\)/.exec(clean(output));
  return match?.[1] ? Number(match[1]) : 0;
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
    const base = affectedBase();
    let selected: AdminPackage[] = [...PACKAGES];
    let mode = "full";
    let everyPackage = true;
    if (base !== undefined) {
      const changed = changedFilesSince(base);
      if (touchesRootConfig(changed)) {
        mode = `affected base=${base} touches a root config; full`;
        console.log(`admin-ui: mode=${mode}`);
      } else {
        selected = PACKAGES.filter((pkg) => changed.some((file) => file.startsWith(`${pkg.dir}/`)));
        mode = `affected base=${base} changedFiles=${changed.length} packages=${selected.map((pkg) => pkg.name).join(",") || "none"}`;
        console.log(`admin-ui: mode=${mode}`);
        if (selected.length === 0) {
          console.log("admin-ui: no admin-ui package affected; skipping .test.tsx files");
          return;
        }
        everyPackage = false;
      }
    }
    if (base !== undefined) {
      // Pre-push runs this check alone; the suites import workspace dist, so build it (cached) first.
      const build = await runCmd("pnpm", ["packages:build"], { timeoutMs: 900_000 });
      if (build.code !== 0) fail(`packages:build failed before admin-ui\n${tailOf(build.output, 30)}`);
    }
    const plan = selected
      .map((pkg) => ({ pkg, files: tsxFiles(pkg.dir) }))
      .filter((entry) => entry.files.length > 0);
    const expected = plan.reduce((sum, entry) => sum + entry.files.length, 0);
    if (expected < 50 && everyPackage) {
      fail(`suspiciously few .test.tsx files listed: ${expected} (full mode needs at least 50)`);
    }
    let totalRan = 0;
    const failures: string[] = [];
    for (const { pkg, files } of plan) {
      const result = await runPackage(pkg, files);
      const ran = ranTestFiles(result.output);
      totalRan += ran;
      console.log(`admin-ui: ${pkg.name} files=${files.length} ranTestFiles=${ran} exit=${result.code}`);
      if (result.code !== 0) {
        failures.push(`${pkg.name} vitest exited ${result.code} over ${files.length} .test.tsx files\n${tailOf(clean(result.output), 60)}`);
      }
    }
    if (everyPackage && totalRan < 50) {
      failures.push(`only ${totalRan} .test.tsx files ran (full mode needs at least 50); an empty selection cannot pass`);
    }
    if (totalRan !== expected) {
      failures.push(`ran ${totalRan} of ${expected} selected .test.tsx files (mode=${mode}); a partial or empty selection cannot pass`);
    }
    if (failures.length > 0) fail(failures.join("\n"));
  },
  plant: async () => {
    // Planted break: a failing .test.tsx inside one admin package must be reported by the same runner.
    const pkg = PACKAGES[1];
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
