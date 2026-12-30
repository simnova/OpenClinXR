import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix, relative } from "node:path";
import {
  affectedContext,
  type Check,
  fail,
  logMode,
  REPO,
  runCmd,
  runPackagesBuild,
  tailOf,
} from "../lib.js";

/**
 * Coverage generation for the SonarQube Cloud workflow, moved here from the
 * workflow shell loop so the package selection and lcov path rewriting are
 * unit-testable pure functions. This check is deliberately not in the spine
 * ALL list (like mac): a full local spine must not re-run every package test
 * under coverage. Only sonar.yml runs it, via `pnpm spine --only
 * sonar-coverage`. On a pull request it measures coverage only for the
 * packages holding a changed file: a package's coverage comes from its own
 * tests, and the quality gate judges new code only. On main it measures all.
 * It runs the same `test:unit` lists as the unit check; the longer `test`
 * scripts hold tests that need Blender or local caches and cannot pass in CI.
 */

export type CoveragePackage = { name: string; dir: string; testScript: string };

export function hasVitestTest(pkg: CoveragePackage): boolean {
  return pkg.testScript.includes("vitest");
}

/**
 * Packages whose tests run under coverage: every workspace package with a
 * Vitest unit test script (pnpm lists nested `-lib/<folder>` packages too), or
 * only the affected ones when `affectedNames` is given.
 */
export function selectCoveragePackages(
  packages: readonly CoveragePackage[],
  affectedNames: ReadonlySet<string> | undefined,
): CoveragePackage[] {
  return packages
    .filter((pkg) => hasVitestTest(pkg))
    .filter((pkg) => affectedNames === undefined || affectedNames.has(pkg.name))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

/** Names of the packages that hold a changed file (the innermost one, for nested packages). */
export function changedPackageNames(changed: readonly string[], packages: readonly CoveragePackage[]): Set<string> {
  const deepestFirst = [...packages].sort((a, b) => b.dir.length - a.dir.length);
  const names = new Set<string>();
  for (const file of changed) {
    const owner = deepestFirst.find((pkg) => file.startsWith(`${pkg.dir}/`));
    if (owner !== undefined) names.add(owner.name);
  }
  return names;
}

/**
 * Vitest writes SF paths relative to the package (`../` for another package its tests ran); make
 * them repo-relative for SonarQube Cloud, which adds up the records of a file.
 */
export function rewriteLcovPaths(lcov: string, pkgDir: string): string {
  const prefix = pkgDir.endsWith("/") ? pkgDir : `${pkgDir}/`;
  return lcov
    .split("\n")
    .map((line) => {
      if (!line.startsWith("SF:")) return line;
      const path = line.slice(3);
      if (path.startsWith("/") || path.startsWith(prefix)) return line;
      return `SF:${posix.join(prefix, path)}`;
    })
    .join("\n");
}

/** The test files a `test:unit` script names. */
export function unitTestFiles(script: string): string[] {
  return script.split(/\s+/u).filter((token) => /\.test\.[cm]?tsx?$/u.test(token));
}

/** Reads workspace imports from `src/`, so tests that import the built package still credit its source. */
const COVERAGE_CONFIG = "tools/spine/coverage.vitest.config.ts";

/**
 * The coverage vitest arguments for one package. Timeouts are raised for the
 * coverage run only (instrumentation slows asset-heavy tests); package test
 * scripts are unchanged.
 */
export function coverageVitestArgs(pkg: CoveragePackage): string[] {
  const args = [
    "--root",
    ".",
    "--config",
    posix.relative(pkg.dir, COVERAGE_CONFIG),
    "--passWithNoTests",
    "--testTimeout=300000",
    "--hookTimeout=300000",
    "--coverage",
    "--coverage.provider=v8",
    "--coverage.reporter=lcov",
    "--coverage.reportsDirectory=coverage",
  ];
  args.push(...unitTestFiles(pkg.testScript));
  // apps/ui-xr has a test with a hardcoded timeout that v8 instrumentation slows past its limit,
  // and a failed run writes no lcov, so that one test stays out of the coverage run only.
  if (pkg.dir === "apps/ui-xr") {
    args.push("--exclude", "src/the-normal-consumer-replays-and-invalidates-the-frozen-scene.test.ts");
  }
  return args;
}

/** SonarQube Cloud cannot analyse a merge group; the pull request was already judged. */
export function sonarEventSkipsScan(event: string): boolean {
  return event === "merge_group";
}

/**
 * Parse `pnpm ls -r --parseable` (one absolute path per line): workspace
 * package dirs repo-relative, root and node_modules paths excluded. The JSON
 * form of this listing is larger than the command capture cap, so it cannot
 * be parsed reliably here; names and test scripts come from each manifest.
 */
export function workspacePackageDirsFromPnpmOutput(raw: string, repo: string): string[] {
  const dirs: string[] = [];
  for (const line of raw.split("\n")) {
    const path = line.trim();
    if (path.length === 0) continue;
    const dir = relative(repo, path);
    if (dir === "" || dir.startsWith("..")) continue;
    if (dir.split("/").includes("node_modules")) continue;
    dirs.push(dir);
  }
  return dirs.sort((a, b) => a.localeCompare(b));
}

function manifestOf(dir: string): { name: string; testScript: string } | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(REPO, dir, "package.json"), "utf8")) as {
      name?: unknown;
      scripts?: Record<string, unknown>;
    };
    if (typeof parsed.name !== "string" || parsed.name.length === 0) return undefined;
    const test = parsed.scripts?.["test:unit"];
    return { name: parsed.name, testScript: typeof test === "string" ? test : "" };
  } catch {
    return undefined;
  }
}

