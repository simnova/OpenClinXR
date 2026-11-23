import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  ARCHITECTURE_GLOBAL_SUITE_FILES,
  biomeStagedFiles,
  buildArchitectureStep,
  buildBiomeStep,
  buildOutOfPackageLintStep,
  buildOutOfPackagePyTestStep,
  buildE18eStep,
  buildKnipStep,
  buildTestTouchedStep,
  buildToolsCruftStep,
  changedFilesForProfile,
  classifyArchitectureInvocation,
  commitScopedGitEnv,
  loadOutOfPackageLintOwners,
  loadOutOfPackageOwners,
  matchesAnyPath,
  repoGlobToRegExp,
  stagedFilesForPreCommit,
  stepsForProfile,
  testTouchedScope,
} from "./agentic-hook-runner.js";
import { decodeCommitFileSet } from "./test-touched.js";

describe("agentic-hook-runner path-scoped architecture", () => {
  it("omits architecture when staged files cannot introduce architecture violations", () => {
    const staged = ["PROJECT_STATUS.md", "operator-open-questions.md"];
    expect(classifyArchitectureInvocation("pre-commit", staged)).toBe("omit");
    expect(buildArchitectureStep("pre-commit", staged)).toBeNull();

    const steps = stepsForProfile("pre-commit", staged);
    expect(steps.some((step) => step.label.toLowerCase().includes("architecture"))).toBe(false);
    // AMENDED 2026-08-24. `f87967652` (2026-08-06) added the integrate gate to the pre-commit
    // profile and this exact list was not updated, so the file has been red for eighteen days —
    // invisible because the pre-commit profile runs only the four architecture-rules files and never
    // this suite.
    //
    // The clause's SUBJECT is unchanged and still asserted above: architecture is omitted for staged
    // files that cannot introduce architecture violations. The integrate gate is a different guard
    // that short-circuits on a non-land commit ("not an integrate land — gate not applicable"), so
    // its presence does not weaken what this clause is for.
    expect(steps.map((step) => step.label)).toEqual([
      // ADDED 2026-10-19 (hx-rules) and UNCONDITIONAL, same reason as the asset steps
      // below: a big binary or .env file can arrive in a commit that does not look
      // binary-shaped (hair-tgt2 carried 10.6 GB of npz), so the step cannot be
      // path-scoped and must run before anything else.
      "Large-file / .env / .bak guard",
      "Integrate gate (land path only)",
      "OpenClaw drift check",
      "Agent coordination alignment",
      // ADDED 2026-08-25 and UNCONDITIONAL. The old expectation ended here, which is exactly the
      // shape that let four commits publish an orphaned humanoid: every step was path- or
      // claim-scoped and none consulted the consumer graph.
      "Published humanoids are cast or declared",
      // ADDED 2026-09-09 and UNCONDITIONAL, for the same reason. A one-line re-export added while
      // landing something else put node:crypto in the browser entry and apps/ui-xr stopped booting
      // for a day; the gate that catches it existed and nothing ran it. A commit that does this
      // does not look entry-shaped, so the step cannot be path-scoped.
      "Client entry reaches no node: builtin",
      // ADDED 2026-09-09. The AGPL-vs-GPL label reached eight shipped provenance records through a
      // generator, so no staged-path shape identifies the commits that can reintroduce it.
      "Shipped licence records match the installed tool",
      // ADDED 2026-09-10 and UNCONDITIONAL, same reason as the two above. Every shipped humanoid's
      // glTF asset block was {generator, version} while a CC-BY kit was welded into three of them
      // and served at a public URL. A commit that welds a new component into a body does not look
      // licence-shaped, so this step cannot be path-scoped either.
      "Shipped bytes carry the attribution their components oblige",
      "OpenClaw post-slice record check",
    ]);
  });

  it("uses path-scoped-global (direct vitest of full global suites) for single-package product commits", () => {
    const staged = ["packages/openclinxr/domain/src/claim-language.ts"];
    expect(classifyArchitectureInvocation("pre-commit", staged)).toBe("path-scoped-global");

    const step = buildArchitectureStep("pre-commit", staged);
    expect(step).not.toBeNull();
    expect(step?.label).toContain("path-scoped");
    expect(step?.command).toEqual([
      "pnpm",
      "--filter",
      "@openclinxr/architecture-rules",
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.arch.config.ts",
      "--root",
      ".",
      ...ARCHITECTURE_GLOBAL_SUITE_FILES,
    ]);
    // Global suites must still be present — never a weaker subset that drops freeze/workspace scanners.
    expect(step?.command).toContain("src/archunit-tests/file-size-budgets.test.ts");
    expect(step?.command).toContain("src/archunit-tests/workspace-architecture.test.ts");
    expect(step?.command).toContain("src/archunit-tests/decision-invariants.test.ts");
    expect(step?.command).toContain("src/archunit-tests/tsconfig-conventions.test.ts");
    // Must NOT use turbo pnpm architecture (avoids ^typecheck cascade on ordinary product commits).
    expect(step?.command).not.toEqual(["pnpm", "architecture"]);
  });

  it("forces full turbo architecture when architecture-rules or monorepo topology is staged", () => {
    expect(
      classifyArchitectureInvocation("pre-commit", ["packages/openclinxr-verification/architecture-rules/src/workspace-architecture.test.ts"]),
    ).toBe("full-turbo");
    expect(classifyArchitectureInvocation("pre-commit", ["package.json"])).toBe("full-turbo");
    expect(classifyArchitectureInvocation("pre-commit", ["turbo.json"])).toBe("full-turbo");

    const step = buildArchitectureStep("pre-commit", ["package.json"]);
    expect(step?.command).toEqual(["pnpm", "architecture"]);
  });

  it("keeps pre-push and strict on full turbo architecture", () => {
    const product = ["packages/openclinxr/domain/src/claim-language.ts"];
    expect(classifyArchitectureInvocation("pre-push", product)).toBe("full-turbo");
    expect(classifyArchitectureInvocation("strict", product)).toBe("full-turbo");
    expect(buildArchitectureStep("pre-push", product)?.command).toEqual(["pnpm", "architecture"]);
    expect(buildArchitectureStep("strict", product)?.command).toEqual(["pnpm", "architecture"]);
  });

  it("treats empty staged set conservatively as full-turbo on pre-commit", () => {
    expect(classifyArchitectureInvocation("pre-commit", [])).toBe("full-turbo");
    expect(buildArchitectureStep("pre-commit", [])?.command).toEqual(["pnpm", "architecture"]);
  });

  it("matches architecture-relevant path patterns for tools and docs that scanners cover", () => {
    expect(matchesAnyPath(["tools/openclinxr/openclaw/agentic-hook-runner.ts"], [/^tools\//u])).toBe(true);
    expect(
      classifyArchitectureInvocation("pre-commit", ["tools/openclinxr/openclaw/agentic-hook-runner.ts"]),
    ).toBe("path-scoped-global");
    expect(classifyArchitectureInvocation("pre-commit", ["docs/openclinxr/code-implementation-plan.md"])).toBe(
      "path-scoped-global",
    );
  });

  it("includes path-scoped architecture in pre-commit steps for product packages", () => {
    const steps = stepsForProfile("pre-commit", ["apps/api/src/server.ts"]);
    const architecture = steps.find((step) => step.label.includes("Architecture"));
    expect(architecture?.label).toBe("Architecture fitness rules (path-scoped pre-commit)");
    expect(architecture?.command.join(" ")).toContain("vitest run --config vitest.arch.config.ts --root .");
  });

  it("adds biome check on staged TS/JSON under apps/packages/tools", () => {
    expect(biomeStagedFiles(["apps/api/src/server.ts", "PROJECT_STATUS.md"])).toEqual(["apps/api/src/server.ts"]);
    const step = buildBiomeStep(["apps/api/src/server.ts"]);
    expect(step?.label).toBe("Biome check (staged)");
    expect(step?.command).toEqual([
      "pnpm",
      "exec",
      "biome",
      "lint",
      "--no-errors-on-unmatched",
      "--",
      "apps/api/src/server.ts",
    ]);
    const steps = stepsForProfile("pre-commit", ["apps/api/src/server.ts"]);
    expect(steps.some((s) => s.label === "Biome check (staged)")).toBe(true);
  });

  it("a staged station .py reaches the turbo lint of the package that declares it as a lint input", () => {
    // turbo --affected maps a change to its package folder; tools/.../minimax-h3 sits outside
    // packages/openclinxr/stations/minimax-skin, so before this step a .py-only commit ran no ruff.
    const station = "tools/openclinxr/asset-pipeline/skin/minimax-h3/ops/tzone.py";
    const step = buildOutOfPackageLintStep([station], loadOutOfPackageLintOwners());
    expect(step?.command).toEqual(["pnpm", "exec", "turbo", "run", "lint", "--filter", "@openclinxr/station-minimax-skin"]);
    expect(stepsForProfile("pre-commit", [station]).some((s) => s.label === "Turbo lint (out-of-package inputs)")).toBe(true);
    // counterweight: a tools .py no package lints, and an in-package file biome already covers, add no step
    expect(buildOutOfPackageLintStep(["tools/openclinxr/evidence/hair-prof1/deform.py"], loadOutOfPackageLintOwners())).toBeNull();
    expect(buildOutOfPackageLintStep(["packages/openclinxr/stations/minimax-skin/src/plan.ts"], loadOutOfPackageLintOwners())).toBeNull();
  });

  it("a staged station .py runs the turbo test of the package that declares the station **/*.py as a test input", () => {
    const station = "tools/openclinxr/asset-pipeline/skin/minimax-h3/tests/test_architecture.py";
    const owners = loadOutOfPackageOwners("test");
    expect(buildOutOfPackagePyTestStep([station], owners)?.command).toEqual([
      "pnpm", "exec", "turbo", "run", "test", "--filter", "@openclinxr/station-minimax-skin",
    ]);
    expect(stepsForProfile("pre-commit", [station]).some((s) => s.label === "Turbo test (out-of-package Python)")).toBe(true);
    // counterweights: a .py owned only by a broad evidence glob (tools/openclinxr/evidence/**), an app
    // source, and a GLB that non-station packages list as test inputs add no pre-commit test step
    expect(buildOutOfPackagePyTestStep(["tools/openclinxr/evidence/hair-prof1/deform.py"], owners)).toBeNull();
    expect(buildOutOfPackagePyTestStep(["apps/ui-xr/src/main.ts"], owners)).toBeNull();
    expect(buildOutOfPackagePyTestStep(["apps/ui-xr/public/generated-humanoids/mpfb-peds-parent-aisha.glb"], owners)).toBeNull();
  });

  it("a staged station data file or pyproject.toml runs the station turbo test (non-.py station test inputs)", () => {
    const owners = loadOutOfPackageOwners("test");
    for (const f of [
      "tools/openclinxr/asset-pipeline/skin/minimax-h3/data/replays.json",
      "tools/openclinxr/asset-pipeline/skin/minimax-h3/pyproject.toml",
    ]) {
      expect(buildOutOfPackagePyTestStep([f], owners)?.command).toEqual([
        "pnpm", "exec", "turbo", "run", "test", "--filter", "@openclinxr/station-minimax-skin",
      ]);
    }
  });

  it("repoGlobToRegExp: ** spans zero or more folders, * stays inside one", () => {
    const re = repoGlobToRegExp("tools/st/**/*.py");
    expect(["tools/st/a.py", "tools/st/x/y/a.py"].map((f) => re.test(f))).toEqual([true, true]);
    expect(["tools/st/a.pyc", "tools/stx/a.py", "tools/st/a_py"].map((f) => re.test(f))).toEqual([false, false, false]);
  });

  it("omits biome when staged files are not in biome.json includes", () => {
    expect(buildBiomeStep(["PROJECT_STATUS.md", "docs/openclinxr/foo.md"])).toBeNull();
    expect(
      stepsForProfile("pre-commit", ["PROJECT_STATUS.md"]).some((s) => s.label.toLowerCase().includes("biome")),
    ).toBe(false);
  });

  it("falls back to turbo lint on affected packages when the staged biome set exceeds 200 files", () => {
    const files = Array.from({ length: 201 }, (_, i) => `apps/api/src/f${i}.ts`);
    const step = buildBiomeStep(files);
    expect(step?.label).toBe("Biome check (affected packages)");
    expect(step?.command.join(" ")).toContain("packages:lint:affected");
  });

  it("adds knip on pre-commit when apps/packages/tools or knip.json are staged", () => {
    expect(buildKnipStep(["apps/api/src/server.ts"])?.label).toBe("Knip check");
    expect(buildKnipStep(["knip.json"])?.command.join(" ")).toContain("hygiene:knip");
    expect(buildKnipStep(["PROJECT_STATUS.md"])).toBeNull();
    expect(stepsForProfile("pre-commit", ["apps/api/src/server.ts"]).some((s) => s.label === "Knip check")).toBe(
      true,
    );
  });

  it("adds e18e on pre-push when a package manifest or lockfile is staged, not on ordinary source pre-commit", () => {
    expect(buildE18eStep(["package.json"])?.label).toBe("E18e analyze");
    expect(buildE18eStep(["apps/api/src/server.ts"])).toBeNull();
    expect(stepsForProfile("pre-commit", ["apps/api/src/server.ts"]).some((s) => s.label.toLowerCase().includes("e18e"))).toBe(
      false,
    );
    expect(stepsForProfile("pre-push", ["package.json"]).some((s) => s.label === "E18e analyze")).toBe(true);
  });

  it("runs the SC-05 evidence proofs on pre-push when that directory is touched — SC-05 is not a workspace package, so 'Affected package tests' never reaches it", () => {
    const label = "SC-05 evidence proofs (tools/openclinxr/evidence/scene-closure/proofs/sc-05 changed)";
    const sc05Step = stepsForProfile("pre-push", [
      "tools/openclinxr/evidence/scene-closure/proofs/sc-05/runtime-approach-measurement.ts",
    ]).find((s) => s.label === label);
    expect(sc05Step?.command).toEqual([
      "pnpm",
      "exec",
      "vitest",
      "run",
      "tools/openclinxr/evidence/scene-closure/proofs/sc-05/",
    ]);
    // Neither ordinary product source nor a different evidence directory (sc-00's own
    // retired-clip-name defect is unrelated and out of scope) should pay for this step — it stays
    // scoped to exactly the directory it guards, same as the openclaw step.
    expect(stepsForProfile("pre-push", ["apps/api/src/server.ts"]).some((s) => s.label === label)).toBe(false);
    expect(
      stepsForProfile("pre-push", ["tools/openclinxr/evidence/scene-closure/proofs/sc-00/rubric-controls.ts"]).some(
        (s) => s.label === label,
      ),
    ).toBe(false);
    // Not on pre-commit: this is a pre-push-only cost, same tier as "Affected package tests".
    expect(
      stepsForProfile("pre-commit", [
        "tools/openclinxr/evidence/scene-closure/proofs/sc-05/runtime-approach-measurement.ts",
      ]).some((s) => s.label === label),
    ).toBe(false);
  });

  it("runs the teeth-swap tool tests on pre-push when that directory is touched — teeth-swap is not a workspace package, so 'Affected package tests' never reaches it", () => {
    const label = "Teeth-swap tool tests (tools/openclinxr/asset-pipeline/makeclothes/teeth-swap changed)";
    const teethSwapStep = stepsForProfile("pre-push", [
      "tools/openclinxr/asset-pipeline/makeclothes/teeth-swap/feature_hashes.py",
    ]).find((s) => s.label === label);
    expect(teethSwapStep?.command).toEqual([
      "pnpm",
      "exec",
      "vitest",
      "run",
      "tools/openclinxr/asset-pipeline/makeclothes/teeth-swap/",
    ]);
    // A sibling tool dir must not trigger this step — scoped to exactly the teeth-swap directory.
    expect(
      stepsForProfile("pre-push", ["tools/openclinxr/asset-pipeline/makeclothes/recorded-garment-provenance.ts"]).some(
        (s) => s.label === label,
      ),
    ).toBe(false);
    // Not on pre-commit: this is a pre-push-only cost, same tier as "Affected package tests".
    expect(
      stepsForProfile("pre-commit", [
        "tools/openclinxr/asset-pipeline/makeclothes/teeth-swap/feature_hashes.py",
      ]).some((s) => s.label === label),
    ).toBe(false);
  });

  it("runs the tools cruft ratchet on every pre-push, never on pre-commit", () => {
    const label = "Tools cruft ratchet";
    const step = buildToolsCruftStep();
    expect(step.label).toBe(label);
    expect(step.command).toEqual(["pnpm", "hygiene:tools-cruft"]);
    expect(step.command.join(" ")).not.toContain("knip");

    // Unconditional on pre-push: the referrer set spans the whole repo, so
    // any push can add or remove the only reachability mention.
    for (const changed of [
      ["tools/openclinxr/openclaw/tools-cruft-gate.ts"],
      ["knip.json"],
      ["apps/api/src/server.ts"],
      ["PROJECT_STATUS.md"],
    ]) {
      expect(stepsForProfile("pre-push", changed).some((s) => s.label === label)).toBe(true);
    }
    // Not on pre-commit: this is a pre-push-only cost, same tier as "Affected package tests".
    expect(
      stepsForProfile("pre-commit", ["tools/openclinxr/openclaw/tools-cruft-gate.ts"]).some((s) => s.label === label),
    ).toBe(false);
  });

  it("runs the large-file guard first on pre-commit/strict and third on pre-push, never on local-exam", () => {
    const label = "Large-file / .env / .bak guard";
    // NOT path-scoped: present even when the only changed file is PROJECT_STATUS.md.
    for (const profile of ["pre-commit", "strict"] as const) {
      const steps = stepsForProfile(profile, ["PROJECT_STATUS.md"]);
      expect(steps[0]?.label).toBe(label);
    }
    // Pre-push runs the thinning gate and license policy before everything else.
    const pushSteps = stepsForProfile("pre-push", ["PROJECT_STATUS.md"]);
    expect(pushSteps[0]?.label).toBe("Thinning policy");
    expect(pushSteps[1]?.label).toBe("Security licenses");
    expect(pushSteps[2]?.label).toBe(label);
    const staged = stepsForProfile("pre-commit", ["PROJECT_STATUS.md"])[0]?.command;
    expect(staged).toContain("--staged");
    expect(staged).not.toContain("--push");
    for (const profile of ["pre-push", "strict"] as const) {
      const cmd = stepsForProfile(profile, ["PROJECT_STATUS.md"]).find((s) => s.label === label)?.command;
      expect(cmd).toContain("--push");
      expect(cmd).not.toContain("--staged");
    }
    expect(
      stepsForProfile("local-exam", ["PROJECT_STATUS.md"]).some((s) => s.label === label),
    ).toBe(false);
  });
});

describe("agentic-hook-runner commit-index routing (ph114)", () => {
  const savedIndex = process.env.GIT_INDEX_FILE;
  afterEach(() => {
    if (savedIndex === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = savedIndex;
  });

  function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): void {
    execFileSync("git", args, {
      cwd,
      env: env ?? cleanFixtureEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  /**
   * Fixture env (ph117): temp-repo git setup must never inherit the caller's
   * foreign repo vars (hook/acceptance GIT_INDEX_FILE, GIT_DIR, GIT_WORK_TREE
   * point at trees whose blobs are absent in the fresh temp repo and break
   * fixture creation before any source assertion). Explicit per-fixture
   * overrides (e.g. a private alternate index) pass via `extra` and win.
   */
  function cleanFixtureEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const env = { ...process.env };
    delete env.GIT_INDEX_FILE;
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    return { ...env, GIT_CONFIG_NOSYSTEM: "1", ...extra };
  }

  /**
   * Real index A (unrelated staged work) vs private index B (the approved
   * commit set only). B simulates the git hook's GIT_INDEX_FILE temp index.
   */
  function indexAvsB(): { dir: string; indexB: string } {
    const dir = mkdtempSync(join("/tmp", `ph114-hook-${process.pid}-`));
    git(dir, ["init", "-b", "main"]);
    git(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "base"]);
    writeFileSync(join(dir, "unrelated.ts"), "export const u = 1;\n");
    writeFileSync(join(dir, "intended.ts"), "export const ok = 1;\n");
    git(dir, ["add", "unrelated.ts"]); // real index A: unrelated work only
    const indexB = join(dir, ".git", "indexB");
    const bEnv = cleanFixtureEnv({ GIT_INDEX_FILE: indexB });
    git(dir, ["read-tree", "HEAD"], bEnv);
    git(dir, ["add", "intended.ts"], bEnv); // private index B: commit set only
    return { dir, indexB };
  }

  it("commitScopedGitEnv keeps a live GIT_INDEX_FILE but still strips GIT_DIR/GIT_WORK_TREE", () => {
    const base = {
      ...process.env,
      GIT_INDEX_FILE: "/tmp/ph114-definitely-missing-index",
      GIT_DIR: "/tmp/evil.git",
      GIT_WORK_TREE: "/tmp/evil",
    };
    const env = commitScopedGitEnv(base);
    expect(env.GIT_INDEX_FILE).toBeUndefined(); // missing file: fail safe, strip it
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_WORK_TREE).toBeUndefined();
  });

  it("commitScopedGitEnv with no inherited index matches the plain sanitized env", () => {
    delete process.env.GIT_INDEX_FILE;
    expect(commitScopedGitEnv().GIT_INDEX_FILE).toBeUndefined();
  });

  it("staged query under commit context reads private index B, not real index A", () => {
    const { dir, indexB } = indexAvsB();
    const commitEnv = commitScopedGitEnv({ ...process.env, GIT_INDEX_FILE: indexB });
    expect(commitEnv.GIT_INDEX_FILE).toBe(indexB); // live temp index honored
    expect(stagedFilesForPreCommit({ cwd: dir, env: commitEnv })).toEqual(["intended.ts"]);
  });

  it("staged query without commit context still reads real index A (no behavior change)", () => {
    const { dir } = indexAvsB();
    delete process.env.GIT_INDEX_FILE;
    expect(stagedFilesForPreCommit({ cwd: dir })).toEqual(["unrelated.ts"]);
  });

  it("changedFilesForProfile(pre-commit) sees the commit set under the caller index", () => {
    const { dir, indexB } = indexAvsB();
    const commitEnv = commitScopedGitEnv({ ...process.env, GIT_INDEX_FILE: indexB });
    expect(changedFilesForProfile("pre-commit", { cwd: dir, env: commitEnv })).toEqual(["intended.ts"]);
  });

  it("buildTestTouchedStep passes the EXACT staged list as a structured arg (round-trip incl. spaces)", () => {
    const files = ["tools/openclinxr/openclaw/test-touched.ts", "apps/api/src/odd name.ts"];
    const step = buildTestTouchedStep(files);
    expect(step.label).toBe("Touched related tests (pre-commit full gate)");
    expect(step.command.slice(0, 3)).toEqual(["pnpm", "test:touched", "--commit-files-b64"]);
    expect(decodeCommitFileSet(step.command[3]!)).toEqual([...files].sort());
  });

  it("testTouchedScope prefers the explicit commit set over the classification set", () => {
    expect(testTouchedScope(["a.ts"], ["b.ts"])).toEqual(["b.ts"]);
    expect(testTouchedScope(["a.ts"])).toEqual(["a.ts"]);
  });

  it("pre-commit Touched step consumes the explicit commit set, excluding unrelated staged work", () => {
    const unrelatedStaged = ["apps/api/src/server.ts", "packages/openclinxr/domain/src/stale.ts"];
    const commitFiles = ["tools/openclinxr/openclaw/test-touched.ts"];
    const steps = stepsForProfile("pre-commit", unrelatedStaged, commitFiles);
    const touched = steps.find((s) => s.label === "Touched related tests (pre-commit full gate)");
    expect(touched).toBeDefined();
    expect(decodeCommitFileSet(touched!.command[3]!)).toEqual(commitFiles);
  });

  it("pre-commit Touched step without an explicit set keeps prior behavior (classification set)", () => {
    const staged = ["tools/openclinxr/openclaw/test-touched.ts"];
    const steps = stepsForProfile("pre-commit", staged);
    const touched = steps.find((s) => s.label === "Touched related tests (pre-commit full gate)");
    expect(touched).toBeDefined();
    expect(decodeCommitFileSet(touched!.command[3]!)).toEqual(staged);
  });
});
