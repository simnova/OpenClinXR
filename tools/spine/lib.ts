import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { programPath } from "../openclinxr/safety/run-program.js";
import { checkCaptureStorage, parseTurboCacheStats, recordCaptureOutput } from "./report.js";

export const REPO = process.cwd();

export function fail(message: string): never {
  throw new Error(message);
}

export function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export type RunResult = { code: number; output: string };

/**
 * Terminate a child's whole process group on POSIX. Children spawn detached
 * (their own group, gid === pid), so killing `-pid` reaches grandchildren a
 * direct-child kill misses (vitest workers under pnpm, say) without ever
 * signalling this process's group: the pid guard excludes it and the group
 * is the child's own. Falls back to the direct child when the group is
 * already gone. A descendant that setsid()s escapes the group; nothing
 * short of a cgroup can close that, and no check here does it.
 */
function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (process.platform !== "win32" && pid !== undefined && pid !== process.pid) {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Group already gone (or never created): fall through to the child.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited; the close/timeout path settles the promise either way.
  }
}

/** One failing page test prints whole DOM trees, so a small limit loses the start of its report. */
export const KEPT_OUTPUT_CHARS = 4_000_000;

export function runCmd(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: Record<string, string>; signal?: AbortSignal | undefined } = {},
): Promise<RunResult> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const signal = opts.signal;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error(`aborted: ${cmd} ${args.join(" ")}`));
      return;
    }
    const program = cmd.includes("/") ? cmd : programPath(cmd);
    if (program === undefined) {
      reject(new Error(`${cmd} is not installed in an absolute PATH folder outside this checkout`));
      return;
    }
    const child = spawn(program, args, {
      cwd: opts.cwd ?? REPO,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
      // POSIX: own process group so a timeout/abort can kill the tree. Normal
      // completion, output capture and exit codes are unchanged.
      detached: process.platform !== "win32",
    });
    let out = "";
    const keep = (chunk: Buffer) => {
      out += chunk.toString();
      if (out.length > KEPT_OUTPUT_CHARS) out = out.slice(-KEPT_OUTPUT_CHARS);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    let settled = false;
    // Full output capture for the CI failure report/log artifact (CIDENSE):
    // the runner's AsyncLocalStorage store, when one is active for this check.
    const capture = checkCaptureStorage.getStore();
    const recordCapture = () => {
      if (capture === undefined) return;
      recordCaptureOutput(capture, out);
      // The Turbo summary line, wherever it appears (direct turbo calls and
      // the packages:* scripts that wrap turbo alike).
      const stats = parseTurboCacheStats(out);
      if (stats !== undefined) {
        capture.turboCached += stats.cached;
        capture.turboTotal += stats.total;
        capture.hasTurbo = true;
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const settleReject = (error: Error) => {
      if (settled) return;
      settled = true;
      recordCapture();
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      killProcessTree(child);
      settleReject(signal?.reason instanceof Error ? signal.reason : new Error(`aborted: ${cmd} ${args.join(" ")}`));
    };
    const timer = setTimeout(() => {
      killProcessTree(child);
      settleReject(new Error(`timed out after ${timeoutMs}ms: ${cmd} ${args.join(" ")}\n${out.slice(-2000)}`));
    }, timeoutMs);
    child.once("error", (error) => settleReject(error));
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      recordCapture();
      cleanup();
      resolve({ code: code ?? 1, output: out });
    });
    // Abort after spawn but before this listener lands still fires (the
    // check above only covers pre-spawn aborts); listeners are already on.
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function tailOf(output: string, lines = 25): string {
  return output.split("\n").slice(-lines).join("\n");
}

/**
 * Affected mode: when SPINE_AFFECTED_BASE is set (pre-push locally, the PR
 * merge-base in pull-request CI), checks run only what the diff since that
 * ref can affect. A diff touching a global file (below) falls back to the
 * full run, because everything reads those files. No env (push to main, or
 * an unusable base) means full runs, unchanged.
 */
export const ROOT_CONFIG_FILES = [
  "vitest.config.ts",
  "tsconfig.base.json",
  "tsconfig.json",
  "tsconfig.archunit.json",
  "tsconfig.ide.json",
  "tsconfig.root-tools.json",
  "tsconfig.tools-relaxed.json",
  "tsconfig.tools-strict.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "turbo.json",
  "biome.json",
  "mise.toml",
  ".nvmrc",
  ".node-version",
  "thinning-policy.json",
  "knip.json",
  ".gitignore",
];

const GLOBAL_PREFIXES = ["tools/spine/", ".github/workflows/", ".githooks/"];

function baseName(file: string): string {
  const slash = file.lastIndexOf("/");
  return slash >= 0 ? file.slice(slash + 1) : file;
}

/** A file whose change can alter check behaviour repo-wide, so affected mode must fall back to full. */
export function isGlobalFile(file: string): boolean {
  if (ROOT_CONFIG_FILES.includes(file)) return true;
  if (GLOBAL_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  // Package-local manifests/configs are NOT global: Turbo hashes them per-package
  // and `--affected`/per-package test:unit will select only the owning package + dependents.
  // Root-level config files (no '/' in path) remain global.
  if (!file.includes("/")) {
    const name = file;
    if (name === "package.json") return true;
    if (/^tsconfig[^/]*\.json$/.test(name)) return true;
    if (/^vitest(\..*)?\.config\.[^/]+$/.test(name)) return true;
    if (name === "vitest.workspace.ts") return true;
    if (/^vite\.config\./.test(name)) return true;
  }
  return false;
}

/** First changed file that forces a full run, if any. */
export function globalChangeReason(files: string[]): string | undefined {
  return files.find((file) => isGlobalFile(file));
}

export function touchesRootConfig(files: string[]): boolean {
  return globalChangeReason(files) !== undefined;
}

export function touchesGlobalConfig(files: string[]): boolean {
  return touchesRootConfig(files);
}

export function affectedBase(): string | undefined {
  const base = process.env["SPINE_AFFECTED_BASE"]?.trim();
  return base ? base : undefined;
}

/**
 * Tracked files differing from `base` (committed branch diff plus working tree). Fails closed on a bad ref.
 * `--no-renames` lists both sides of every rename/move: with rename detection
 * git reports only the new path, hiding the old path (and its package) from
 * affected selection.
 */
export function changedFilesSince(base: string, cwd: string = REPO): string[] {
  try {
    return execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .split("\0")
      .filter(Boolean);
  } catch {
    fail(`SPINE_AFFECTED_BASE=${base} is not a usable git ref (git diff failed); refusing affected mode`);
  }
}

/**
 * New paths of files renamed/moved since `base`, computed WITH rename
 * detection (`--diff-filter=R`). vitest `--changed` computes its own diff
 * and may apply rename detection, so a rename can hide the old path from
 * test selection; callers that rely on `--changed` must fall back to a
 * full run when this is non-empty. Fails closed on a bad ref.
 */
export function renamedFilesSince(base: string, cwd: string = REPO): string[] {
  try {
    return execFileSync("git", ["diff", "--name-only", "--diff-filter=R", "-z", base], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .split("\0")
      .filter(Boolean);
  } catch {
    fail(`SPINE_AFFECTED_BASE=${base} is not a usable git ref (git diff failed); refusing affected mode`);
  }
}

export type AffectedContext = {
  /** Usable affected base, or undefined when spine must run full (no env, or a bad ref). */
  base: string | undefined;
  changed: string[];
  /** First global file in the diff, forcing every check full. */
  globalReason: string | undefined;
  /** The env value that could not be used as a git ref, when that is why base is undefined. */
  badBase: string | undefined;
};

const changedByBase = new Map<string, string[]>();
let warnedBadBase: string | undefined;

/**
 * Resolve the affected context once per distinct base. An unusable base
 * (missing ref, shallow checkout, typo) disables affected mode and runs the
 * full spine — loudly, never silently skipping tests. This is the lib-side
 * half of the CI rule; the workflow also only exports a base it resolved.
 */
export function affectedContext(): AffectedContext {
  const raw = affectedBase();
  if (raw === undefined) return { base: undefined, changed: [], globalReason: undefined, badBase: undefined };
  let changed = changedByBase.get(raw);
  if (changed === undefined) {
    try {
      changed = changedFilesSince(raw);
      changedByBase.set(raw, changed);
    } catch {
      if (warnedBadBase !== raw) {
        warnedBadBase = raw;
        console.log(
          `spine: SPINE_AFFECTED_BASE=${raw} is not a usable git ref; running the FULL spine (affected mode disabled, no checks skipped)`,
        );
      }
      return { base: undefined, changed: [], globalReason: undefined, badBase: raw };
    }
  }
  return { base: raw, changed, globalReason: globalChangeReason(changed), badBase: undefined };
}

/** One uniform log line per check so CI logs prove which mode ran and why. */
export function logMode(check: string, mode: "full" | "affected" | "skipped", reason: string): void {
  console.log(`${check}: mode=${mode} ${reason}`);
}

// ---------------------------------------------------------------------------
// Workspace dependency graph (package.json based, the same edges pnpm/Turbo
// resolve). Used to include dependents when a dependency package changes:
// selecting only the packages whose own directory changed misses exactly the
// cross-package breakage the spine exists to catch.

export type WorkspacePackage = {
  name: string;
  dir: string;
  dependencies: string[];
  scripts: string[];
};

type ManifestShape = {
  name?: unknown;
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  peerDependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
};

/** Read every workspace package manifest under packages/ and apps/ from the index. Throws on git failure. */
export function workspacePackages(): WorkspacePackage[] {
  const out = execFileSync("git", ["ls-files"], { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const manifests = out
    .split("\n")
    .filter((file) => file.endsWith("/package.json") && (file.startsWith("packages/") || file.startsWith("apps/")));
  const raw: WorkspacePackage[] = [];
  for (const file of manifests.sort()) {
    let parsed: ManifestShape;
    try {
      parsed = JSON.parse(readFileSync(join(REPO, file), "utf8")) as ManifestShape;
    } catch {
      // An unreadable manifest is the build check's failure to report; leaving
      // the package out of the graph makes its files "unknown", which callers
      // treat conservatively (full), never as "unaffected".
      continue;
    }
    if (typeof parsed.name !== "string" || parsed.name.length === 0) continue;
    const deps = new Set<string>();
    for (const field of [parsed.dependencies, parsed.devDependencies, parsed.peerDependencies, parsed.optionalDependencies]) {
      if (field) for (const key of Object.keys(field)) deps.add(key);
    }
    raw.push({
      name: parsed.name,
      dir: dirname(file),
      dependencies: [...deps].sort((a, b) => Number(a > b) - Number(a < b)),
      scripts: parsed.scripts ? Object.keys(parsed.scripts).sort((a, b) => Number(a > b) - Number(a < b)) : [],
    });
  }
  const names = new Set(raw.map((pkg) => pkg.name));
  return raw.map((pkg) => ({ ...pkg, dependencies: pkg.dependencies.filter((dep) => names.has(dep)) }));
}

export function workspacePackagesOrEmpty(): WorkspacePackage[] {
  try {
    return workspacePackages();
  } catch {
    return [];
  }
}

/** The workspace package containing `file` (deepest matching dir wins), if any. */
export function packageForFile(file: string, packages: readonly WorkspacePackage[]): WorkspacePackage | undefined {
  let best: WorkspacePackage | undefined;
  for (const pkg of packages) {
    if (file.startsWith(`${pkg.dir}/`) && (best === undefined || pkg.dir.length > best.dir.length)) best = pkg;
  }
  return best;
}

function closure(seed: Iterable<string>, packages: readonly WorkspacePackage[], next: (pkg: WorkspacePackage) => string[]): Set<string> {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg] as const));
  const seen = new Set<string>([...seed]);
  const queue = [...seen];
  while (queue.length > 0) {
    const current = queue.pop() as string;
    const pkg = byName.get(current);
    if (!pkg) continue;
    for (const name of next(pkg)) {
      if (!seen.has(name)) {
        seen.add(name);
        queue.push(name);
      }
    }
  }
  return seen;
}

/** Seed packages plus every package that (transitively) depends on them. */
export function dependentsClosure(seed: Iterable<string>, packages: readonly WorkspacePackage[]): Set<string> {
  const dependents = new Map<string, string[]>();
  for (const pkg of packages) {
    for (const dep of pkg.dependencies) {
      const list = dependents.get(dep) ?? [];
      list.push(pkg.name);
      dependents.set(dep, list);
    }
  }
  return closure(seed, packages, (pkg) => dependents.get(pkg.name) ?? []);
}

/** Seed packages plus every workspace package they (transitively) depend on. */
export function dependenciesClosure(seed: Iterable<string>, packages: readonly WorkspacePackage[]): Set<string> {
  return closure(seed, packages, (pkg) => pkg.dependencies);
}

/** Packages directly containing a changed file. */
export function changedPackageNames(files: string[], packages: readonly WorkspacePackage[]): Set<string> {
  const names = new Set<string>();
  for (const file of files) {
    const pkg = packageForFile(file, packages);
    if (pkg) names.add(pkg.name);
  }
  return names;
}

/** Changed packages plus all their dependents: the packages a diff can affect. */
export function affectedPackageNames(files: string[], packages: readonly WorkspacePackage[]): Set<string> {
  return dependentsClosure(changedPackageNames(files, packages), packages);
}

const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts",
  ".json", ".css", ".scss", ".less", ".html", ".htm", ".xml",
]);

