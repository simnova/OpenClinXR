import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { buildLargeFileGuardCommand } from "./large-file-guard.js";
import { encodeCommitFileSet } from "./test-touched.js";
import { gitEnvWithoutInheritedRepoVars } from "./worktree-base-freshness.js";

export type HookProfile = "pre-commit" | "pre-push" | "strict" | "local-exam";

export type HookStep = {
  label: string;
  command: string[];
  reason: string;
  env?: Record<string, string>;
};

/** Per-push station sweep: SAMPLE=2 with SEED = the commit under test (never a literal). */
export const PRE_PUSH_STATION_SAMPLE_SIZE = "2";
export const PRE_PUSH_STATION_SAMPLE_ENV = "OPENCLINXR_STATION_SAMPLE";
export const PRE_PUSH_STATION_SAMPLE_SEED_ENV = "OPENCLINXR_STATION_SAMPLE_SEED";

type HookRunResult = {
  step: HookStep;
  status: number | null;
  elapsedMs: number;
};

const hookProfiles = new Set<HookProfile>(["pre-commit", "pre-push", "strict", "local-exam"]);

/**
 * Architecture suites that must always run full-repo when architecture is in the hook.
 * These rules are inherently global: freeze-list honesty, workspace-wide scanners, and
 * cross-package import / dependency boundaries cannot be limited to staged paths without
 * missing violations that only appear in the full graph.
 */
export const ARCHITECTURE_GLOBAL_SUITE_FILES = [
  "src/archunit-tests/file-size-budgets.test.ts",
  "src/archunit-tests/workspace-architecture.test.ts",
  "src/archunit-tests/decision-invariants.test.ts",
  "src/archunit-tests/tsconfig-conventions.test.ts",
] as const;

/**
 * Staged paths that can introduce architecture-rule violations.
 * Commits whose staged set is disjoint from these roots skip the architecture step
 * (path-scoped omit) — e.g. pure PROJECT_STATUS / operator-* coordination commits.
 */
export const ARCHITECTURE_RELEVANT_PATH_PATTERNS: RegExp[] = [
  /^apps\//u,
  /^packages\//u,
  /^tools\//u,
  /^schemas\//u,
  /^sources\//u,
  /^package\.json$/u,
  /^pnpm-lock\.yaml$/u,
  /^pnpm-workspace\.yaml$/u,
  /^turbo\.json$/u,
  /^tsconfig[^/]*\.json$/u,
  /^\.githooks\//u,
  /^\.agents\//u,
  /^\.codex\//u,
  /^\.grok\//u,
  /^plugins\//u,
  /^docs\/(?:openclinxr|madr)\//u,
  /^README\.md$/u,
  /^biome\.json$/u,
  /^vitest\.config\.ts$/u,
];

/**
 * Staged paths that force the full turbo `pnpm architecture` path (with ^typecheck).
 * Editing the rules package or monorepo topology is not safe to short-circuit.
 */
export const ARCHITECTURE_FORCE_FULL_PATH_PATTERNS: RegExp[] = [
  /^packages\/openclinxr-verification\/architecture-rules\//u,
  /^package\.json$/u,
  /^pnpm-lock\.yaml$/u,
  /^pnpm-workspace\.yaml$/u,
  /^turbo\.json$/u,
  /^tsconfig[^/]*\.json$/u,
];

export type ArchitectureInvocationMode = "omit" | "path-scoped-global" | "full-turbo";

function cliOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

export function normalizeProfile(args: string[]): HookProfile {
  const rawProfile = cliOption(args, "--profile") ?? args[0] ?? "pre-commit";
  if (!hookProfiles.has(rawProfile as HookProfile)) {
    throw new Error(`Unknown OpenClaw hook profile '${rawProfile}'. Expected one of: ${[...hookProfiles].join(", ")}.`);
  }
  return rawProfile as HookProfile;
}

function runGit(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): string[] {
  try {
    return execFileSync("git", args, {
      cwd: opts.cwd,
      encoding: "utf8",
      env: opts.env ?? commitScopedGitEnv(),
    })
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Commit-index-scoped git env (ph114). `gitEnvWithoutInheritedRepoVars` strips
 * GIT_INDEX_FILE so `git worktree add` never inherits a hook's temp index —
 * that sanitization stays the default everywhere else. But read-only staged
 * queries during pre-commit NEED the caller's temp index: git exports
 * GIT_INDEX_FILE pointing at the approved private commit index, and a fully
 * stripped query reads the real .git/index instead (measured: 38 unrelated
 * staged paths instead of the 5-path commit).
 *
 * This restores ONLY GIT_INDEX_FILE, and only when it names an existing file
 * (a live commit temp index). GIT_DIR / GIT_WORK_TREE / GIT_OBJECT_DIRECTORY
 * / GIT_COMMON_DIR stay stripped — repo resolution comes from `cwd`, never
 * from inherited vars — and every worktree-mutating path keeps the fully
 * stripped env. No global weakening of the freshness helper (untouched).
 */
export function commitScopedGitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"]) {
    delete env[key];
  }
  const indexFile = base.GIT_INDEX_FILE;
  let keep = false;
  if (typeof indexFile === "string" && indexFile.length > 0) {
    try {
      keep = statSync(indexFile).isFile();
    } catch {
      keep = false;
    }
  }
  if (!keep) {
    delete env.GIT_INDEX_FILE;
  }
  return env;
}

export function changedFilesForProfile(
  profile: HookProfile,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): string[] {
  if (profile === "pre-commit") {
    const staged = runGit(["diff", "--cached", "--name-only", "--diff-filter=ACMRTUXB"], opts);
    return staged.length > 0 ? staged : runGit(["diff", "--name-only", "--diff-filter=ACMRTUXB"], opts);
  }

  if (profile === "pre-push") {
    const upstream = runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], opts)[0];
    if (upstream) {
      return runGit(["diff", "--name-only", "--diff-filter=ACMRTUXB", `${upstream}...HEAD`], opts);
    }
    return runGit(["diff", "--name-only", "--diff-filter=ACMRTUXB", "HEAD"], opts);
  }

  return [];
}

