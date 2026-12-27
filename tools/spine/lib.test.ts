import { describe, expect, it } from "vitest";
import {
  affectedPackageNames,
  affectedPackagesForScript,
  dependenciesClosure,
  dependentsClosure,
  globalChangeReason,
  isGlobalFile,
  isInertFile,
  packageForFile,
  pythonRelevantFile,
  relevanceForTargets,
  touchesRootConfig,
  unknownCodeFiles,
  type WorkspacePackage,
} from "./lib.js";

// Graph shape: leaf <- mid <- top, plus an unrelated package and a hub app
// that depends on mid (the admin-ui dependent pattern).
const leaf: WorkspacePackage = { name: "@x/leaf", dir: "packages/leaf", dependencies: [], scripts: ["build", "typecheck"] };
const mid: WorkspacePackage = { name: "@x/mid", dir: "packages/mid", dependencies: ["@x/leaf"], scripts: ["build"] };
const top: WorkspacePackage = { name: "@x/top", dir: "packages/top", dependencies: ["@x/mid"], scripts: ["build", "typecheck"] };
const other: WorkspacePackage = { name: "@x/other", dir: "packages/other", dependencies: [], scripts: ["build", "typecheck"] };
const app: WorkspacePackage = { name: "@x/app", dir: "apps/app", dependencies: ["@x/mid", "@x/other"], scripts: ["build", "typecheck"] };
const PACKAGES: WorkspacePackage[] = [leaf, mid, top, other, app];

describe("global files force a full run", () => {
  it("treats root configs, lockfile, workspace and turbo config as global", () => {
    for (const file of [
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "turbo.json",
      "package.json",
      "biome.json",
      "tsconfig.base.json",
      "mise.toml",
      ".gitignore",
    ]) {
      expect(isGlobalFile(file), file).toBe(true);
    }
  });

  it("treats any package manifest, tsconfig and vitest/vite config as global", () => {
    for (const file of [
      "packages/openclinxr/xr-scene/package.json",
      "apps/ui-admin/package.json",
      "packages/openclinxr/xr-scene/tsconfig.json",
      "packages/openclinxr/xr-scene/tsconfig.vitest.json",
      "vitest.config.ts",
      "apps/ui-admin/vitest.config.ts",
      "apps/ui-xr/vite.config.ts",
    ]) {
      expect(isGlobalFile(file), file).toBe(true);
    }
  });

  it("treats spine and workflow changes as global", () => {
    expect(isGlobalFile("tools/spine/lib.ts")).toBe(true);
    expect(isGlobalFile("tools/spine/checks/unit.ts")).toBe(true);
    expect(isGlobalFile(".github/workflows/ci.yml")).toBe(true);
    expect(isGlobalFile(".githooks/pre-push")).toBe(true);
  });

  it("does not treat ordinary source, docs or tests as global", () => {
    for (const file of [
      "packages/openclinxr/session-state/src/index.ts",
      "apps/ui-admin/src/App.tsx",
      "docs/progress.html",
      "tests/openclinxr/helpers/assembled-exam-harness.ts",
      "tools/openclinxr/asset-pipeline/skin/case-skin/build.py",
    ]) {
      expect(isGlobalFile(file), file).toBe(false);
    }
  });

  it("names the first global file and answers touchesRootConfig from it", () => {
    expect(globalChangeReason(["packages/a/src/x.ts", "pnpm-lock.yaml"])).toBe("pnpm-lock.yaml");
    expect(globalChangeReason(["packages/a/src/x.ts"])).toBeUndefined();
    expect(touchesRootConfig(["turbo.json"])).toBe(true);
    expect(touchesRootConfig([])).toBe(false);
  });
});