function extensionOf(file: string): string {
  const name = baseName(file);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** Documentation/prose that no TS build, test, or integration check executes. */
export function isInertFile(file: string): boolean {
  if (file.startsWith("docs/")) return true;
  const ext = extensionOf(file);
  if (ext === ".md" || ext === ".rst") return true;
  const name = baseName(file);
  return name === "LICENSE" || name.startsWith("LICENSE-") || name === "NOTICE";
}

export function isCodeLikeFile(file: string): boolean {
  return CODE_EXTENSIONS.has(extensionOf(file));
}

/**
 * Changed files that belong to no workspace package and are not inert.
 * Callers treat a non-empty result conservatively (fall back to running the
 * check), because an outside-the-graph file can still be imported or read
 * by path (test helpers, root schemas, tools). Any non-inert file counts,
 * not only code-like ones: fixtures, schemas and assets under tests/,
 * schemas/, .openclinxr/ or scripts/ can be read by path invisibly to the graph.
 */
export function unknownCodeFiles(files: string[], packages: readonly WorkspacePackage[]): string[] {
  return files.filter((file) => packageForFile(file, packages) === undefined && !isInertFile(file));
}

/**
 * Affected packages for one turbo task (`build`, `typecheck`), including
 * dependents, restricted to packages that declare that script. `unknown`
 * lists changed non-inert files outside every package (minus any
 * `excludeUnknownPrefixes`); callers fall back to full when it is
 * non-empty rather than guessing they are irrelevant.
 */
export function affectedPackagesForScript(
  files: string[],
  packages: readonly WorkspacePackage[],
  script: string,
  opts: { excludeUnknownPrefixes?: string[] } = {},
): { names: string[]; unknown: string[] } {
  const excluded = opts.excludeUnknownPrefixes ?? [];
  const affected = affectedPackageNames(files, packages);
  const names = packages
    .filter((pkg) => affected.has(pkg.name) && pkg.scripts.includes(script))
    .map((pkg) => pkg.name)
    .sort();
  const unknown = unknownCodeFiles(files, packages).filter((file) => !excluded.some((prefix) => file.startsWith(prefix)));
  return { names, unknown };
}

export type Relevance = { relevant: boolean; reason: string };

/**
 * Whether a diff can affect a check whose inputs are `targetNames` plus
 * everything those targets depend on. A changed file in a dependency (or in
 * a target itself) is relevant; a changed file in an unrelated package is
 * not; any other non-inert file outside every package is treated as
 * relevant, because path-based imports and fixture reads are invisible to
 * the graph.
 */
export function relevanceForTargets(
  changed: string[],
  packages: readonly WorkspacePackage[],
  targetNames: readonly string[],
  opts: { extraPrefixes?: string[] } = {},
): Relevance {
  const deps = dependenciesClosure(targetNames, packages);
  const extra = opts.extraPrefixes ?? [];
  for (const file of changed) {
    if (isInertFile(file)) continue;
    if (extra.some((prefix) => file.startsWith(prefix))) {
      return { relevant: true, reason: `changed ${file} is an explicit input of this check` };
    }
    const pkg = packageForFile(file, packages);
    if (pkg) {
      if (deps.has(pkg.name)) return { relevant: true, reason: `changed ${file} is in ${pkg.name}, a dependency of ${targetNames.join(",")}` };
      continue;
    }
    return { relevant: true, reason: `changed ${file} is outside every workspace package; treating it as relevant` };
  }
  return { relevant: false, reason: `no changed file is in ${targetNames.join(",")} or their dependencies` };
}

export function pythonRelevantFile(file: string): boolean {
  return file.endsWith(".py") || file.endsWith("/requirements-test.txt") || file.startsWith("tools/") || file.startsWith("apps/ui-xr/public/");
}

/**
 * Turbo mutex: no two turbo invocations may overlap, because they share
 * `dist/**`, `*.tsbuildinfo`, the graphql generated sources and the single
 * TURBO_CACHE_DIR. Held only around the turbo subprocess itself, never
 * across a check body, and never nested (no check calls a turbo helper from
 * inside another) — so the promise chain cannot deadlock and a failed turbo
 * run always releases the next waiter.
 */
let turboTail: Promise<void> = Promise.resolve();

export async function withTurboMutex<T>(task: () => Promise<T>): Promise<T> {
  let release: () => void = () => undefined;
  const acquired = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = turboTail;
  turboTail = previous.then(() => acquired);
  await previous;
  try {
    return await task();
  } finally {
    release();
  }
}

/** The one Turborepo cache folder, shared with the root `packages:*` scripts, so each reuses the others' results. */
export function turboCacheDir(): string {
  return process.env["TURBO_CACHE_DIR"] || `${process.env["HOME"] ?? ""}/.cache/openclinxr/turbo`;
}

/** test:unit depends on build and ^build, so it can launch the same Vite build as actor. */
export function runTurboUnit(args: string[], env: Record<string, string>): Promise<RunResult> {
  return withTurboMutex(() =>
    runCmd("pnpm", ["exec", "turbo", "run", "test:unit", "--output-logs=errors-only", ...args], { timeoutMs: 900_000, env }),
  );
}

/** Run the root `packages:build` turbo build under the turbo mutex. */
export async function runPackagesBuild(timeoutMs = 1_200_000): Promise<RunResult> {
  return withTurboMutex(() => runCmd("pnpm", ["packages:build"], { timeoutMs }));
}

/** Run a turbo build for explicit package filters (includes `^build` dependencies). Cache hits make this cheap when the builds already ran. */
export async function runTurboBuild(filters: string[], label: string): Promise<void> {
  const result = await withTurboMutex(() =>
    runCmd("pnpm", ["exec", "turbo", "run", "build", ...filters.map((filter) => `--filter=${filter}`)], {
      timeoutMs: 1_200_000,
      env: { TURBO_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1", TURBO_CACHE_DIR: turboCacheDir() },
    }),
  );
  if (result.code !== 0) fail(`${label}: turbo build (${filters.join(",")}) exited ${result.code}\n${tailOf(result.output, 30)}`);
}

/** Read a .glb JSON chunk without any three.js dependency. */
export function readGlbJson(glbPath: string): Record<string, unknown> {
  const bytes = readFileSync(glbPath);
  if (bytes.readUInt32LE(0) !== 0x46546c67) fail(`not a glb: ${glbPath}`);
  const jsonLength = bytes.readUInt32LE(12);
  return JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8")) as Record<string, unknown>;
}

export function glbMeshNames(glbJson: Record<string, unknown>): string[] {
  const meshes = (glbJson["meshes"] ?? []) as Array<{ name?: unknown }>;
  return meshes.map((mesh) => (typeof mesh.name === "string" ? mesh.name : ""));
}

export type Check = {
  name: string;
  /** What goes wrong for a learner, faculty or the factory if this check is missing. */
  risk: string;
  /** Set while the check only reports: until when. Its failures are shown as REPORTED and block nothing. */
  reportOnlyUntil?: string;
  run: () => Promise<void>;
  plant: () => Promise<void>;
};