/**
 * The true pre-commit staged set — WITHOUT the unstaged fallback that
 * `changedFilesForProfile` uses for invocation classification. The size gate scopes
 * to what THIS commit actually contains; an empty staged set must keep the sweep
 * global, never re-scope it to somebody else's uncommitted WIP (#361).
 */
export function stagedFilesForPreCommit(opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): string[] {
  return runGit(["diff", "--cached", "--name-only", "--diff-filter=ACMRTUXB"], opts);
}

export function matchesAnyPath(files: string[], patterns: RegExp[]): boolean {
  return files.some((file) => patterns.some((pattern) => pattern.test(file)));
}

/** Staged files Biome's root config includes (apps/packages/tools + root json). */
const BIOME_STAGED_FILE = /^(?:apps|packages|tools)\/.+\.(?:ts|tsx|js|jsx|mts|cts|json|jsonc)$|^[^/]+\.jsonc?$|^biome\.json$/u;
const BIOME_STAGED_SKIP = /(?:^|\/)(?:dist|node_modules|generated)\//u;
const BIOME_STAGED_FILE_CAP = 200;

/**
 * Cellix gates `biome lint` on package prebuild. Pre-commit here lints the staged
 * files that biome.json already includes — not the full-tree `hygiene:biome` sweep.
 */
export function biomeStagedFiles(changedFiles: string[]): string[] {
  return changedFiles.filter((file) => BIOME_STAGED_FILE.test(file) && !BIOME_STAGED_SKIP.test(file));
}

const KNIP_RELEVANT_PATH = /^(?:apps|packages|tools)\//u;
const KNIP_MANIFEST_PATH =
  /^(?:knip\.json|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|apps\/.+\/package\.json|packages\/.+\/package\.json)$/u;
const E18E_MANIFEST_PATH =
  /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|apps\/.+\/package\.json|packages\/.+\/package\.json)$/u;

/** Staged paths that indicate a manifest/lockfile drift check is needed. */
export const LOCKFILE_DRIFT_RELEVANT_PATH = /^(?:pnpm-lock\.yaml|package\.json|apps\/.+\/package\.json|packages\/.+\/package\.json)$/u;

/** Tools-cruft ratchet step: runs the gate, never knip. Pre-push only. */
export function buildToolsCruftStep(): HookStep {
  return {
    label: "Tools cruft ratchet",
    command: pnpm("hygiene:tools-cruft"),
    reason:
      "tools/ reachability ratchet (ts + py) only shrinks: new unreferenced tools files fail closed; the vulture count is reported, never gated",
  };
}

/** Knip is whole-repo; skip coordination-only commits the way biome skips non-source paths. */
export function buildKnipStep(changedFiles: string[]): HookStep | null {
  if (!changedFiles.some((file) => KNIP_RELEVANT_PATH.test(file) || KNIP_MANIFEST_PATH.test(file))) {
    return null;
  }
  return {
    label: "Knip check",
    command: pnpm("hygiene:knip"),
    reason: "unused files, unlisted imports, and unused dependencies fail closed (unused exports stay advisory)",
  };
}

/** e18e packs the install graph; only run when a manifest/lockfile is in the staged set. */
export function buildE18eStep(changedFiles: string[]): HookStep | null {
  if (!changedFiles.some((file) => E18E_MANIFEST_PATH.test(file))) {
    return null;
  }
  return {
    label: "E18e analyze",
    command: pnpm("hygiene:e18e:analyze"),
    reason: "dependency-hygiene errors fail closed when package manifests or the lockfile change",
  };
}

/**
 * Build the lockfile drift detection step.
 * Runs `pnpm install --frozen-lockfile --lockfile-only` which fails if any package.json
 * disagrees with pnpm-lock.yaml (removals, additions, version changes, workspace packages).
 * Only fires when a package.json or pnpm-lock.yaml is staged to avoid latency on unrelated commits.
 */
export function buildLockfileDriftStep(changedFiles: string[]): HookStep | null {
  if (!changedFiles.some((file) => LOCKFILE_DRIFT_RELEVANT_PATH.test(file))) {
    return null;
  }
  return {
    label: "Lockfile matches manifests",
    command: ["pnpm", "install", "--frozen-lockfile", "--lockfile-only"],
    reason: "any package.json or pnpm-lock.yaml change must keep the lockfile in sync; catches removals, additions, version changes, and workspace package drift at commit time",
  };
}

export function buildBiomeStep(changedFiles: string[]): HookStep | null {
  const files = biomeStagedFiles(changedFiles);
  if (files.length === 0) return null;
  if (files.length > BIOME_STAGED_FILE_CAP) {
    return {
      label: "Biome check (affected packages)",
      command: pnpm("packages:lint:affected"),
      reason: `staged set has ${files.length} Biome files (>${BIOME_STAGED_FILE_CAP}); Turbo lint on affected packages`,
    };
  }
  return {
    label: "Biome check (staged)",
    command: ["pnpm", "exec", "biome", "lint", "--no-errors-on-unmatched", "--", ...files],
    reason: "Cellix-style lint gate: staged TS/JS/JSON under apps/packages/tools must pass biome lint",
  };
}

/** A workspace package whose turbo `lint` task declares `$TURBO_ROOT$/...` globs outside its own folder. */
export interface OutOfPackageLintOwner {
  packageName: string;
  globs: string[];
}

const TURBO_ROOT_PREFIX = "$TURBO_ROOT$/";

/** Repo-relative glob (`*`, `**`) to an anchored RegExp. */
export function repoGlobToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i] ?? "";
    if (glob.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 2;
    } else if (glob.startsWith("**", i)) {
      out += ".*";
      i += 1;
    } else if (ch === "*") {
      out += "[^/]*";
    } else {
      out += ch.replace(/[.+?^${}()|[\]\\]/u, "\\$&");
    }
  }
  return new RegExp(`^${out}$`, "u");
}

