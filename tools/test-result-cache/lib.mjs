// IS-89 test-result-cache: pure key/probe logic shared by run.mjs and units.
// No side effects on import. All probes are parameterized by a ctx so unit
// tests can use temp repo/home/env fixtures:
//   ctx = { repoRoot, homeDir, tmpDir, env, nodeVersion, platform, arch,
//           vitestVersion, maxWorkers, harnessDir }
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { availableParallelism, homedir, tmpdir } from "node:os";
import path from "node:path";

export const TEST_TIMEOUT_MS = 30000;
export const HOOK_TIMEOUT_MS = 60000;
export const RECORD_VERSION = 2;

/** Slow-runner-safe worker count, exactly as tools/spine/checks/unit.ts. */
export function unitMaxWorkers(parallelism = availableParallelism()) {
  return Math.max(1, Math.min(8, parallelism));
}

export function defaultCtx(repoRoot, overrides = {}) {
  return {
    repoRoot: path.resolve(repoRoot),
    homeDir: homedir(),
    tmpDir: tmpdir(),
    env: process.env,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    maxWorkers: unitMaxWorkers(),
    harnessDir: path.join(path.resolve(repoRoot), "tools", "test-result-cache"),
    ...overrides,
  };
}

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

export function isUnder(abs, root) {
  if (!abs || !root) return false;
  const rel = path.relative(root, abs);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function toPosix(p) {
  return p.split(path.sep).join("/");
}

/**
 * Portable path form: repo-relative inside the repo, ~/... under HOME,
 * absolute elsewhere. A pre-existing path under os.tmpdir() keeps its
 * absolute form unless it is under HOME (demo homes nested in tmpdir).
 */
export function normalizePath(abs, ctx) {
  const resolved = path.resolve(abs);
  if (resolved === ctx.repoRoot) return ".";
  const repoRel = path.relative(ctx.repoRoot, resolved);
  if (repoRel && !repoRel.startsWith("..") && !path.isAbsolute(repoRel)) {
    const posix = toPosix(repoRel);
    // A repo directory literally named "~" (markdown link targets) must not be
    // mistaken for a HOME-relative path when probed.
    return posix.startsWith("~") ? `./${posix}` : posix;
  }
  if (isUnder(resolved, ctx.homeDir)) {
    const rel = path.relative(ctx.homeDir, resolved);
    return rel === "" ? "~" : `~/${toPosix(rel)}`;
  }
  return toPosix(resolved);
}

export function resolveNormalized(norm, ctx) {
  if (norm === "~") return ctx.homeDir;
  if (norm.startsWith("~/")) return path.join(ctx.homeDir, norm.slice(2));
  if (norm.startsWith("./")) return path.join(ctx.repoRoot, norm.slice(2));
  if (path.isAbsolute(norm)) return norm;
  return path.join(ctx.repoRoot, norm);
}

/**
 * Current probe state of a path: "absent", "dir:<listing sha256>", or
 * "file:<content sha256>". Directory listings hash sorted entry names with
 * type/size per entry; file contents get their own entries when read.
 */
export function stateOfPath(abs) {
  let st;
  try {
    st = statSync(abs);
  } catch (e) {
    return e && e.code === "ENOENT" ? "absent" : `unreadable:${e?.code ?? "unknown"}`;
  }
  if (st.isDirectory()) {
    let names;
    try {
      names = readdirSync(abs).sort();
    } catch (e) {
      return `unreadable:${e?.code ?? "unknown"}`;
    }
    const parts = names.map((name) => {
      try {
        const lst = lstatSync(path.join(abs, name));
        return `${name}:${lst.isDirectory() ? "d" : lst.size}`;
      } catch {
        return `${name}:?`;
      }
    });
    return `dir:${sha256(parts.join("\n"))}`;
  }
  try {
    return `file:${sha256(readFileSync(abs))}`;
  } catch (e) {
    return `unreadable:${e?.code ?? "unknown"}`;
  }
}

function fileStateOrAbsent(abs) {
  return existsSync(abs) ? stateOfPath(abs) : "absent";
}

function hashTree(absDir, { excludeTestFiles = false } = {}) {
  if (!existsSync(absDir)) return "absent";
  const parts = [];
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules" || name === "dist") continue;
      const full = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = lstatSync(full);
      if (st.isDirectory()) walk(full, r);
      else if (excludeTestFiles && /\.(test|spec)\.[tj]sx?$/.test(name)) continue;
      else parts.push(`${r}=${sha256(readFileSync(full))}`);
    }
  };
  walk(absDir, "");
  return sha256(parts.join("\n"));
}

