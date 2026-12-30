import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  coverageVitestArgs,
  rewriteLcovPaths,
  changedPackageNames,
  selectCoveragePackages,
  sonarEventSkipsScan,
  workspacePackageDirsFromPnpmOutput,
  type CoveragePackage,
} from "./sonar.js";
import { REPO } from "../lib.js";

describe("rewriteLcovPaths", () => {
  it("credits a file of another package to that package", () => {
    expect(rewriteLcovPaths("SF:../case-approval/src/b.ts", "packages/openclinxr/rest")).toBe("SF:packages/openclinxr/case-approval/src/b.ts");
  });

  it("prefixes relative SF paths with the package dir", () => {
    const out = rewriteLcovPaths("SF:src/index.ts\nDA:1,1", "packages/openclinxr/rest");
    expect(out.split("\n")[0]).toBe("SF:packages/openclinxr/rest/src/index.ts");
    expect(out).toContain("DA:1,1");
  });

  it("leaves already-prefixed and absolute SF paths unchanged", () => {
    const out = rewriteLcovPaths("SF:packages/openclinxr/rest/src/a.ts\nSF:/abs/b.ts", "packages/openclinxr/rest");
    expect(out).toBe("SF:packages/openclinxr/rest/src/a.ts\nSF:/abs/b.ts");
  });

  it("prefixes a path that only shares a name prefix with the package dir (prepared awk semantics)", () => {
    // Vitest SF paths are package-relative, so a repo-relative sibling path should not occur;
    // the rewrite keeps the prepared plain-prefix behaviour rather than inventing a smarter one.
    const out = rewriteLcovPaths("SF:packages/openclinxr/rest-extra/a.ts", "packages/openclinxr/rest");
    expect(out).toBe("SF:packages/openclinxr/rest/packages/openclinxr/rest-extra/a.ts");
  });
});

describe("selectCoveragePackages", () => {
  const pkgs: CoveragePackage[] = [
    { name: "@openclinxr/rest", dir: "packages/openclinxr/rest", testScript: "vitest run" },
    { name: "@openclinxr/lib-nested", dir: "packages/openclinxr/some-lib/nested", testScript: "vitest run" },
    { name: "@openclinxr/no-tests", dir: "packages/openclinxr/no-tests", testScript: "node check.js" },
    { name: "@openclinxr/no-script", dir: "packages/openclinxr/no-script", testScript: "" },
  ];

  it("full mode keeps every Vitest package including nested -lib dirs, sorted by dir", () => {
    expect(selectCoveragePackages(pkgs, undefined).map((p) => p.dir)).toEqual([
      "packages/openclinxr/rest",
      "packages/openclinxr/some-lib/nested",
    ]);
  });

  it("affected mode keeps only affected names", () => {
    expect(selectCoveragePackages(pkgs, new Set(["@openclinxr/lib-nested"])).map((p) => p.name)).toEqual(["@openclinxr/lib-nested"]);
    expect(selectCoveragePackages(pkgs, new Set())).toEqual([]);
  });
});

describe("changedPackageNames", () => {
  const pkg = (dir: string) => ({ name: dir, dir, testScript: "vitest run" });
  const packages = [pkg("packages/openclinxr/rest"), pkg("packages/openclinxr/rest-lib/routes"), pkg("packages/openclinxr/stations"), pkg("packages/openclinxr/stations/room")];

  it("names the innermost package of each changed file and nothing that merely depends on it", () => {
    expect([...changedPackageNames(["packages/openclinxr/rest-lib/routes/src/a.ts", "packages/openclinxr/stations/room/src/b.ts"], packages)]).toEqual([
      "packages/openclinxr/rest-lib/routes",
      "packages/openclinxr/stations/room",
    ]);
  });

  it("names no package for files outside every package", () => {
    expect(changedPackageNames([".github/workflows/ci.yml", "tools/spine/run.ts", "packages/openclinxr/rest.md"], packages).size).toBe(0);
  });
});

describe("coverageVitestArgs", () => {
  it("reads source files, so a package tested through its build is credited", () => {
    const args = coverageVitestArgs({ name: "x", dir: "packages/openclinxr/rest-lib/part", testScript: "vitest run" });
    expect(args[args.indexOf("--config") + 1]).toBe("../../../../tools/spine/coverage.vitest.config.ts");
  });

  it("always requests v8 lcov into the package coverage dir", () => {
    const args = coverageVitestArgs({ name: "x", dir: "packages/openclinxr/x", testScript: "vitest run" });
    expect(args).toContain("--coverage");
    expect(args).toContain("--coverage.provider=v8");
    expect(args).toContain("--coverage.reporter=lcov");
    expect(args).toContain("--coverage.reportsDirectory=coverage");
  });

  it("measures exactly the files the unit script names, so integration and Blender tests stay out", () => {
    const args = coverageVitestArgs({
      name: "x",
      dir: "packages/openclinxr/x",
      testScript: "vitest run --root . --testTimeout 30000 src/a.test.ts src/b.test.tsx",
    });
    expect(args.filter((arg) => arg.includes(".test."))).toEqual(["src/a.test.ts", "src/b.test.tsx"]);
    expect(args).not.toContain("30000");
  });

  it("excludes the ui-xr timeout-sensitive test only for apps/ui-xr", () => {
    const uiXr = coverageVitestArgs({ name: "@openclinxr/ui-xr", dir: "apps/ui-xr", testScript: "vitest run" });
    expect(uiXr).toContain("src/the-normal-consumer-replays-and-invalidates-the-frozen-scene.test.ts");
    const other = coverageVitestArgs({ name: "x", dir: "apps/api", testScript: "vitest run" });
    expect(other).not.toContain("src/the-normal-consumer-replays-and-invalidates-the-frozen-scene.test.ts");
  });
});

describe("sonarEventSkipsScan", () => {
  it("skips only merge_group (the pull request was already judged)", () => {
    expect(sonarEventSkipsScan("merge_group")).toBe(true);
    expect(sonarEventSkipsScan("pull_request")).toBe(false);
    expect(sonarEventSkipsScan("push")).toBe(false);
    expect(sonarEventSkipsScan("workflow_dispatch")).toBe(false);
    expect(sonarEventSkipsScan("")).toBe(false);
  });
});

describe("workspacePackageDirsFromPnpmOutput", () => {
  it("relativizes parseable paths and excludes the root and node_modules entries", () => {
    const raw = [
      REPO,
      join(REPO, "packages/openclinxr/rest"),
      join(REPO, "packages/openclinxr/some-lib/nested"),
      join(REPO, "node_modules/.pnpm/@scope+pkg/node_modules/@scope/pkg"),
      join(REPO, "apps/api/node_modules/dep"),
      "",
    ].join("\n");
    expect(workspacePackageDirsFromPnpmOutput(raw, REPO)).toEqual([
      "packages/openclinxr/rest",
      "packages/openclinxr/some-lib/nested",
    ]);
  });

  it("returns no packages for empty output (the caller refuses an empty listing)", () => {
    expect(workspacePackageDirsFromPnpmOutput("", REPO)).toEqual([]);
    expect(workspacePackageDirsFromPnpmOutput("\n\n", REPO)).toEqual([]);
  });
});