/**
 * Packages whose turbo.json `<task>` inputs name files outside the package folder. Turbo `--affected`
 * maps a changed file to the package folder that contains it, so a change to those files alone
 * selects no task; pre-commit uses this list to reach them.
 */
export function loadOutOfPackageOwners(task: "lint" | "test", cwd: string = process.cwd()): OutOfPackageLintOwner[] {
  const listed = execFileSync("git", ["ls-files", "-z", "--", "*turbo.json"], {
    cwd,
    encoding: "utf8",
    env: gitEnvWithoutInheritedRepoVars(),
  });
  const owners: OutOfPackageLintOwner[] = [];
  for (const rel of listed.split("\0").filter((f) => f.endsWith("/turbo.json"))) {
    const dir = rel.slice(0, -"/turbo.json".length);
    const turbo = JSON.parse(readFileSync(join(cwd, rel), "utf8")) as { tasks?: Record<string, { inputs?: string[] }> };
    const globs = (turbo.tasks?.[task]?.inputs ?? [])
      .filter((i) => i.startsWith(TURBO_ROOT_PREFIX) && !i.startsWith(`${TURBO_ROOT_PREFIX}${dir}/`))
      .map((i) => i.slice(TURBO_ROOT_PREFIX.length))
      .filter((g) => g.includes("/"));
    if (globs.length === 0) continue;
    const pkg = JSON.parse(readFileSync(join(cwd, dir, "package.json"), "utf8")) as { name: string };
    owners.push({ packageName: pkg.name, globs });
  }
  return owners;
}

export function loadOutOfPackageLintOwners(cwd: string = process.cwd()): OutOfPackageLintOwner[] {
  return loadOutOfPackageOwners("lint", cwd);
}

/**
 * Turbo test for Python stations: a package is a station owner when its out-of-package `test` inputs
 * include a recursive `/**\/*.py` glob; a staged file matching any of that owner's out-of-package test
 * globs (station .py, data, pyproject.toml) selects it. Python has no `test:touched`; out-of-package
 * test inputs of other packages (GLBs, app sources) stay with pre-push `Affected package tests`.
 */
export function buildOutOfPackagePyTestStep(
  changedFiles: string[],
  owners: readonly OutOfPackageLintOwner[],
): HookStep | null {
  const hit = owners.filter((o) => {
    if (!o.globs.some((g) => g.endsWith("/**/*.py"))) return false;
    const res = o.globs.map(repoGlobToRegExp);
    return changedFiles.some((f) => res.some((re) => re.test(f)));
  });
  if (hit.length === 0) return null;
  const names = hit.map((o) => o.packageName).sort();
  return {
    label: "Turbo test (out-of-package Python)",
    command: ["pnpm", "exec", "turbo", "run", "test", ...names.flatMap((n) => ["--filter", n])],
    reason: `staged files are test inputs of ${names.join(", ")} but sit outside the package folder, so turbo --affected does not select them`,
  };
}

/** Turbo lint for packages that own a staged out-of-package file (see loadOutOfPackageLintOwners). */
export function buildOutOfPackageLintStep(
  changedFiles: string[],
  owners: readonly OutOfPackageLintOwner[],
): HookStep | null {
  const hit = owners.filter((o) => {
    const res = o.globs.map(repoGlobToRegExp);
    return changedFiles.some((f) => res.some((re) => re.test(f)));
  });
  if (hit.length === 0) return null;
  const names = hit.map((o) => o.packageName).sort();
  return {
    label: "Turbo lint (out-of-package inputs)",
    command: ["pnpm", "exec", "turbo", "run", "lint", ...names.flatMap((n) => ["--filter", n])],
    reason: `staged files are lint inputs of ${names.join(", ")} but sit outside the package folder, so turbo --affected does not select them`,
  };
}

/**
 * Classify how pre-commit should invoke architecture for a staged file set.
 *
 * - omit: staged paths cannot introduce architecture violations (coordination-only, etc.)
 * - path-scoped-global: staged paths are product/tooling-relevant; run all global suites
 *   via direct package vitest (full-repo scanners still run — they are inherently global)
 * - full-turbo: staged paths touch architecture-rules or monorepo topology; use turbo
 *   `pnpm architecture` with the normal ^typecheck graph
 */
export function classifyArchitectureInvocation(
  profile: HookProfile,
  changedFiles: string[],
): ArchitectureInvocationMode {
  if (profile === "strict" || profile === "pre-push") {
    return "full-turbo";
  }
  if (profile === "local-exam") {
    return "omit";
  }

  // pre-commit
  if (changedFiles.length === 0) {
    // Unknown/empty change set: stay conservative.
    return "full-turbo";
  }
  if (!matchesAnyPath(changedFiles, ARCHITECTURE_RELEVANT_PATH_PATTERNS)) {
    return "omit";
  }
  if (matchesAnyPath(changedFiles, ARCHITECTURE_FORCE_FULL_PATH_PATTERNS)) {
    return "full-turbo";
  }
  return "path-scoped-global";
}

/**
 * Typecheck error-count ratchet. `pnpm typecheck` is red; this step freezes the unique
 * diagnostic count so it can only go down. Skipped on coordination-only pre-commit
 * (same omit as architecture) so PROJECT_STATUS commits do not pay for tsgo.
 */
export function buildTypecheckBaselineStep(profile: HookProfile, changedFiles: string[]): HookStep | null {
  if (profile === "local-exam") {
    return null;
  }
  if (profile === "pre-commit") {
    const mode = classifyArchitectureInvocation(profile, changedFiles);
    if (mode === "omit") {
      return null;
    }
  }
  return {
    label: "Typecheck error-count ratchet",
    command: [
      "pnpm",
      "--filter",
      "@openclinxr/architecture-rules",
      "exec",
      "vitest",
      "run",
      "src/checks/the-typecheck-baseline-only-ratchets-down.test.ts",
    ],
    reason:
      "strict + relaxed + station sidecars (uncached) stay at 0 TS errors; tools/** strict-flag count only goes down; no tsconfig relaxes a strict option",
  };
}

