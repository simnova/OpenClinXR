// IS-89 test-result-cache: pure key/probe logic shared by run.mjs and units.
// No side effects on import. All probes are parameterized by a ctx so unit
// tests can use temp repo/home/env fixtures:
//   ctx = { repoRoot, homeDir, tmpDir, env, nodeVersion, platform, arch,
//           vitestVersion, maxWorkers, harnessDir }
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { availableParallelism, homedir, tmpdir } from "node:os";
import path from "node:path";

export const TEST_TIMEOUT_MS = 30000;
export const HOOK_TIMEOUT_MS = 60000;
export const RECORD_VERSION = 4;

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

function canonPrefix(p) {
  // macOS: /var and /tmp are symlinks into /private/var and /private/tmp, and
  // code that realpaths a tmp path produces the /private form while
  // mkdtemp returns the /var form. Compare canonical forms.
  return p.startsWith("/private/") ? p.slice("/private".length) : p;
}

export function isUnder(abs, root) {
  if (!abs || !root) return false;
  const rel = path.relative(canonPrefix(path.resolve(root)), canonPrefix(path.resolve(abs)));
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
const TMP_LISTING_OPS = new Set(["readdir", "readdirSync", "opendir", "opendirSync", "stat", "statSync", "lstat", "lstatSync", "existsSync", "access", "accessSync", "realpath", "realpathSync"]);

export function classifyFsPath(abs, ctx, { createdRoots = [], traceDir = null, cacheDir = null, testAbs = null, ops = null } = {}) {
  const resolved = path.resolve(abs);
  // Listing a shared tmp root itself is not a trackable input: every
  // process on the machine mutates it. Tests that list it do so to clean up
  // (or find) their OWN prefixed entries, whose creation/deletion is already
  // covered by test-created roots. Only read-only listing ops qualify. The
  // system tmp roots (/tmp, /private/tmp, /var/tmp) count alongside the
  // per-user tmpdir: repo code realpaths both spellings.
  if (ops && ops.every((op) => TMP_LISTING_OPS.has(op))) {
    const canon = canonPrefix(resolved);
    if (canonPrefix(path.resolve(ctx.tmpDir)) === canon || canon === "/tmp" || canon === "/var/tmp")
      return { keep: false, reason: "shared-tmpdir-listing" };
  }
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

const GIT_READ_SUBCOMMANDS = new Set(["show", "cat-file", "rev-parse", "log", "ls-files", "blame", "diff", "check-ignore"]);
const GIT_CONFIG_READ_FLAGS = new Set(["--get", "--get-all", "--get-regexp", "--list", "-l", "--get-color", "--get-colorbool"]);
const VERSION_FIRST_ARGS = new Set(["--version", "-version", "version", "-V", "--help", "-h"]);
const SHELL_META = /[|;&$`><\n]/;
const ASYNC_APIS = new Set(["spawn", "execFile", "exec", "fork"]);
// Pure `node -e` scripts: a literal exit code or a literal console print and
// nothing else. No fs/env/network/require surface exists to declare.
const PURE_EVAL_SCRIPT = /^\s*(?:process\.exit\(\s*\d+\s*\)|console\.(?:log|error)\(\s*(?:"[^"\n]*"|'[^'\n]*'|\d+)\s*\))\s*;?\s*$/;
// File-manipulation commands whose every path argument sits under a
// test-created root operate only on the test's own fixtures.
const FILE_OP_FLAGS = {
  cp: new Set(["-c", "-f", "-i", "-n", "-p", "-R", "-r", "-v", "-a", "-h", "-l", "-H", "-L", "-P", "--force", "--recursive", "--verbose"]),
  rm: new Set(["-f", "-r", "-R", "-v", "-i", "-d", "--force", "--recursive", "--verbose", "--dir"]),
  chmod: new Set(["-R", "-v", "-f", "--recursive", "--verbose", "--changes"]),
  mv: new Set(["-f", "-i", "-n", "-v", "--force", "--interactive", "--no-clobber", "--verbose"]),
  mkdir: new Set(["-p", "-v", "--parents", "--verbose"]),
  touch: new Set(["-a", "-m", "-c", "-h", "--no-create"]),
};
const CHMOD_MODE = /^(?:[ugoa]*[+-][rwxXstugo]*|[ugoa]*=[rwxXstugo]*|\d{3,4})$/;

function cmdBasename(cmd) {
  return path.basename(String(cmd ?? "")).replace(/\.exe$/i, "");
}

/** Commands that are Node programs (or launchers the tracer propagates
 * into): `node` itself, the tsx bin shim, and pnpm when it execs
 * one of those. Native binaries (pnpm itself, tsc, mongod) are not. */
export function isNodeishCommand(cmd, args = []) {
  const base = cmdBasename(cmd).toLowerCase();
  // Not "vitest": the tracer does not inject into nested vitest runs (their
  // pool forks need pool-worker signal handling), so they stay untraced.
  if (["node", "nodejs", "tsx"].includes(base)) return true;
  if (String(cmd ?? "").includes(`${path.sep}.bin${path.sep}tsx`)) return true;
  if (base === "pnpm" || base === "pnpx") {
    const target = (a) => ["tsx", "node"].includes(cmdBasename(a).toLowerCase());
    if (args[0] === "exec" && target(args[1] ?? "")) return true;
    if (target(args[0] ?? "")) return true;
  }
  return false;
}

function fileOpIsTestLocal(base, args, cwdAbs, createdRoots) {
  const allowedFlags = FILE_OP_FLAGS[base];
  if (!allowedFlags) return false;
  const shortLetters = new Set([...allowedFlags].filter((f) => f.startsWith("-") && !f.startsWith("--")).map((f) => f[1]));
  let sawPath = false;
  let firstPositional = true;
  for (const arg of args) {
    if (arg.startsWith("-")) {
      if (allowedFlags.has(arg)) continue;
      if (/^-[a-zA-Z]+$/.test(arg) && [...arg.slice(1)].every((ch) => shortLetters.has(ch))) continue;
      return false;
    }
    if (base === "chmod" && firstPositional) {
      firstPositional = false;
      if (CHMOD_MODE.test(arg)) continue;
      return false;
    }
    firstPositional = false;
    sawPath = true;
    const resolved = path.resolve(cwdAbs, arg);
    if (!createdRoots.some((r) => isUnder(resolved, path.resolve(r)))) return false;
  }
  return sawPath;
}

function shellTokens(command) {
  // Deliberately naive: shell strings with metacharacters are uncacheable,
  // so only plain whitespace-separated forms reach tokenization.
  return command.trim().split(/\s+/).filter(Boolean);
}

/**
 * Classify one traced child invocation.
 * Probeable: `git` read commands in/against a repo (stdout hashed on probe,
 * stdin replayed when the tracer captured it), pure version probes,
 * batch `tsc -p` runs (compiler version probed; the files tsc reads are
 * declared as tree inputs by the runner), pure `node -e` literals, and
 * node-based children the tracer propagated into (`tracedChild`, computed
 * by the runner from attributed child traces). Test-local: commands whose
 * cwd/cmd lives in test-created or tmpdir space (temp-repo git, generated
 * scripts), and file ops (cp/rm/chmod/...) whose every path argument is
 * under a test-created root. Everything else: uncacheable — re-executing
 * arbitrary commands at probe time could mutate the tree, and their real
 * inputs (child-side file reads) are invisible to the tracer.
 */
export function classifyChild(entry, ctx, { createdRoots = [], tracedChild = false } = {}) {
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
  const base = cmdBasename(cmd);
  const stdinFields = {};
  if (entry.stdin !== undefined) stdinFields.stdin = entry.stdin;
  if (entry.stdinB64 !== undefined) stdinFields.stdinB64 = entry.stdinB64;
  if (entry.stdinOverflow) stdinFields.stdinOverflow = true;
  if (tracedChild && !entry.shell) return { kind: "traced-child", cmd, args };
  if (base === "git") {
    if (args.length >= 1 && VERSION_FIRST_ARGS.has(args[0])) return { kind: "version", cmd: "git", args: args.slice(0, 1) };
    const isConfigRead = args[0] === "config" && args.some((a) => GIT_CONFIG_READ_FLAGS.has(a) || a.startsWith("--get-"));
    if (GIT_READ_SUBCOMMANDS.has(args[0]) || isConfigRead) {
      if (entry.stdinOverflow) return { kind: "uncacheable", reason: `git-read-stdin-overflow:${args[0]}` };
      // Async spawns write stdin after spawn; the tracer does not capture it,
      // so a stdin-driven read (check-ignore --stdin) cannot be replayed.
      if (args[0] === "check-ignore" && ASYNC_APIS.has(entry.api) && entry.stdin === undefined && entry.stdinB64 === undefined)
        return { kind: "uncacheable", reason: "git-check-ignore-async-stdin" };
      return { kind: "git-read", cmd: "git", args, ...stdinFields };
    }
    if (underTmp) return { kind: "test-local" };
    return { kind: "uncacheable", reason: `git-write:${args[0] ?? "?"}` };
  }
  if (args.length >= 1 && VERSION_FIRST_ARGS.has(args[0]) && !args.some((a) => a.includes("/") && !VERSION_FIRST_ARGS.has(a)))
    return { kind: "version", cmd, args: args.slice(0, 2) };
  const baseLower = base.toLowerCase();
  if ((baseLower === "node" || baseLower === "nodejs") && (args[0] === "-e" || args[0] === "--eval") && PURE_EVAL_SCRIPT.test(args[1] ?? ""))
    return { kind: "node-eval", cmd, args: args.slice(0, 2) };
  // Batch tsc (`-p <config>` / explicit files / --listFiles). The long-lived
  // `tsc --api` server protocol (typescript-api) is NOT batch: its stdin
  // program is not captured and it stays uncacheable.
  const isTsc = baseLower === "tsc" || baseLower === "cellix-tsc" || String(cmd).endsWith(`${path.sep}lib${path.sep}tsc`);
  if (isTsc && !args.includes("--api") && (args.includes("-p") || args.includes("--project") || args.includes("--listFiles") || args.some((a) => /\.(?:[cm]?tsx?|jsx?)$/.test(a))))
    return { kind: "tsc-project", cmd, args };
  if (fileOpIsTestLocal(baseLower, args, cwdAbs, createdRoots)) return { kind: "test-local" };
  if (underTmp) return { kind: "test-local" };
  return { kind: "uncacheable", reason: `child-process:${cmd}` };
}

/**
 * Is a traced child's own trace clean enough for the parent to rely on the
 * child's traced reads? Every grandchild must itself be traced (and clean)
 * or classify as a benign kind (test-local / git-read / version). A cycle or
 * an untraced grandchild (native server, python, mongod) fails clean.
 */
export function isChildTraceClean(pid, tracesByPid, ctx, { createdRoots = [], memo = new Map(), stack = new Set() } = {}) {
  if (memo.has(pid)) return memo.get(pid);
  if (stack.has(pid)) return false;
  stack.add(pid);
  let clean = true;
  for (const entry of tracesByPid.get(pid) ?? []) {
    const childPid = entry.childPid ?? null;
    if (childPid && tracesByPid.has(childPid)) {
      if (!isChildTraceClean(childPid, tracesByPid, ctx, { createdRoots, memo, stack })) { clean = false; break; }
      continue;
    }
    const cls = classifyChild(entry, ctx, { createdRoots });
    if (cls.kind === "uncacheable" || cls.kind === "tsc-project" || cls.kind === "traced-child" || cls.kind === "node-eval") { clean = false; break; }
  }
  stack.delete(pid);
  memo.set(pid, clean);
  return clean;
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

function versionProbe(cmd, args, cwd, ctx) {
  const resolved = resolveOnPath(cmd, ctx.env);
  if (!resolved) return { found: false, status: null, stdoutHash: null };
  try {
    const out = execFileSync(cmd, args, { cwd, env: ctx.env, timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
    return { found: true, status: 0, stdoutHash: sha256(Buffer.isBuffer(out) ? out : Buffer.from(String(out))) };
  } catch (e) {
    const stdout = e?.stdout ? Buffer.from(String(e.stdout)) : Buffer.alloc(0);
    return { found: true, status: e?.status ?? null, stdoutHash: sha256(stdout) };
  }
}

/** Re-probe a classified child entry; returns a comparable state object. */
export function probeChild(entry, ctx) {
  const cwd = resolveNormalized(entry.cwd, ctx);
  if (entry.kind === "traced-child") {
    // The child's own file/env reads are declared inputs (merged child
    // traces); there is nothing sound to re-execute here.
    return { traced: true };
  }
  if (entry.kind === "git-read") {
    // Mirror the hook-env stripping repo git helpers perform: a hook's
    // GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE/GIT_PREFIX must not redirect the
    // probe to another repository.
    const env = { ...ctx.env };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[k];
    const input =
      entry.stdinB64 !== undefined ? Buffer.from(entry.stdinB64, "base64") : entry.stdin !== undefined ? entry.stdin : undefined;
    try {
      const out = execFileSync("git", entry.args, {
        cwd,
        env,
        ...(input === undefined ? {} : { input }),
        maxBuffer: 256 * 1024 * 1024,
        timeout: 60000,
      });
      return { status: 0, errorCode: null, stdoutHash: sha256(out) };
    } catch (e) {
      return {
        status: e?.status ?? null,
        errorCode: e?.code ?? null,
        stdoutHash: e?.stdout ? sha256(Buffer.isBuffer(e.stdout) ? e.stdout : Buffer.from(String(e.stdout))) : null,
      };
    }
  }
  if (entry.kind === "version") return versionProbe(entry.cmd, entry.args, cwd, ctx);
  if (entry.kind === "tsc-project") {
    // Compiler identity only; the program files are declared tree inputs.
    const v = versionProbe(entry.cmd, ["--version"], cwd, ctx);
    return { compiler: v };
  }
  if (entry.kind === "node-eval") {
    const version = versionProbe(entry.cmd, ["--version"], cwd, ctx);
    let status = null;
    let stdoutHash = null;
    let errorCode = null;
    try {
      const out = execFileSync(entry.cmd, entry.args, { cwd, env: ctx.env, timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
      status = 0;
      stdoutHash = sha256(Buffer.isBuffer(out) ? out : Buffer.from(String(out)));
    } catch (e) {
      status = e?.status ?? null;
      errorCode = e?.code ?? null;
      stdoutHash = e?.stdout ? sha256(Buffer.isBuffer(e.stdout) ? e.stdout : Buffer.from(String(e.stdout))) : null;
    }
    return { version, status, errorCode, stdoutHash };
  }
  return { unprobeable: true };
}

// --- tsc tree inputs ---------------------------------------------------------

const TREE_SKIP_DIRS = new Set(["node_modules", "dist", ".turbo", ".git", "coverage", ".vite"]);
const TREE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"]);
const TREE_FILE_CAP = 20_000;

/**
 * Every source/config file under the given roots (normalized paths, sorted),
 * or null when the tree exceeds the cap. Used to declare the files a batch
 * `tsc -p` reads: the program can import any workspace source file, so the
 * declared set is the workspace source trees, not just the tsconfig's own
 * directory. node_modules (lib/@types) stays covered by the lockfile hash.
 */
export function treeInputFiles(rootsAbs, ctx) {
  const roots = [...new Set(rootsAbs.map((r) => path.resolve(r)))].sort();
  const effective = roots.filter((r, i) => !roots.some((other, j) => j !== i && isUnder(r, other) && r !== other));
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const entry of entries) {
      if (out.length > TREE_FILE_CAP) return false;
      if (entry.isDirectory()) {
        if (TREE_SKIP_DIRS.has(entry.name)) continue;
        if (!walk(path.join(dir, entry.name))) return false;
      } else if (entry.isFile() && TREE_EXTS.has(path.extname(entry.name))) {
        out.push(normalizePath(path.join(dir, entry.name), ctx));
      }
    }
    return true;
  };
  for (const root of effective) {
    if (!existsSync(root)) continue;
    if (statSync(root).isFile()) {
      out.push(normalizePath(root, ctx));
      continue;
    }
    if (!walk(root)) return null;
  }
  return [...new Set(out)].sort();
}

export function childKey(entry) {
  return stableStringify([entry.kind, entry.cmd, entry.args, entry.cwd]);
}

// --- script import graph (traced-child module declaration) ------------------
// Node/tsx module loading bypasses the public fs patches the tracer makes,
// so a traced child's trace does NOT contain the script files it loaded.
// For a traced script child the runner declares the script's static import
// graph instead: relative imports only, resolved to files. Any bare
// specifier (other than a node builtin), unresolved import, or dynamic
// import bails to null and the child stays uncacheable.

const SCRIPT_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

function resolveScriptImport(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const cands = [base];
  if (base.endsWith(".js")) cands.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`, `${base.slice(0, -3)}.d.ts`);
  if (base.endsWith(".mjs")) cands.push(`${base.slice(0, -4)}.mts`);
  if (base.endsWith(".cjs")) cands.push(`${base.slice(0, -4)}.cts`);
  for (const e of SCRIPT_EXTS) cands.push(base + e);
  for (const e of SCRIPT_EXTS) cands.push(path.join(base, `index${e}`));
  for (const c of cands) {
    try {
      if (statSync(c).isFile()) return c;
    } catch {}
  }
  return null;
}

/** Normalized files in the script's static relative-import graph, or null. */
export function scriptImportGraph(scriptAbs, ctx) {
  const root = path.resolve(scriptAbs);
  try {
    if (!statSync(root).isFile()) return null;
  } catch {
    return null;
  }
  const files = new Set();
  const stack = [root];
  while (stack.length > 0) {
    const file = stack.pop();
    if (files.has(file)) continue;
    files.add(file);
    if (files.size > 5000) return null;
    if (file.endsWith(".json")) continue;
    let src;
    try {
      src = readFileSync(file, "utf8");
    } catch {
      return null;
    }
    if (/import\(\s*[^"'\s`]/.test(src) || /import\(\s*`[^`]*\$\{/.test(src) || /require\(\s*[^"'\s`]/.test(src)) return null;
    const specs = new Set();
    for (const m of src.matchAll(/(?:\bfrom\s+|\bimport\s+|\brequire\(\s*|\bimport\(\s*)["'`]([^"'`]+)["'`]/g)) specs.add(m[1]);
    for (const spec of specs) {
      if (spec.startsWith("node:") || builtinModules.includes(spec)) continue;
      if (spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/")) {
        const resolved = resolveScriptImport(file, spec);
        if (!resolved) return null;
        stack.push(resolved);
        continue;
      }
      return null;
    }
  }
  return [...files].map((f) => normalizePath(f, ctx)).sort();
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
  for (const [prefix, stored] of Object.entries(record.envPrefixes ?? {})) {
    if (envPrefixHash(ctx.env, prefix) !== stored) mismatches.push(`env-changed:${prefix}*`);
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
  let h = String(host ?? "").toLowerCase().trim();
  // Bracketed IPv6 with optional port: "[::1]:9" -> "::1".
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    h = end >= 0 ? h.slice(1, end) : h.slice(1);
  } else if ((h.match(/:/g) ?? []).length === 1) {
    // "localhost:3000" / "127.0.0.1:9": strip the single port suffix. A bare
    // IPv6 literal has several colons and is left alone.
    h = h.split(":")[0];
  }
  return h === "localhost" || h === "::1" || h === "127.0.0.1" || h === "0.0.0.0" || h.endsWith(".localhost");
}

// --- static environment declarations -------------------------------------
//
// Runtime env read tracing needed a process.env Proxy, which breaks
// vi.stubEnv. Instead every environment variable NAMED in the test file's
// loaded modules is a declared input (conservative: includes names on code
// paths the test never executes).
//
// Explicit inputs, resolved statically:
// - `process.env.NAME`, `process.env["NAME"]`, `import.meta.env.NAME`,
//   `vi.stubEnv("NAME", ...)`, and destructured `const { NAME } = process.env`.
// - Const-string keys: `const STORE_ENV_VAR = "OPENCLINXR_ASSET_STORE"` then
//   `process.env[STORE_ENV_VAR]` declares OPENCLINXR_ASSET_STORE.
// - Const-array loop keys: `const KEYS = ["A", "B"]` with
//   `for (const key of KEYS) process.env[key]` declares A and B (the usual
//   save/restore-a-fixed-key-set pattern in tests).
//
// Child-env spreads/enumerations: `{ ...process.env, ... }` as a spawn
// `env:` value, a spread assigned to an env-named variable that is passed
// on as a spawn env, `Object.entries(process.env)` inside an *Env* helper
// whose result is used as a spawn env, and the `...rest` of an env-stripping
// helper (`envOutsideHook`) are reported as `childEnv`, NOT `dynamic`. The
// test process itself does not read those values; the child does, and the
// runner accounts for the child separately (uncacheable children rerun
// anyway, traced children declare their own env reads, and probed git reads
// additionally declare GIT_* names). Anything the scanner cannot resolve
// to one of those shapes stays `dynamic`: whole-environment hash.
//
// GIT_* names the runner declares when a file with a child-env spread also
// spawns a probed git read:
export const GIT_ENV_NAMES = [
  "PATH", "HOME",
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX", "GIT_NAMESPACE", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_CONFIG", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS",
];

const ENV_NAME_PATTERNS = [
  /process\.env\.([A-Za-z_$][\w$]*)/g,
  /import\.meta\.env\.([A-Za-z_$][\w$]*)/g,
  /(?:stubEnv|unstubAllEnvs)\(\s*["'`]([A-Za-z_$][\w$]*)["'`]/g,
];
const ENV_NAME_RE = /^[A-Za-z_$][\w$]*$/;
const VOLATILE_ENV = /^(?:GITHUB_|RUNNER_|ACTIONS_|CI_JOB|JOURNAL_|INVOCATION_ID$|SHLVL$|_|OLDPWD$|PWD$|TERM_SESSION_ID$|SSH_AUTH_SOCK$)/;

function lastMatch(re, text) {
  let last = null;
  for (const m of text.matchAll(re)) last = m;
  return last;
}

/** Is the occurrence at `idx` building a child-process env (see header)? */
function isChildEnvContext(source, idx) {
  const before = source.slice(Math.max(0, idx - 600), idx);
  const tail = before.slice(-160);
  // Direct spawn-options shape: `env: { ...process.env, ... }`.
  if (/env\s*:\s*(?:\{[^}]*|Object\.[A-Za-z]+\([^)]*)$/.test(tail)) return true;
  // Assigned to an env-named variable that is passed on as a spawn env
  // (`env: VAR`, `{ ..., VAR, ... }` shorthand, or `env: VAR` via options).
  const assign = lastMatch(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=/g, before);
  if (assign && /env/i.test(assign[1])) {
    const v = assign[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const after = source.slice(idx);
    if (new RegExp(`env\\s*:\\s*${v}\\b`).test(after)) return true;
    if (new RegExp(`[,{]\\s*${v}\\s*[,}]`).test(after)) return true;
  }
  // Inside an *Env* helper/function whose result is used as a spawn env in
  // this file (`env: { ...sanitizedEnv(), ... }` / `env: sanitizedEnv()`).
  const fn = lastMatch(/function\s+([A-Za-z_$][\w$]*)\s*\(/g, before) ?? lastMatch(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g, before);
  if (fn && /env/i.test(fn[1])) {
    const f = fn[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`env\\s*:\\s*(?:\\{[^}]*${f}\\s*\\(|${f}\\s*\\()`).test(source)) return true;
    if (new RegExp(`\\.\\.\\.${f}\\s*\\(`).test(source)) return true;
  }
  return false;
}

export function scanEnvNames(source, externalConstStrings = null) {
  const names = new Set();
  let dynamic = false;
  let childEnv = false;
  for (const re of ENV_NAME_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(source))) names.add(m[1]);
  }
  // Const-string bindings: NAME = "ENV_NAME" (also `as const`, backticks
  // without interpolation). Cross-module constants (tests importing an
  // `*_ENV_VAR` const from the module under test) arrive via
  // externalConstStrings; same-file declarations override them.
  const constStrings = new Map(externalConstStrings ?? []);
  for (const m of source.matchAll(/(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*(["'])([A-Za-z_$][\w$]*)\2(?:\s+as\s+const)?/g))
    constStrings.set(m[1], m[3]);
  for (const m of source.matchAll(/(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*`([A-Za-z_$][\w$]*)`(?:\s+as\s+const)?/g))
    constStrings.set(m[1], m[2]);
  // Const arrays of env-name literals + loop variables over them.
  const constArrays = new Map();
  for (const m of source.matchAll(/(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*\[([^\]\n]*)\]/g)) {
    const elems = [...m[2].matchAll(/["'`]([A-Za-z_$][\w$]*)["'`]/g)].map((x) => x[1]);
    const rest = m[2].replace(/["'`][A-Za-z_$][\w$]*["'`]/g, "").replace(/[\s,]/g, "");
    if (elems.length > 0 && rest === "") constArrays.set(m[1], elems);
  }
  const loopArrays = new Map();
  for (const m of source.matchAll(/for\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+of\s+([A-Za-z_$][\w$]*)\s*\)/g))
    if (constArrays.has(m[2])) loopArrays.set(m[1], constArrays.get(m[2]));
  // Computed reads `process.env[expr]`.
  for (const m of source.matchAll(/process\.env\[\s*([^\]]+)\]/g)) {
    const expr = m[1].trim();
    const lit = expr.match(/^["'`]([A-Za-z_$][\w$]*)["'`]$/);
    if (lit) { names.add(lit[1]); continue; }
    if (ENV_NAME_RE.test(expr) && constStrings.has(expr)) { names.add(constStrings.get(expr)); continue; }
    if (ENV_NAME_RE.test(expr) && loopArrays.has(expr)) { for (const n of loopArrays.get(expr)) names.add(n); continue; }
    dynamic = true;
  }
  // Destructuring `const { A, B: alias, ...rest } = process.env`.
  for (const m of source.matchAll(/\{([^{}]*)\}\s*=\s*process\.env\b/g)) {
    for (const rawPart of m[1].split(",")) {
      const part = rawPart.trim();
      if (!part) continue;
      if (part.startsWith("...")) {
        if (isChildEnvContext(source, m.index)) childEnv = true;
        else dynamic = true;
        continue;
      }
      const key = part.split(/[:=]/)[0].trim();
      if (ENV_NAME_RE.test(key)) names.add(key);
      else dynamic = true;
    }
  }
  // Spreads `...process.env`.
  for (const m of source.matchAll(/\.\.\.\s*process\.env\b/g)) {
    if (isChildEnvContext(source, m.index)) childEnv = true;
    else dynamic = true;
  }
  // Enumerations `Object.keys|entries|values|assign|getOwnPropertyNames(process.env)`.
  for (const m of source.matchAll(/Object\.(?:keys|entries|values|assign|getOwnPropertyNames)\(\s*process\.env\b/g)) {
    if (isChildEnvContext(source, m.index)) childEnv = true;
    else dynamic = true;
  }
  // A computed read of a name built as `PREFIX_${...}` (compute-slots builds
  // OPENCLINXR_SLOTS_<POOL> for pools outside its fixed set) depends only on
  // variables with that prefix. Declare the prefix instead of the whole env.
  const prefixes = new Set();
  if (dynamic) {
    const built = [...source.matchAll(/(?:^|[;{}\s])([A-Za-z_$][\w$]*)\s*=\s*`([A-Z][A-Z0-9_]*_)\$\{/gm)];
    const computed = [...source.matchAll(/process\.env\[\s*([^\]]+)\]/g)].map((m) => m[1].trim()).filter((e) => !/^["'`]/.test(e));
    const prefixOf = new Map(built.map((m) => [m[1], m[2]]));
    if (computed.length > 0 && computed.every((e) => prefixOf.has(e) || constStrings.has(e) || loopArrays.has(e))) {
      for (const e of computed) if (prefixOf.has(e)) prefixes.add(prefixOf.get(e));
      dynamic = false;
    }
  }
  return { names, dynamic, childEnv, prefixes: [...prefixes].sort() };
}

export function envPrefixHash(env, prefix) {
  const keys = Object.keys(env).filter((k) => k.startsWith(prefix) && !isIgnoredEnvKey(k)).sort();
  return sha256(keys.map((k) => `${k}=${env[k]}`).join("\n"));
}

export function isVolatileEnvKey(key) {
  return VOLATILE_ENV.test(key);
}

/** Declared env inputs for a set of module paths (repo-relative or normalized). */
export function declaredEnvForModules(mods, ctx) {
  const names = new Set();
  let dynamic = false;
  let childEnv = false;
  const prefixes = new Set();
  const sources = [];
  for (const mod of mods) {
    if (!/\.(?:[cm]?[jt]s|tsx|jsx)$/.test(mod)) continue;
    let src;
    try {
      src = readFileSync(resolveNormalized(mod, ctx), "utf8");
    } catch {
      continue;
    }
    if (!/env/i.test(src)) continue;
    sources.push(src);
  }
  // First pass: exported const-string env names across the whole module
  // set, so a test using an imported `*_ENV_VAR` const resolves too.
  const globalConsts = new Map();
  for (const src of sources) {
    for (const m of src.matchAll(/(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*(["'])([A-Za-z_$][\w$]*)\2(?:\s+as\s+const)?/g))
      globalConsts.set(m[1], m[3]);
    for (const m of src.matchAll(/(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*`([A-Za-z_$][\w$]*)`(?:\s+as\s+const)?/g))
      globalConsts.set(m[1], m[2]);
  }
  for (const src of sources) {
    const r = scanEnvNames(src, globalConsts);
    for (const n of r.names) names.add(n);
    dynamic = dynamic || r.dynamic;
    childEnv = childEnv || r.childEnv;
    for (const p of r.prefixes ?? []) prefixes.add(p);
  }
  for (const n of [...names]) if (isIgnoredEnvKey(n)) names.delete(n);
  return { names: [...names].sort(), dynamic, childEnv, prefixes: [...prefixes].sort() };
}

export function dynamicEnvHash(env) {
  const keys = Object.keys(env).filter((k) => !isIgnoredEnvKey(k) && !isVolatileEnvKey(k)).sort();
  return sha256(keys.map((k) => `${k}=${env[k]}`).join("\n"));
}

/**
 * Shadow-mode soundness comparison (pure). `predictedHits` are the files the
 * probe phase classified as cache hits; `statusByFile` maps a file to its
 * actual vitest status ("passed", "failed", ...) as a Map or plain object.
 * A predicted hit whose actual status is not "passed" (failed, errored, or
 * missing from the report) is a soundness violation: reusing the stored
 * pass for it would have been unsound. Predicted misses are never
 * violations, whatever their actual status.
 */
export function compareShadow(predictedHits, statusByFile) {
  const hits = predictedHits ?? [];
  const statusOf = (file) => {
    if (!statusByFile) return undefined;
    if (typeof statusByFile.get === "function") return statusByFile.get(file);
    return statusByFile[file];
  };
  const violations = [];
  for (const file of hits) {
    const status = statusOf(file);
    if (status !== "passed") violations.push({ file, status: status ?? "missing" });
  }
  return {
    violations,
    soundnessViolations: violations,
    violationFiles: violations.map((v) => v.file),
    checked: hits.length,
    passed: hits.length - violations.length,
    soundnessViolationCount: violations.length,
  };
}
