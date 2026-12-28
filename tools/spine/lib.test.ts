import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  affectedPackageNames,
  affectedPackagesForScript,
  changedFilesSince,
  dependenciesClosure,
  dependentsClosure,
  globalChangeReason,
  isGlobalFile,
  isInertFile,
  packageForFile,
  pythonRelevantFile,
  relevanceForTargets,
  renamedFilesSince,
  touchesRootConfig,
  unknownCodeFiles,
  withTurboMutex,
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

describe("rename-aware changed files", () => {
  it("lists both sides of a rename with --no-renames and detects the rename with detection", () => {
    const dir = mkdtempSync(join(tmpdir(), "spine-rename-"));
    // Git hooks export GIT_DIR etc. to children; without stripping them the
    // temp repo's git (and changedFilesSince/renamedFilesSince, which inherit
    // process.env) would operate on the hook's repository instead.
    const hookVars = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"] as const;
    const savedEnv: Record<string, string | undefined> = Object.fromEntries(hookVars.map((key) => [key, process.env[key]]));
    const env = { ...process.env };
    for (const key of hookVars) {
      delete env[key];
      delete process.env[key];
    }
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
      git("init", "-q");
      git("config", "user.email", "spine-test@example.invalid");
      git("config", "user.name", "spine-test");
      git("config", "commit.gpgsign", "false");
      const oldPath = "packages/old-pkg/src/scenario-promotion-io.ts";
      const newPath = "packages/new-pkg/src/scenario-promotion-io.ts";
      mkdirSync(join(dir, "packages/old-pkg/src"), { recursive: true });
      const body = `${Array.from({ length: 20 }, (_, i) => `export const line${i} = ${i};`).join("\n")}\n`;
      writeFileSync(join(dir, oldPath), body);
      git("add", "-A");
      git("commit", "-q", "-m", "initial");
      mkdirSync(join(dir, "packages/new-pkg/src"), { recursive: true });
      git("mv", oldPath, newPath);
      git("commit", "-q", "-m", "rename");

      const changed = changedFilesSince("HEAD~1", dir);
      expect(changed).toContain(oldPath);
      expect(changed).toContain(newPath);

      const renamed = renamedFilesSince("HEAD~1", dir);
      expect(renamed.length).toBeGreaterThan(0);
      expect(renamed).toContain(newPath);
      expect(renamedFilesSince("HEAD", dir)).toEqual([]);
    } finally {
      for (const key of hookVars) {
        const saved = savedEnv[key];
        if (saved === undefined) delete process.env[key];
        else process.env[key] = saved;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed on a bad ref", () => {
    expect(() => changedFilesSince("spine-no-such-ref-xyz")).toThrow(/not a usable git ref/);
    expect(() => renamedFilesSince("spine-no-such-ref-xyz")).toThrow(/not a usable git ref/);
  });
});

describe("turbo mutex", () => {
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  it("serialises concurrent tasks in acquisition order", async () => {
    let active = 0;
    let max = 0;
    const finished: string[] = [];
    const task = (name: string, delayMs: number) =>
      withTurboMutex(async () => {
        active += 1;
        max = Math.max(max, active);
        await sleep(delayMs);
        active -= 1;
        finished.push(name);
        return name;
      });
    const results = await Promise.all([task("a", 20), task("b", 1), task("c", 5)]);
    expect(results).toEqual(["a", "b", "c"]);
    expect(finished).toEqual(["a", "b", "c"]);
    expect(max).toBe(1);
  });

  it("releases the lock after a failure so the next task still runs", async () => {
    const order: string[] = [];
    const failing = withTurboMutex(async () => {
      order.push("first");
      throw new Error("turbo boom");
    });
    const next = withTurboMutex(async () => {
      order.push("second");
      return 42;
    });
    await expect(failing).rejects.toThrow("turbo boom");
    await expect(next).resolves.toBe(42);
    expect(order).toEqual(["first", "second"]);
  });
});

describe("non-code outside-package files are conservative", () => {
  const NON_CODE_OUTSIDE = [
    "tests/fixtures/data.txt",
    "schemas/example.toml",
    ".openclinxr/evidence/run/model.obj",
    "scripts/run.sh",
    "tests/fixtures/texture.png",
  ];

  it("flags non-code non-inert files outside packages as unknown, keeping inert files excluded", () => {
    const files = [...NON_CODE_OUTSIDE, "packages/mid/src/x.ts", "notes.md", "docs/guide.txt", "README.md"];
    expect(unknownCodeFiles(files, PACKAGES)).toEqual(NON_CODE_OUTSIDE);
  });

  it("treats non-code non-inert outside-package files as relevant, inert docs/markdown as irrelevant", () => {
    for (const file of NON_CODE_OUTSIDE) {
      expect(relevanceForTargets([file], PACKAGES, ["@x/app"]).relevant, file).toBe(true);
    }
    expect(relevanceForTargets(["docs/guide.txt"], PACKAGES, ["@x/app"]).relevant).toBe(false);
    expect(relevanceForTargets(["notes.txt.md"], PACKAGES, ["@x/app"]).relevant).toBe(false);
    expect(relevanceForTargets(["README.md"], PACKAGES, ["@x/app"]).relevant).toBe(false);
  });

  it("keeps the tests/ excludeUnknownPrefixes behaviour for build", () => {
    expect(affectedPackagesForScript(["tests/fixtures/data.txt"], PACKAGES, "build", { excludeUnknownPrefixes: ["tests/"] }).unknown).toEqual([]);
    expect(affectedPackagesForScript(["tests/fixtures/data.txt"], PACKAGES, "build").unknown).toEqual(["tests/fixtures/data.txt"]);
    expect(affectedPackagesForScript(["schemas/example.toml"], PACKAGES, "build", { excludeUnknownPrefixes: ["tests/"] }).unknown).toEqual([
      "schemas/example.toml",
    ]);
  });
});