/**
 * Build the architecture fitness step (or null when path-scoped omit is safe).
 *
 * Path-scoped pre-commit still executes the full global suites (file-size freeze,
 * workspace-wide scanners, cross-package imports) — those cannot be limited to staged
 * paths without missing violations. The scope win is:
 * 1) omit architecture entirely when staged files cannot hit the rules, and
 * 2) invoke the suites directly (no turbo ^typecheck cascade) for ordinary product commits.
 */
export function buildArchitectureStep(profile: HookProfile, changedFiles: string[]): HookStep | null {
  if (profile === "local-exam") {
    return null;
  }

  const mode = classifyArchitectureInvocation(profile, changedFiles);

  if (mode === "omit") {
    return null;
  }

  if (mode === "full-turbo") {
    return {
      label: "Architecture fitness rules",
      command: pnpm("architecture"),
      reason:
        profile === "pre-commit"
          ? "staged paths touch architecture-rules or monorepo topology — full turbo architecture (global suites + ^typecheck)"
          : "production app, factory, asset commons, and capability arena boundaries stay enforced",
    };
  }

  // path-scoped-global: direct vitest of all inherently-global suites
  return {
    label: "Architecture fitness rules (path-scoped pre-commit)",
    command: [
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
    ],
    reason:
      "staged paths are architecture-relevant; full-repo global suites (file-size freeze, workspace scanners, cross-package imports) via direct vitest (no turbo ^typecheck cascade)",
  };
}

/**
 * Caps a path-scoped architecture vitest at one worker so N parallel pre-commits
 * do not each fan out across every core and blow the 30 s archConfig testTimeout.
 * Known-good: the same suites pass in `pnpm architecture` (213/213) at rest.
 */
export const PATH_SCOPED_ARCHITECTURE_LOAD_FLAGS = ["--maxWorkers=1", "--no-file-parallelism"] as const;

export const PATH_SCOPED_ARCHITECTURE_LOCK_NAME = "openclinxr-path-scoped-architecture.lock";

export function isPathScopedArchitectureStep(step: HookStep): boolean {
  return step.label.includes("path-scoped") && step.command.includes("vitest");
}

export function architectureScanSpawnCommand(step: HookStep): string[] {
  if (!isPathScopedArchitectureStep(step)) {
    return step.command;
  }
  const runAt = step.command.indexOf("run");
  if (runAt === -1) {
    return step.command;
  }
  return [...step.command.slice(0, runAt + 1), ...PATH_SCOPED_ARCHITECTURE_LOAD_FLAGS, ...step.command.slice(runAt + 1)];
}

type HookEnv = Record<string, string | undefined>;

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { code: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function withArchitectureScanLoadEnv(step: HookStep, env: HookEnv): HookEnv {
  if (!isPathScopedArchitectureStep(step)) {
    return env;
  }
  return {
    ...env,
    VITEST_MAX_FORKS: "1",
    VITEST_MAX_THREADS: "1",
    VITEST_MIN_FORKS: "1",
    VITEST_MIN_THREADS: "1",
  };
}

function gitCommonDir(cwd: string): string {
  return execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
    env: gitEnvWithoutInheritedRepoVars(),
  }).trim();
}