async function coveragePackages(): Promise<CoveragePackage[]> {
  const listed = await runCmd("pnpm", ["ls", "-r", "--parseable"], { timeoutMs: 120_000 });
  if (listed.code !== 0) fail(`sonar-coverage: pnpm ls -r --parseable exited ${listed.code}\n${tailOf(listed.output, 20)}`);
  const dirs = workspacePackageDirsFromPnpmOutput(listed.output, REPO);
  if (dirs.length === 0) fail("sonar-coverage: pnpm listed no workspace packages; refusing to guess the package list");
  const packages: CoveragePackage[] = [];
  for (const dir of dirs) {
    const manifest = manifestOf(dir);
    if (manifest !== undefined) packages.push({ name: manifest.name, dir, testScript: manifest.testScript });
  }
  return packages;
}

export const sonarCoverageCheck: Check = {
  name: "sonar-coverage",
  risk: "New code lands with no coverage evidence, so the Sonar quality gate judges it blind.",
  run: async () => {
    const event = process.env["SONAR_EVENT"] ?? process.env["GITHUB_EVENT_NAME"] ?? "";
    if (sonarEventSkipsScan(event)) {
      console.log(
        "sonar: notice: merge_group runs report success without a scan; the pull request was already judged (SonarQube Cloud cannot analyse a merge group)",
      );
      return;
    }
    const ctx = affectedContext();
    const packages = await coveragePackages();
    let affectedNames: Set<string> | undefined;
    // A change outside every package (workflows, tools) touches no package's coverage.
    if (ctx.base !== undefined) {
      affectedNames = changedPackageNames(ctx.changed, packages);
      logMode(
        "sonar-coverage",
        "affected",
        `base=${ctx.base} changed=${ctx.changed.length} changedPackages=${affectedNames.size}${ctx.globalReason ? ` globalChange=${ctx.globalReason} (selection unchanged)` : ""}`,
      );
    } else {
      logMode("sonar-coverage", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}; all packages` : "no affected base; all packages");
    }
    const selected = selectCoveragePackages(packages, affectedNames);
    console.log(`sonar-coverage: ${selected.length} package(s) selected for coverage`);
    if (selected.length === 0) {
      mkdirSync(join(REPO, "coverage"), { recursive: true });
      writeFileSync(join(REPO, "coverage", "lcov.info"), "");
      console.log("sonar-coverage: no affected Vitest packages; wrote an empty coverage/lcov.info");
      return;
    }
    const build = await runPackagesBuild(1_200_000);
    if (build.code !== 0) fail(`sonar-coverage: packages:build exited ${build.code}\n${tailOf(build.output, 30)}`);
    const combined: string[] = [];
    const failed: string[] = [];
    for (const pkg of selected) {
      console.log(`sonar-coverage: ${pkg.dir}`);
      let result: Awaited<ReturnType<typeof runCmd>>;
      try {
        result = await runCmd("pnpm", ["exec", "vitest", "run", ...coverageVitestArgs(pkg)], {
          cwd: join(REPO, pkg.dir),
          timeoutMs: 1_800_000,
        });
      } catch (error) {
        failed.push(pkg.dir);
        console.log(`sonar-coverage: FAILED ${pkg.dir}: ${String(error).split("\n")[0]}`);
        continue;
      }
      if (result.code !== 0) {
        failed.push(pkg.dir);
        console.log(tailOf(result.output, 60));
        continue;
      }
      const lcovPath = join(REPO, pkg.dir, "coverage", "lcov.info");
      if (existsSync(lcovPath)) {
        const text = readFileSync(lcovPath, "utf8");
        if (text.length > 0) combined.push(rewriteLcovPaths(text, pkg.dir));
      }
    }
    mkdirSync(join(REPO, "coverage"), { recursive: true });
    const merged = combined.join("\n");
    writeFileSync(join(REPO, "coverage", "lcov.info"), merged.endsWith("\n") || merged === "" ? merged : `${merged}\n`);
    const records = merged.split("\n").filter((line) => line.startsWith("SF:")).length;
    console.log(`sonar-coverage: combined lcov SF records=${records} failedPackages=${failed.length}`);
    // A changed package may have no tests; a full run without a single record means the measuring broke.
    if (records === 0 && affectedNames === undefined) fail("sonar-coverage: no lcov coverage was generated for the selected packages");
    if (failed.length > 0) fail(`sonar-coverage: coverage test run failed in: ${failed.join(", ")}`);
  },
  plant: async () => {
    // (1) Path rewriting: relative paths gain the package prefix, already-prefixed and absolute paths stay.
    const sample = ["SF:src/index.ts", "DA:1,1", "SF:packages/openclinxr/rest/src/a.ts", "SF:/abs/b.ts", "END"].join("\n");
    const rewritten = rewriteLcovPaths(sample, "packages/openclinxr/rest");
    if (rewritten.split("\n")[0] !== "SF:packages/openclinxr/rest/src/index.ts") fail("sonar plant: relative SF path was not prefixed");
    if (!rewritten.includes("SF:packages/openclinxr/rest/src/a.ts")) fail("sonar plant: already-prefixed SF path was changed");
    if (!rewritten.includes("SF:/abs/b.ts")) fail("sonar plant: absolute SF path was changed");
    if (rewriteLcovPaths("SF:../case-approval/src/b.ts", "packages/openclinxr/rest") !== "SF:packages/openclinxr/case-approval/src/b.ts") {
      fail("sonar plant: another package's file was not credited to it");
    }
    if (!rewritten.includes("DA:1,1")) fail("sonar plant: non-SF line was changed");

    // (2) Selection: Vitest packages only; affected mode keeps only affected names; nested -lib dirs are ordinary entries.
    const pkgs: CoveragePackage[] = [
      { name: "root", dir: ".", testScript: "vitest run" },
      { name: "@openclinxr/rest", dir: "packages/openclinxr/rest", testScript: "vitest run" },
      { name: "@openclinxr/rest-lib-thing", dir: "packages/openclinxr/rest-lib/nested", testScript: "vitest run" },
      { name: "@openclinxr/no-tests", dir: "packages/openclinxr/no-tests", testScript: "node check.js" },
      { name: "@openclinxr/no-script", dir: "packages/openclinxr/no-script", testScript: "" },
    ];
    const all = selectCoveragePackages(pkgs, undefined).map((pkg) => pkg.dir);
    if (!all.includes("packages/openclinxr/rest-lib/nested")) fail("sonar plant: nested -lib package missing from the full selection");
    if (all.includes("packages/openclinxr/no-tests") || all.includes("packages/openclinxr/no-script")) {
      fail("sonar plant: a package without a Vitest test script was selected");
    }
    const affected = selectCoveragePackages(pkgs, new Set(["@openclinxr/rest"])).map((pkg) => pkg.name);
    if (affected.join(",") !== "@openclinxr/rest") fail("sonar plant: affected selection kept the wrong packages");
    if (selectCoveragePackages(pkgs, new Set()).length !== 0) fail("sonar plant: empty affected set selected packages");

    // (3) Coverage arguments: lcov always; only the files the unit script names;
    // the ui-xr timeout test only for apps/ui-xr.
    const base = coverageVitestArgs({ name: "x", dir: "packages/openclinxr/x", testScript: "vitest run" });
    if (!base.includes("--coverage.reporter=lcov")) fail("sonar plant: lcov reporter missing");
    const unitOnly = coverageVitestArgs({ name: "x", dir: "packages/openclinxr/x", testScript: "vitest run --root . --testTimeout 30000 src/a.test.ts src/b.test.tsx" });
    if (unitOnly.slice(-2).join() !== "src/a.test.ts,src/b.test.tsx" || unitOnly.includes("30000")) fail("sonar plant: the unit script's files were not the ones measured");
    const uiXr = coverageVitestArgs({ name: "@openclinxr/ui-xr", dir: "apps/ui-xr", testScript: "vitest run" });
    if (!uiXr.includes("src/the-normal-consumer-replays-and-invalidates-the-frozen-scene.test.ts")) {
      fail("sonar plant: ui-xr coverage exclude missing");
    }
    if (base.includes("src/the-normal-consumer-replays-and-invalidates-the-frozen-scene.test.ts")) {
      fail("sonar plant: ui-xr exclude leaked into another package");
    }

    // (4) Merge groups skip the scan; other events run coverage.
    if (!sonarEventSkipsScan("merge_group")) fail("sonar plant: merge_group did not skip the scan");
    if (sonarEventSkipsScan("pull_request") || sonarEventSkipsScan("push")) fail("sonar plant: a judging event skipped the scan");

    // (5) pnpm listing: root and node_modules paths excluded, paths relativized.
    const listed = workspacePackageDirsFromPnpmOutput(
      [REPO, join(REPO, "packages/openclinxr/rest"), join(REPO, "node_modules/.pnpm/x/node_modules/y"), ""].join("\n"),
      REPO,
    );
    if (listed.length !== 1 || listed[0] !== "packages/openclinxr/rest") fail("sonar plant: pnpm listing parse kept the root or lost a package");
    if (workspacePackageDirsFromPnpmOutput("", REPO).length !== 0) fail("sonar plant: empty pnpm listing parsed to packages");
  },
};