describe("workspace graph selection", () => {
  it("maps a file to its deepest containing package", () => {
    expect(packageForFile("packages/mid/src/x.ts", PACKAGES)?.name).toBe("@x/mid");
    expect(packageForFile("apps/app/src/x.tsx", PACKAGES)?.name).toBe("@x/app");
    expect(packageForFile("tools/x.ts", PACKAGES)).toBeUndefined();
    expect(packageForFile("packages/mid", PACKAGES)).toBeUndefined();
  });

  it("includes transitive dependents, not only the changed package", () => {
    const affected = affectedPackageNames(["packages/leaf/src/x.ts"], PACKAGES);
    expect([...affected].sort()).toEqual(["@x/app", "@x/leaf", "@x/mid", "@x/top"]);
    expect(affected.has("@x/other")).toBe(false);
  });

  it("computes dependency closure downwards from a target", () => {
    expect([...dependenciesClosure(["@x/app"], PACKAGES)].sort()).toEqual(["@x/app", "@x/leaf", "@x/mid", "@x/other"]);
    expect([...dependentsClosure(["@x/leaf"], PACKAGES)].sort()).toEqual(["@x/app", "@x/leaf", "@x/mid", "@x/top"]);
  });

  it("selects affected packages that declare the script, including dependents", () => {
    const plan = affectedPackagesForScript(["packages/leaf/src/x.ts"], PACKAGES, "build");
    expect(plan.names).toEqual(["@x/app", "@x/leaf", "@x/mid", "@x/top"]);
    expect(plan.unknown).toEqual([]);
    const typecheck = affectedPackagesForScript(["packages/leaf/src/x.ts"], PACKAGES, "typecheck");
    expect(typecheck.names).toEqual(["@x/app", "@x/leaf", "@x/top"]);
  });

  it("reports docs-only changes as affecting no package, with nothing unknown", () => {
    const plan = affectedPackagesForScript(["README.md", "docs/progress.html"], PACKAGES, "build");
    expect(plan.names).toEqual([]);
    expect(plan.unknown).toEqual([]);
  });

  it("flags code outside every package as unknown, except excluded prefixes", () => {
    expect(unknownCodeFiles(["tools/openclinxr/x.ts", "packages/mid/src/x.ts", "notes.md"], PACKAGES)).toEqual(["tools/openclinxr/x.ts"]);
    const plan = affectedPackagesForScript(["tests/helpers/harness.ts"], PACKAGES, "build", { excludeUnknownPrefixes: ["tests/"] });
    expect(plan.unknown).toEqual([]);
  });
});

describe("relevance for integration checks", () => {
  it("runs when a dependency of the target changes, even outside the target directory", () => {
    const rel = relevanceForTargets(["packages/leaf/src/x.ts"], PACKAGES, ["@x/app"]);
    expect(rel.relevant).toBe(true);
    expect(rel.reason).toContain("@x/leaf");
  });

  it("skips when only an unrelated package changes", () => {
    // top is not a dependency of app, so an app-only check is unaffected.
    const rel = relevanceForTargets(["packages/top/src/x.ts"], PACKAGES, ["@x/app"]);
    expect(rel.relevant).toBe(false);
  });

  it("treats unknown code and explicit extra prefixes as relevant, docs as inert", () => {
    expect(relevanceForTargets(["tests/helpers/harness.ts"], PACKAGES, ["@x/app"]).relevant).toBe(true);
    expect(relevanceForTargets([".openclinxr/evidence/factory-run/multi-case-rollup.json"], PACKAGES, ["@x/app"], {
      extraPrefixes: [".openclinxr/evidence/factory-run/"],
    }).relevant).toBe(true);
    expect(relevanceForTargets(["README.md", "docs/progress.html"], PACKAGES, ["@x/app"]).relevant).toBe(false);
    expect(isInertFile("docs/site/x.html")).toBe(true);
    expect(isInertFile("packages/mid/README.md")).toBe(true);
    expect(isInertFile("packages/mid/src/x.ts")).toBe(false);
  });
});

describe("python relevance", () => {
  it("runs python for python, tools and shipped-asset changes only", () => {
    expect(pythonRelevantFile("tools/openclinxr/asset-pipeline/skin/x.py")).toBe(true);
    expect(pythonRelevantFile("packages/openclinxr/factory-stations/src/body_param/stage.py")).toBe(true);
    expect(pythonRelevantFile("apps/ui-xr/public/generated-humanoids/x.glb")).toBe(true);
    expect(pythonRelevantFile("tools/openclinxr/evidence/promote.ts")).toBe(true);
    expect(pythonRelevantFile("packages/openclinxr/session-state/src/index.ts")).toBe(false);
    expect(pythonRelevantFile("apps/ui-admin/src/App.tsx")).toBe(false);
  });
});