export function architectureHookLockPath(cwd: string = process.cwd()): string {
  return join(gitCommonDir(cwd), PATH_SCOPED_ARCHITECTURE_LOCK_NAME);
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function architectureLockHolderAlive(lockPath: string): boolean {
  try {
    const firstLine = readFileSync(join(lockPath, "holder"), "utf8").split(/\r?\n/u)[0] ?? "";
    const pid = Number.parseInt(firstLine, 10);
    if (!Number.isFinite(pid) || pid <= 0) {
      return false;
    }
    return processExists(pid);
  } catch {
    return false;
  }
}

/**
 * Serializes path-scoped architecture scans across worktrees that share a git dir.
 * mkdir is the atomic gate; a dead holder is stolen so a killed hook cannot wedge commits.
 */
export function withPathScopedArchitectureLock(fn: () => void, cwd: string = process.cwd()): void {
  const lockPath = architectureHookLockPath(cwd);
  for (;;) {
    try {
      mkdirSync(lockPath);
      writeFileSync(join(lockPath, "holder"), `${process.pid}\n${Date.now()}\n`);
      break;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") {
        throw error;
      }
      if (!architectureLockHolderAlive(lockPath)) {
        try {
          rmSync(lockPath, { recursive: true, force: true });
        } catch {
          // successor won the steal
        }
        continue;
      }
      try {
        const ageMs = Date.now() - statSync(lockPath).mtimeMs;
        if (ageMs > 10 * 60 * 1000) {
          rmSync(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      console.log(`waiting for path-scoped architecture lock at ${lockPath}`);
      sleepSync(250);
    }
  }
  try {
    fn();
  } finally {
    rmSync(lockPath, { recursive: true, force: true });
  }
}

function pnpm(script: string): string[] {
  return ["pnpm", script];
}

function buildBaseOpenClawSteps(profile: HookProfile, changedFiles: string[]): HookStep[] {
  const steps: HookStep[] = [
    // FIRST and UNCONDITIONAL (not path-scoped: a big binary or .env file can arrive
    // in any commit shape, and the coordinator's worktree-per-lane rule demands the
    // refusal before anything else runs). Pre-commit scans the staged set; pre-push
    // and strict scan origin/main..HEAD so an added-then-deleted blob is still refused.
    // local-exam never reaches this builder, so it pays nothing.
    {
      label: "Large-file / .env / .bak guard",
      command:
        profile === "pre-commit"
          ? buildLargeFileGuardCommand("--staged")
          : buildLargeFileGuardCommand("--push"),
      reason: "big binaries go to the asset store and secrets/backups never commit — fail closed, allowlist only",
    },
    // Formerly FIRST, and only fires for integrate lands (the wrapper's env marker or a wt/* merge parent),
    // so ordinary commits on main are untouched. Keying on "product paths staged" would demand a
    // report for every commit, which is how a gate gets disabled.
    //
    // Installed because the designed-but-uninstalled version was worth nothing: friction that is
    // never wired is ZERO friction, and calling it "high friction, not a boundary" was an honest
    // label used as grounds to defer installing it.
    {
      label: "Integrate gate (land path only)",
      command: pnpm("openclaw:integrate-gate"),
      reason: "a land must present a clean merge-kill report for the exact tree being committed",
    },
    {
      label: "OpenClaw drift check",
      command: pnpm("docs:drift-check"),
      reason: "protected guardrails, registries, and generated artifact posture stay aligned",
    },
    {
      label: "Agent coordination alignment",
      command: pnpm("agent:alignment"),
      reason: "canonical state files remain coherent for repo-native agents",
    },
      /**
       * UNCONDITIONAL, and that is the point. On 2026-08-24 four commits improved a published
       * humanoid nothing loads, and every gate in this file passed all of them, because each
       * accepted a self-description of product relevance — a path, a declared factory step, an
       * attached proof. None consulted the consumer graph. This step IS the consumer graph.
       *
       * It is deliberately NOT path-scoped like the architecture step: the asset that caused this
       * was emitted as a SIDE EFFECT of a provenance slice, so a commit need not look asset-shaped
       * to publish an orphan.
       *
       * See docs/openclinxr/postmortem-anny-fixture-polish-2026-08-25.md.
       */
      {
        label: "Published humanoids are cast or declared",
        command: pnpm("assets:reachability"),
        reason: "a published humanoid must be reachable by the cast resolver or say what it is instead",
      },
      /**
       * The asset-registry client entry must not value-reach a node: builtin.
       *
       * The gate for this was written for #715 and then run by nobody. On 2026-09-09 a second
       * node-only module (layout-variation.ts, node:crypto) was value-exported from the "." entry
       * and apps/ui-xr stopped booting entirely — every page load died on
       * `Module "node:crypto" has been externalized for browser compatibility`. The gate was RED
       * the whole time, and additionally red on two consumer paths that had moved, so even a
       * manual run would have looked like noise.
       *
       * NOT path-scoped, for the same reason as the step above: a one-line re-export added while
       * landing something else is exactly how this arrives, and such a commit does not look
       * entry-shaped.
       */
      {
        label: "Client entry reaches no node: builtin",
        command: pnpm("assets:client-entry-node-free"),
        reason: "a node: builtin value-reachable from the browser entry breaks every page load, silently",
      },
      /**
       * A shipped asset's recorded licence must match the tool that built it.
       *
       * One ledger row said MPFB2 is AGPL-3; the installed 2.0.15 manifest declares
       * SPDX:GPL-3.0-or-later. The wrong label had reached the licenceChain of all eight shipped
       * humanoid provenance records. NOT path-scoped, because it arrived through a generator: a
       * commit that rebakes an asset stages the provenance, and a commit that regenerates the
       * ledger stages neither the row nor the assets.
       */
      {
        label: "Shipped licence records match the installed tool",
        command: pnpm("assets:licence-record-truthful"),
        reason: "a shipped asset that misstates its build tool's licence is a compliance claim nobody measured",
      },
      /*
       * MEASURED 2026-09-10: every shipped humanoid's glTF asset block was exactly
       * {generator, version} while a CC-BY kit was welded into three of them and served at a public
       * URL. A website credits page reaches a learner; it does not reach someone who fetches the
       * .glb. This step re-derives each body's notice from the components actually in the file and
       * fails when the bytes and the obligation disagree in EITHER direction — a missing credit, or
       * a credit on a body that owes none.
       */
      {
        label: "Shipped bytes carry the attribution their components oblige",
        command: pnpm("assets:shipped-notice"),
        reason: "a CC-BY component in a publicly fetchable mesh whose bytes name no author is an unmet obligation",
      },
  ];

  const architectureStep = buildArchitectureStep(profile, changedFiles);
  if (architectureStep) {
    steps.push(architectureStep);
  }

  const typecheckBaselineStep = buildTypecheckBaselineStep(profile, changedFiles);
  if (typecheckBaselineStep) {
    steps.push(typecheckBaselineStep);
  }

  const lockfileDriftStep = buildLockfileDriftStep(changedFiles);
  if (lockfileDriftStep) {
    steps.push(lockfileDriftStep);
  }

  steps.push({
    label: "OpenClaw post-slice record check",
    command: pnpm("openclaw:post-slice"),
    reason: "required per-slice markers remain discoverable for agentic continuation",
  });

  return steps;
}

/**
 * Exact staged scope for the Touched gate (ph114). When the hook resolved an
 * explicit commit file set (staged-only, under the caller's commit index),
 * that set IS the scope; otherwise fall back to the classification set so
 * unit callers (`stepsForProfile(profile, staged)`) keep prior behavior.
 */
export function testTouchedScope(changedFiles: string[], commitFiles?: string[]): string[] {
  return commitFiles ?? changedFiles;
}

/**
 * The commit gate's related-test step. The EXACT staged file list travels as a
 * structured CLI arg (`--commit-files-b64 <base64(JSON string[])>`); commit
 * mode in test-touched.ts consumes that list exclusively and never re-queries
 * unstaged/untracked/real index. Array-form spawn: no shell, no escaping loss.
 */
export function buildTestTouchedStep(commitFiles: string[]): HookStep {
  return {
    label: "Touched related tests (pre-commit full gate)",
    command: ["pnpm", "test:touched", COMMIT_FILES_B64_ARG, encodeCommitFileSet(commitFiles)],
    reason:
      "the commit is the full gate — workers iterate with pnpm test:touched and never hand-run full suites (explicit commit file set; never re-queries working changes)",
  };
}

/** CLI flag test-touched.ts consumes for the explicit commit file set. */
export const COMMIT_FILES_B64_ARG = "--commit-files-b64";

/**
 * HEAD sha for the per-push sampled sweep, resolved at hook time (never a literal).
 * An explicit sha (tests) wins; otherwise `git rev-parse HEAD`. Undefined when
 * git cannot answer — the caller then leaves the sample unset (full sweep, safe).
 */
export function resolvePrePushHeadSha(explicit?: string, cwd?: string): string | undefined {
  if (explicit !== undefined && explicit.length > 0) {
    return explicit;
  }
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: cwd ?? process.cwd(),
      encoding: "utf8",
      env: gitEnvWithoutInheritedRepoVars(),
    }).trim();
    return sha.length > 0 ? sha : undefined;
  } catch {
    return undefined;
  }
}