function readVitestVersion(ctx) {
  if (ctx.vitestVersion) return ctx.vitestVersion;
  const pkg = path.join(ctx.repoRoot, "node_modules", "vitest", "package.json");
  try {
    return JSON.parse(readFileSync(pkg, "utf8")).version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Global (whole-suite) inputs. Git HEAD is deliberately excluded: history
 * inputs enter the key only as probed `git show/...` stdout hashes, so a
 * moving HEAD that no test reads cannot invalidate anything.
 */
export function computeGlobal(ctx) {
  const harnessFiles = ["lib.mjs", "tracer.mjs", "env-setup.mjs", "run.mjs", "vitest.is89.config.ts"];
  const harnessHash = sha256(
    harnessFiles.map((f) => `${f}=${fileStateOrAbsent(path.join(ctx.harnessDir, f))}`).join("\n"),
  );
  return {
    nodeVersion: ctx.nodeVersion,
    platform: ctx.platform,
    arch: ctx.arch,
    vitestVersion: readVitestVersion(ctx),
    rootConfigHash: fileStateOrAbsent(path.join(ctx.repoRoot, "vitest.config.ts")),
    cellixConfigVitestHash: hashTree(path.join(ctx.repoRoot, "packages", "cellix", "config-vitest", "src"), {
      excludeTestFiles: true,
    }),
    lockfileHash: fileStateOrAbsent(path.join(ctx.repoRoot, "pnpm-lock.yaml")),
    maxWorkers: String(ctx.maxWorkers),
    testTimeout: String(TEST_TIMEOUT_MS),
    hookTimeout: String(HOOK_TIMEOUT_MS),
    actorAudioDist: fileStateOrAbsent(
      path.join(ctx.repoRoot, "packages", "openclinxr", "xr-dialogue", "dist", "actor-audio-runtime.js"),
    ),
    harnessHash,
    gitHead: "excluded",
  };
}

// --- env ---------------------------------------------------------------

const IGNORED_ENV_EXACT = new Set([
  "NODE_ENV",
  "VITEST",
  "IS89_TRACE_DIR",
  "IS89_CACHE_DIR",
  "IS89_KEEP_TRACE",
  // Tooling-internal keys vitest/node read in every worker; recording them
  // would only add parent-vs-worker noise (the runner probes inherited env).
  "NODE_V8_COVERAGE",
  "WATCH_REPORT_DEPENDENCIES",
]);

export function isIgnoredEnvKey(key) {
  return IGNORED_ENV_EXACT.has(key) || key.startsWith("VITEST_") || key.startsWith("IS89_");
}

/** Hash of an env value; secrets are never stored in plain text. */
export function envValueHash(key, env) {
  const v = env[key];
  return v === undefined ? "<unset>" : sha256(String(v));
}

/**
 * Hash of the env key SET (names only, ignored keys excluded). Used when
 * repo code enumerates process.env wholesale: adding/removing any key
 * changes enumeration results, but changing an unread key's value does not.
 */
export function envKeySetHash(env) {
  return sha256(Object.keys(env).filter((k) => !isIgnoredEnvKey(k)).sort().join("\n"));
}

/**
 * Classify who touched process.env from a stack string (first frame outside
 * the proxy traps): Node internals ("node"), third-party library code in
 * node_modules ("library"), or repo code ("repo"). Used to keep incidental
 * env copying (child_process spawn env, the `debug` package's Object.keys
 * at import) from broadening a file's declared env inputs to every key in
 * the ambient environment — including volatile per-session ones.
 */
export function classifyStackOrigin(stack) {
  if (!stack) return "unknown";
  for (const line of String(stack).split("\n")) {
    if (line.includes("env-setup.mjs")) continue;
    // Node-internal frames carry no file extension: (node:child_process:701:43)
    if (/\(node:/.test(line) || /at\s+(?:async\s+)??node:/.test(line)) return "node";
    const m = line.match(/\(([^()]+\.(?:mjs|js|ts|cjs|mts|cts)(?::\d+:\d+)?)\)/) ||
      line.match(/at\s+(?:async\s+)??(\S+\.(?:mjs|js|ts|cjs|mts|cts):\d+:\d+)/);
    if (!m) continue;
    const loc = m[1];
    if (loc.includes("/node_modules/") || loc.includes("\\node_modules\\")) return "library";
    return "repo";
  }
  // frames like `at fn (node:internal/...)` without a file extension
  if (String(stack).includes("(node:")) return "node";
  return "unknown";
}

// --- path classification (noise filtering) ------------------------------

/**
 * Decide whether a traced fs access is a declared input, ignorable noise,
 * or proof the file is uncacheable.
 * - node_modules and vitest's .vite cache are covered by the lockfile hash.
 * - Paths under roots the test itself created (mkdtemp/write/mkdir tracked
 *   by the tracer) are test-local fixtures: reading them back says nothing
 *   about the outside world. A tmpdir path NOT created by the test is kept
 *   as an input (it existed before the run), hashed by absolute path.
 * - /proc reads are uncacheable (kernel state cannot be probed later);
 *   /dev noise (urandom, null, fd) is ignored.
 */
export function classifyFsPath(abs, ctx, { createdRoots = [], traceDir = null, cacheDir = null, testAbs = null } = {}) {
  const resolved = path.resolve(abs);
  if (traceDir && isUnder(resolved, traceDir)) return { keep: false, reason: "trace-output" };
  if (cacheDir && isUnder(resolved, cacheDir)) return { keep: false, reason: "result-cache" };
  if (testAbs && resolved === path.resolve(testAbs)) return { keep: false, reason: "test-file-itself" };
  if (createdRoots.some((root) => isUnder(resolved, path.resolve(root))))
    return { keep: false, reason: "test-created" };
  const segments = resolved.split(path.sep);
  if (segments.includes("node_modules")) return { keep: false, reason: "node_modules" };
  if (segments.includes(".vite")) return { keep: false, reason: "vitest-cache" };
  if (resolved.startsWith("/proc/") || resolved === "/proc")
    return { keep: true, uncacheable: `proc-read:${resolved}` };
  if (resolved.startsWith("/dev/")) return { keep: false, reason: "dev-noise" };
  return { keep: true };
}

// --- child processes ------------------------------------------------------

const GIT_READ_SUBCOMMANDS = new Set(["show", "cat-file", "rev-parse", "log", "ls-files", "blame", "diff"]);
const VERSION_FIRST_ARGS = new Set(["--version", "-version", "version", "-V", "--help", "-h"]);
const SHELL_META = /[|;&$`><\n]/;

function shellTokens(command) {
  // Deliberately naive: shell strings with metacharacters are uncacheable,
  // so only plain whitespace-separated forms reach tokenization.
  return command.trim().split(/\s+/).filter(Boolean);
}

/**
 * Classify one traced child invocation.
 * Probeable: `git` read commands in/against a repo (stdout hashed on probe)
 * and pure version probes (`mise --version` etc.: PATH resolution + stdout
 * hash). Test-local: commands whose cwd/cmd lives in test-created or tmpdir
 * space (temp-repo git, generated scripts). Everything else: uncacheable —
 * re-executing arbitrary commands at probe time could mutate the tree, and
 * their real inputs (child-side file reads) are invisible to the tracer.
 */
export function classifyChild(entry, ctx, { createdRoots = [] } = {}) {
  const cwdAbs = entry.cwdAbs ? path.resolve(entry.cwdAbs) : ctx.repoRoot;
  const underCreated = createdRoots.some((r) => isUnder(cwdAbs, path.resolve(r)));
  const underTmp = isUnder(cwdAbs, ctx.tmpDir) && !isUnder(cwdAbs, ctx.homeDir);
  const cmdAbs = entry.cmd && path.isAbsolute(entry.cmd) ? entry.cmd : null;
  if (underCreated || (cmdAbs && createdRoots.some((r) => isUnder(cmdAbs, path.resolve(r)))))
    return { kind: "test-local" };

  let cmd = entry.cmd ?? "";
  let args = (entry.args ?? []).map(String);
  if (entry.shell) {
    if (SHELL_META.test(cmd)) return { kind: "uncacheable", reason: `shell-child:${cmd.slice(0, 80)}` };
    const toks = shellTokens(cmd);
    cmd = toks[0] ?? "";
    args = toks.slice(1);
  }
  const base = path.basename(cmd);
  if (base === "git") {
    if (args.length >= 1 && VERSION_FIRST_ARGS.has(args[0])) return { kind: "version", cmd: "git", args: args.slice(0, 1) };
    if (GIT_READ_SUBCOMMANDS.has(args[0])) return { kind: "git-read", cmd: "git", args };
    if (underTmp) return { kind: "test-local" };
    return { kind: "uncacheable", reason: `git-write:${args[0] ?? "?"}` };
  }
  if (args.length >= 1 && VERSION_FIRST_ARGS.has(args[0]) && !args.some((a) => a.includes("/") && !VERSION_FIRST_ARGS.has(a)))
    return { kind: "version", cmd, args: args.slice(0, 2) };
  if (underTmp) return { kind: "test-local" };
  return { kind: "uncacheable", reason: `child-process:${cmd}` };
}

function resolveOnPath(cmd, env) {
  if (cmd.includes("/")) return existsSync(cmd) ? cmd : null;
  for (const dir of String(env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, cmd);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

/** Re-probe a classified child entry; returns a comparable state object. */
export function probeChild(entry, ctx) {
  const cwd = resolveNormalized(entry.cwd, ctx);
  if (entry.kind === "git-read") {
    try {
      const out = execFileSync("git", entry.args, { cwd, maxBuffer: 256 * 1024 * 1024, timeout: 60000 });
      return { status: 0, errorCode: null, stdoutHash: sha256(out) };
    } catch (e) {
      return {
        status: e?.status ?? null,
        errorCode: e?.code ?? null,
        stdoutHash: e?.stdout ? sha256(Buffer.isBuffer(e.stdout) ? e.stdout : Buffer.from(String(e.stdout))) : null,
      };
    }
  }
  if (entry.kind === "version") {
    const resolved = resolveOnPath(entry.cmd, ctx.env);
    if (!resolved) return { found: false, status: null, stdoutHash: null };
    try {
      const out = execFileSync(entry.cmd, entry.args, {
        cwd,
        env: ctx.env,
        timeout: 15000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return { found: true, status: 0, stdoutHash: sha256(Buffer.isBuffer(out) ? out : Buffer.from(String(out))) };
    } catch (e) {
      const stdout = e?.stdout ? Buffer.from(String(e.stdout)) : Buffer.alloc(0);
      return { found: true, status: e?.status ?? null, stdoutHash: sha256(stdout) };
    }
  }
  return { unprobeable: true };
}

export function childKey(entry) {
  return stableStringify([entry.kind, entry.cmd, entry.args, entry.cwd]);
}

// --- record key + probe ----------------------------------------------------

/** Canonical cache key over the probed state snapshot (order-independent). */
export function computeKey(parts) {
  return sha256(stableStringify(parts));
}

/**
 * Probe a stored PASS record against current inputs. Returns mismatches
 * (empty = HIT). Reasons name the changed input so the runner can print
 * per-miss causes.
 */
export function probeRecord(record, ctx) {
  const mismatches = [];
  if (record.uncacheable && record.uncacheable.length > 0) {
    return { mismatches: record.uncacheable.map((r) => `uncacheable:${r}`) };
  }
  const testAbs = path.join(ctx.repoRoot, record.file);
  const testState = fileStateOrAbsent(testAbs);
  const testHash = testState.startsWith("file:") ? testState.slice(5) : testState;
  if (testHash !== record.testHash) mismatches.push(`test-file-changed:${record.file}`);

  for (const [mod, stored] of Object.entries(record.modules ?? {})) {
    const cur = stateOfPath(resolveNormalized(mod, ctx));
    if (cur !== stored) mismatches.push(`module-changed:${mod}`);
  }
  for (const input of record.fsInputs ?? []) {
    const cur = stateOfPath(resolveNormalized(input.path, ctx));
    if (cur !== input.state) mismatches.push(`fs-input-changed:${input.path}`);
  }
  for (const [key, stored] of Object.entries(record.env ?? {})) {
    if (envValueHash(key, ctx.env) !== stored) mismatches.push(`env-changed:${key}`);
  }
  if (record.envKeySet) {
    if (envKeySetHash(ctx.env) !== record.envKeySet) mismatches.push("env-keyset-changed");
  }
  if (record.envDynamic && dynamicEnvHash(ctx.env) !== record.envDynamic) mismatches.push("env-changed:<dynamic process.env access>");
  for (const entry of record.child ?? []) {
    const cur = probeChild(entry, ctx);
    if (stableStringify(cur) !== stableStringify(entry.state)) {
      mismatches.push(`child-changed:${entry.cmd} ${(entry.args ?? []).join(" ")}`.trim());
    }
  }
  const global = computeGlobal(ctx);
  for (const [name, stored] of Object.entries(record.global ?? {})) {
    if (stableStringify(global[name]) !== stableStringify(stored)) mismatches.push(`global-changed:${name}`);
  }
  return { mismatches };
}

// --- spine file list (exact reproduction of tools/spine/checks/unit.ts) ---

/** Self-contained tools tests admitted to unit (see unit.ts). */
const TOOLS_TESTS_IN_UNIT = new Set([
  "tools/openclinxr/asset-store/runtime-assets.test.ts",
  "tools/spine/lib.test.ts",
]);

export function includedTestFiles(repoRoot) {
  const out = execFileSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" });
  const excluded = new Map();
  const excludesPath = path.join(repoRoot, "tools", "spine", "unit-excludes.txt");
  for (const line of readFileSync(excludesPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [p, reason] = trimmed.split(/\s+/);
    if (p && reason) excluded.set(p, reason);
  }
  return out
    .split("\n")
    .filter((file) => file.endsWith(".test.ts"))
    .filter((file) => file.startsWith("packages/") || file.startsWith("apps/") || TOOLS_TESTS_IN_UNIT.has(file))
    .filter((file) => !file.includes("tools/openclinxr/evidence/"))
    .filter((file) => !/stations\/[^/]*-evidence\//.test(file))
    .filter((file) => !excluded.has(file));
}

export function isLoopbackHost(host) {
  const h = String(host ?? "").toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || h === "127.0.0.1" || h === "0.0.0.0" || h.endsWith(".localhost");
}

// --- static environment declarations -------------------------------------
//
// Runtime env read tracing needed a process.env Proxy, which breaks
// vi.stubEnv. Instead every environment variable NAMED in the test file's
// loaded modules is a declared input (conservative: includes names on code
// paths the test never executes). Dynamic access (process.env[expr],
// enumeration, spread) declares the filtered key set plus every value except
// known per-run volatile CI variables.
const ENV_NAME_PATTERNS = [
  /process\.env\.([A-Za-z_$][\w$]*)/g,
  /process\.env\[\s*["'`]([A-Za-z_$][\w$]*)["'`]\s*\]/g,
  /import\.meta\.env\.([A-Za-z_$][\w$]*)/g,
  /(?:stubEnv|unstubAllEnvs)\(\s*["'`]([A-Za-z_$][\w$]*)["'`]/g,
];
const ENV_DYNAMIC_PATTERNS = [
  /process\.env\[\s*(?!["'`])/,
  /\.\.\.\s*process\.env\b/,
  /Object\.(?:keys|entries|values|assign|getOwnPropertyNames)\(\s*process\.env\b/,
  /\{[^}]*\}\s*=\s*process\.env\b/,
];
const VOLATILE_ENV = /^(?:GITHUB_|RUNNER_|ACTIONS_|CI_JOB|JOURNAL_|INVOCATION_ID$|SHLVL$|_|OLDPWD$|PWD$|TERM_SESSION_ID$|SSH_AUTH_SOCK$)/;

export function scanEnvNames(source) {
  const names = new Set();
  for (const re of ENV_NAME_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(source))) names.add(m[1]);
  }
  const dynamic = ENV_DYNAMIC_PATTERNS.some((re) => re.test(source));
  return { names, dynamic };
}

export function isVolatileEnvKey(key) {
  return VOLATILE_ENV.test(key);
}

/** Declared env inputs for a set of module paths (repo-relative or normalized). */
export function declaredEnvForModules(mods, ctx) {
  const names = new Set();
  let dynamic = false;
  for (const mod of mods) {
    if (!/\.(?:[cm]?[jt]s|tsx|jsx)$/.test(mod)) continue;
    let src;
    try {
      src = readFileSync(resolveNormalized(mod, ctx), "utf8");
    } catch {
      continue;
    }
    if (!src.includes("env")) continue;
    const r = scanEnvNames(src);
    for (const n of r.names) names.add(n);
    dynamic = dynamic || r.dynamic;
  }
  for (const n of [...names]) if (isIgnoredEnvKey(n)) names.delete(n);
  return { names: [...names].sort(), dynamic };
}

export function dynamicEnvHash(env) {
  const keys = Object.keys(env).filter((k) => !isIgnoredEnvKey(k) && !isVolatileEnvKey(k)).sort();
  return sha256(keys.map((k) => `${k}=${env[k]}`).join("\n"));
}