function buildPathAwareSteps(profile: HookProfile, changedFiles: string[], commitFiles?: string[], headSha?: string): HookStep[] {
  const publicAssetChanged = matchesAnyPath(changedFiles, [
    /^README\.md$/u,
    /^docs\/(?:index\.html|styles\.css|assets\/)/u,
    /^\.github\/workflows\/pages\.yml$/u,
  ]);
  const productCodeChanged = matchesAnyPath(changedFiles, [
    /^apps\//u,
    /^packages\//u,
    /^tools\/openclinxr\/(?:factory|openclaw|evidence)\//u,
    /^package\.json$/u,
    /^turbo\.json$/u,
  ]);

  // Mirrors the architecture path-scoped rule: the suite that guards the delegation loop runs
  // when, and only when, a staged file lives in the directory it guards. Without this, a commit
  // touching the dispatcher/board/sweep/hook-runner itself never pays for the contracts that
  // guard them (measured 2026-08-24: three files red for 18, 5 and 2 days behind exactly this gap).
  const openclawCodeChanged = matchesAnyPath(changedFiles, [/^tools\/openclinxr\/openclaw\//u]);

  // Same pattern, scoped to `tools/openclinxr/evidence/scene-closure/proofs/sc-05/`. `tools/` is
  // not a pnpm workspace package (see `pnpm-workspace.yaml`), so `packages:test:affected` — the
  // ONLY test step `pre-push` runs for `productCodeChanged` — can never reach it: turbo filters to
  // `@openclinxr/*` / `@cellix/*` package names, and nothing under `tools/` has one. MEASURED: two
  // SC-05 proof tests here sat red on main from 90f179882 onward with no gate ever failing on
  // them — the walk-clip rename that broke `decodePhysician()` shipped clean because nothing
  // pre-push runs ever imported that file.
  //
  // SCOPED TO SC-05, NOT THE WHOLE `tools/openclinxr/evidence/` TREE. `//#test:tools` (`vitest run
  // tools/`, root `vitest.config.ts` — what `pnpm test` and `pnpm test:tools` already run) covers
  // the whole tree, but MEASURED: `tools/openclinxr/evidence/scene-closure/proofs/sc-00/
  // rubric-controls.ts` carries the SAME retired-clip-name defect this slice fixed in the SC-05
  // proofs (`SHIPPED_WALK_CLIP = "openclinxr_retarget_walk_formal_cc0"`), and running the whole tree
  // would make THIS step red on a pre-existing, unrelated SC-00 defect this slice was not asked to
  // fix. Wiring exactly the directory this slice was asked to un-rot avoids importing that failure
  // into the gate; the SC-00 defect is a separate, tracked follow-up.
  const sc05EvidenceChanged = matchesAnyPath(changedFiles, [
    /^tools\/openclinxr\/evidence\/scene-closure\/proofs\/sc-05\//u,
  ]);

  const teethSwapToolChanged = matchesAnyPath(changedFiles, [
    // tsk_50e2c327ce8b3d73: teeth-swap dir has no package.json, so turbo 'Affected package tests' never reaches it.
    /^tools\/openclinxr\/asset-pipeline\/makeclothes\/teeth-swap\//u,
  ]);

  // #739 follow-up: the teeth retreat is a post-export byte edit that any pipeline path which
  // rewrites a shipped GLB without running the retreat station silently drops (measured
  // 2026-09-27: the CC0 fitted-teeth rebake moved teeth forward ~10 mm while the retreat step
  // only runs inside the materializer export path). Run the teeth-behind-face instrument when a
  // shipped humanoid GLB changes or when the materializer/motion-bind stages change.
  const teethRetreatChanged = matchesAnyPath(changedFiles, [
    /^apps\/ui-xr\/public\/(?:generated-humanoids|xr-assets)\/.*\.glb$/u,
    /^tools\/openclinxr\/evidence\/blender\/materialize_mpfb_humanoid_candidate\.py$/u,
    /^tools\/openclinxr\/factory\/(?:bind-walk-clip-all|graft-bound-clip)\.ts$/u,
  ]);

  const steps: HookStep[] = [];

  const biomeStep = buildBiomeStep(changedFiles);
  if (biomeStep) {
    steps.push(biomeStep);
  }

  const outOfPackageLintStep = buildOutOfPackageLintStep(changedFiles, loadOutOfPackageLintOwners());
  if (outOfPackageLintStep) {
    steps.push(outOfPackageLintStep);
  }

  if (profile === "pre-commit") {
    const pyTestStep = buildOutOfPackagePyTestStep(changedFiles, loadOutOfPackageOwners("test"));
    if (pyTestStep) {
      steps.push(pyTestStep);
    }
  }

  const knipStep = buildKnipStep(changedFiles);
  if (knipStep) {
    steps.push(knipStep);
  }

  if (profile === "pre-push") {
    steps.push(buildToolsCruftStep());
    const e18eStep = buildE18eStep(changedFiles);
    if (e18eStep) {
      steps.push(e18eStep);
    }
  }

  if (publicAssetChanged || process.env.OPENCLINXR_HOOK_PUBLIC_ASSETS === "1") {
    steps.push({
      label: "Public site validation",
      command: pnpm("pages:validate"),
      reason: "public README/site links, source posture, and snapshot markers remain valid",
    });
  }

  if (profile === "pre-commit" && openclawCodeChanged) {
    steps.push({
      label: "OpenClaw suite (openclaw code staged)",
      command: ["pnpm", "exec", "vitest", "run", "tools/openclinxr/openclaw/"],
      reason:
        "a staged file under tools/openclinxr/openclaw/ can break the delegation loop — the contracts guarding it must run",
    });
  }

  // The worker brief's Test loop names the commit as the full gate, so the gate must exist:
  // related tests for every staged .ts/.tsx file run here, which is exactly what
  // `pnpm test:touched` resolves to at commit time (staged vs HEAD is its input set).
  if (profile === "pre-commit" && testTouchedScope(changedFiles, commitFiles).some((f) => /\.tsx?$/u.test(f))) {
    steps.push(buildTestTouchedStep(testTouchedScope(changedFiles, commitFiles)));
  }

  if (profile === "pre-push" && productCodeChanged) {
    const sha = resolvePrePushHeadSha(headSha);
    if (sha === undefined) console.warn("pre-push: HEAD sha unresolved, station sample unset (full sweep)");
    steps.push({
      label: "Affected package tests",
      command: pnpm("packages:test:affected"),
      reason: "code changes get a Turbo-scoped test pass before leaving the machine",
      ...(sha === undefined
        ? {}
        : {
            env: {
              [PRE_PUSH_STATION_SAMPLE_ENV]: PRE_PUSH_STATION_SAMPLE_SIZE,
              [PRE_PUSH_STATION_SAMPLE_SEED_ENV]: sha,
            },
          }),
    });
  }

  if (profile === "pre-push" && sc05EvidenceChanged) {
    steps.push({
      label: "SC-05 evidence proofs (tools/openclinxr/evidence/scene-closure/proofs/sc-05 changed)",
      command: ["pnpm", "exec", "vitest", "run", "tools/openclinxr/evidence/scene-closure/proofs/sc-05/"],
      reason:
        "sc-05 is not a workspace package, so 'Affected package tests' above never reaches it — this is the only pre-push step that does",
    });
  }

  if (profile === "pre-push" && teethSwapToolChanged) {
    steps.push({
      label: "Teeth-swap tool tests (tools/openclinxr/asset-pipeline/makeclothes/teeth-swap changed)",
      command: ["pnpm", "exec", "vitest", "run", "tools/openclinxr/asset-pipeline/makeclothes/teeth-swap/"],
      reason:
        "teeth-swap is not a workspace package, so 'Affected package tests' above never reaches it — its python-suites.test.ts (which runs the .py unittest suite) must run here",
    });
  }

  if (profile === "pre-push" && teethRetreatChanged) {
    steps.push({
      label: "Teeth-behind-face instrument (shipped GLB or bake stage changed)",
      command: [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "packages/openclinxr/stations/lip-sync-evidence/src/lip-sync/every-humanoids-teeth-stay-behind-its-own-face.test.ts",
      ],
      reason:
        "a rewritten humanoid GLB can silently drop the #739 teeth retreat — the instrument must run before the bytes leave the machine",
    });
  }

  if (process.env.OPENCLINXR_HOOK_AFFECTED === "1" && productCodeChanged) {
    steps.push({
      label: "Affected package tests (opt-in pre-commit)",
      command: pnpm("packages:test:affected"),
      reason: "OPENCLINXR_HOOK_AFFECTED=1 requested a stronger local gate",
    });
  }

  if (process.env.OPENCLINXR_HOOK_TYPECHECK_AFFECTED === "1" && productCodeChanged) {
    steps.push({
      label: "Affected package typecheck (opt-in)",
      command: pnpm("packages:typecheck:affected"),
      reason: "OPENCLINXR_HOOK_TYPECHECK_AFFECTED=1 requested stricter typing feedback",
    });
  }

  return steps;
}

export function stepsForProfile(
  profile: HookProfile,
  changedFiles?: string[],
  commitFiles?: string[],
  headSha?: string,
): HookStep[] {
  if (profile === "local-exam") {
    return [
      {
        label: "Local exam deterministic smoke",
        command: pnpm("local:exam:smoke"),
        reason: "ED chest-pain fixture runs with deterministic providers and review-packet trace assertions",
      },
    ];
  }

  if (profile === "strict") {
    return [
      ...buildBaseOpenClawSteps(profile, changedFiles ?? []),
      {
        label: "Full typecheck",
        command: pnpm("typecheck"),
        reason: "release branches and broad merges should repair or acknowledge the full TypeScript baseline",
      },
      { label: "Security audit", command: pnpm("security:audit"), reason: "high severity dependency audit remains visible" },
      {
        label: "Security audit policy",
        command: pnpm("security:audit-policy"),
        reason: "audit results stay inside the repo policy boundary",
      },
      { label: "License policy", command: pnpm("security:licenses"), reason: "dependency licenses stay inside approved boundaries" },
      { label: "Knip hygiene", command: pnpm("hygiene:knip"), reason: "unused files/dependencies fail closed; unused exports remain advisory via hygiene:knip:exports" },
      { label: "Biome hygiene", command: pnpm("hygiene:biome"), reason: "format/lint hygiene for release-level review" },
      { label: "E18e hygiene", command: pnpm("hygiene:e18e:analyze"), reason: "dependency hygiene analyzer for broad merge review" },
    ];
  }

  const files = changedFiles ?? changedFilesForProfile(profile);
  const steps = [...buildBaseOpenClawSteps(profile, files), ...buildPathAwareSteps(profile, files, commitFiles, headSha)];
  if (profile === "pre-push") {
    // Thinning gate FIRST (before the large-file guard): a push that grows
    // non-product surface or pins artifacts must fail before anything else runs.
    // License policy runs right after it; both are fast and path-independent.
    steps.unshift(
      {
        label: "Thinning policy",
        command: ["pnpm", "exec", "tsx", "tools/thinning/check-thinning.ts"],
        reason: "non-product surface may only shrink — fail closed before the push leaves the machine",
      },
      {
        label: "Security licenses",
        command: pnpm("security:licenses"),
        reason: "dependency licenses stay inside approved boundaries",
      },
    );
  }
  return steps;
}

function formatCommand(command: string[]): string {
  return command.join(" ");
}

/**
 * Host-repo git fingerprint used around the OpenClaw suite step.
 * Captures HEAD, core.bare, and porcelain so a suite that stages deletions
 * or flips the checkout to bare refuses the commit instead of capturing it.
 */
export function snapshotGitState(cwd: string = process.cwd()): string {
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      env: gitEnvWithoutInheritedRepoVars(),
    }).trim();
    let bare = "unset";
    try {
      bare = execFileSync("git", ["config", "--get", "core.bare"], {
        cwd,
        encoding: "utf8",
        env: gitEnvWithoutInheritedRepoVars(),
      }).trim();
    } catch {
      bare = "unset";
    }
    const porcelain = execFileSync("git", ["status", "--porcelain"], {
      cwd,
      encoding: "utf8",
      env: gitEnvWithoutInheritedRepoVars(),
    });
    return `HEAD=${head}\nbare=${bare}\n${porcelain}`;
  } catch (error) {
    return `UNREADABLE:${error instanceof Error ? error.message : String(error)}`;
  }
}

export function assertRepoUnchanged(before: string, after: string): void {
  if (before === after) {
    return;
  }
  throw new Error(
    `OpenClaw suite mutated the host repo git state.\nbefore:\n${before}\nafter:\n${after}`,
  );
}

function runStep(step: HookStep, index: number, total: number, profile: HookProfile): HookRunResult {
  const startedAt = performance.now();
  const spawnCommand = architectureScanSpawnCommand(step);
  console.log(`\n[${index}/${total}] ${step.label}`);
  console.log(`reason: ${step.reason}`);
  console.log(`cmd: ${formatCommand(spawnCommand)}`);

  const [command, ...args] = spawnCommand;
  if (!command) {
    throw new Error(`Hook step '${step.label}' has no command.`);
  }

  const guardHostRepo = /^OpenClaw suite/u.test(step.label);
  const gitStateBefore = guardHostRepo ? snapshotGitState() : null;

  // Propagate the pre-commit staged set so the size gate (file-size-budgets) scopes
  // to what THIS commit changes instead of the whole working tree. Pre-push and
  // strict keep the full-tree sweep: their architecture step is turbo `pnpm
  // architecture` and no staged-set scoping applies (#361).
  let env = { ...process.env };
  if (profile === "pre-commit" && step.label.startsWith("Architecture fitness rules")) {
    const staged = stagedFilesForPreCommit();
    if (staged.length > 0) {
      env.OPENCLINXR_HOOK_STAGED_FILES = staged.join("\n");
    }
  }
  env = withArchitectureScanLoadEnv(step, env);
  // Turbo's default concurrency saturates the machine and causes 5 s vitest
  // timeouts in packages like xr-scene under parallel load. Cap it for the
  // hook run so the tests pass for real.
  if (step.label === "Affected package tests") {
    env.TURBO_CONCURRENCY ??= "2";
  }
  if (step.env !== undefined) {
    env = { ...env, ...step.env };
  }

  let result: ReturnType<typeof spawnSync> | undefined;
  if (isPathScopedArchitectureStep(step)) {
    withPathScopedArchitectureLock(() => {
      result = spawnSync(command, args, { stdio: "inherit", env });
    });
  } else {
    result = spawnSync(command, args, { stdio: "inherit", env });
  }
  if (result === undefined) {
    throw new Error(`Hook step '${step.label}' released the architecture lock without spawning.`);
  }
  const elapsedMs = performance.now() - startedAt;
  if (gitStateBefore !== null) {
    try {
      assertRepoUnchanged(gitStateBefore, snapshotGitState());
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return { step, status: 1, elapsedMs };
    }
  }
  return { step, status: result.status, elapsedMs };
}

function printSummary(profile: HookProfile, results: HookRunResult[]): void {
  const failed = results.filter((result) => result.status !== 0);
  console.log(`\nOpenClaw hook profile '${profile}' finished ${failed.length === 0 ? "green" : "red"}.`);
  for (const result of results) {
    const seconds = (result.elapsedMs / 1000).toFixed(1);
    const status = result.status === 0 ? "ok" : `failed:${result.status ?? "signal"}`;
    console.log(`- ${status} ${result.step.label} (${seconds}s)`);
  }

  if (failed.length > 0) {
    console.error("\nFailed hook step(s):");
    for (const result of failed) {
      console.error(`- ${result.step.label}: rerun '${formatCommand(result.step.command)}'`);
    }
  }
}

export async function runAgenticHookProfile(profile: HookProfile): Promise<number> {
  const changedFiles = changedFilesForProfile(profile);
  // Exact staged-only set under the CALLER's commit index (ph114): honored via
  // commitScopedGitEnv inside stagedFilesForPreCommit, then passed explicitly
  // to the Touched step so test:touched never re-queries working git state.
  const commitFiles = profile === "pre-commit" ? stagedFilesForPreCommit() : undefined;
  const steps = stepsForProfile(profile, changedFiles, commitFiles);
  const results: HookRunResult[] = [];

  console.log(`OpenClaw agentic hook runner: ${profile}`);
  console.log("Use OPENCLAW_SKIP_HOOKS=1 only for intentional emergency bypasses.");
  if (profile === "pre-commit") {
    const mode = classifyArchitectureInvocation(profile, changedFiles);
    console.log(`Architecture invocation: ${mode} (staged files: ${changedFiles.length})`);
  }
  if (profile !== "strict") {
    console.log("Typecheck error-count ratchet runs on architecture-relevant pre-commit; OPENCLINXR_HOOK_TYPECHECK_AFFECTED=1 still opts into packages:typecheck:affected.");
  }

  for (const [index, step] of steps.entries()) {
    const result = runStep(step, index + 1, steps.length, profile);
    results.push(result);
    if (result.status !== 0) {
      printSummary(profile, results);
      return result.status ?? 1;
    }
  }

  printSummary(profile, results);
  return 0;
}

async function main(): Promise<void> {
  const profile = normalizeProfile(process.argv.slice(2));
  process.exitCode = await runAgenticHookProfile(profile);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
