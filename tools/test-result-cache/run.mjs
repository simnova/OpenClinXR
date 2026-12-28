#!/usr/bin/env node
// IS-89 per-test-file result-cache runner for the spine unit check.
//
//   node tools/test-result-cache/run.mjs [--cache-dir DIR]
//       [--files-from LIST | <explicit test files...>] [--json OUT]
//       [--shadow] [--no-store]
//
// Candidate files default to the exact spine unit list (lib.includedTestFiles
// reproduces tools/spine/checks/unit.ts:15-31). A file with a stored PASS
// record whose probed inputs all match current state is a HIT and is not
// executed. Misses run under vitest with exactly the spine flags
// (--maxWorkers <min(8,cores)> --fileParallelism --testTimeout 30000
// --hookTimeout 60000 <explicit files>) plus the IS-89 instrumentation:
// --experimental.recordDependencies=true, --execArgv tracer, the wrapper
// config (env setup), and default+json reporters. Records are stored only
// for files that passed, unioning newly observed inputs with previously
// recorded ones. Failures are never stored.
//
// Shadow mode (--shadow, or IS89_SHADOW=1): probe exactly as normal, but
// execute every candidate (would-be hits included) and compare each
// would-be hit against its actual result. A would-be hit that does not pass
// is a soundness violation and makes the runner exit non-zero. Nothing is
// skipped in shadow mode. --no-store probes and compares without writing
// any PASS record (passes are still stored by default in shadow mode).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GIT_ENV_NAMES,
  RECORD_VERSION,
  childKey,
  classifyChild,
  classifyFsPath,
  classifyStackOrigin,
  compareShadow,
  computeGlobal,
  computeKey,
  defaultCtx,
  envKeySetHash,
  declaredEnvForModules,
  dynamicEnvHash,
  envPrefixHash,
  envValueHash,
  includedTestFiles,
  isChildTraceClean,
  isIgnoredEnvKey,
  isLoopbackHost,
  isNodeishCommand,
  normalizePath,
  probeChild,
  probeRecord,
  resolveNormalized,
  scriptImportGraph,
  sha256,
  stableStringify,
  stateOfPath,
  treeInputFiles,
} from "./lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(HERE, "..", "..");
const tracerAbs = path.join(HERE, "tracer.mjs");
const wrapperAbs = path.join(HERE, "vitest.is89.config.ts");

function parseBoolFlag(value) {
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function parseArgs(argv) {
  const out = { cacheDir: null, filesFrom: null, json: null, files: [], shadow: null, noStore: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--cache-dir") out.cacheDir = argv[++i];
    else if (a.startsWith("--cache-dir=")) out.cacheDir = a.slice("--cache-dir=".length);
    else if (a === "--files-from") out.filesFrom = argv[++i];
    else if (a.startsWith("--files-from=")) out.filesFrom = a.slice("--files-from=".length);
    else if (a === "--json") out.json = argv[++i];
    else if (a.startsWith("--json=")) out.json = a.slice("--json=".length);
    else if (a === "--shadow") out.shadow = true;
    else if (a.startsWith("--shadow=")) out.shadow = parseBoolFlag(a.slice("--shadow=".length));
    else if (a === "--no-store") out.noStore = true;
    else if (a.startsWith("--no-store=")) out.noStore = parseBoolFlag(a.slice("--no-store=".length));
    else if (a === "--") continue;
    else if (a === "--help" || a === "-h") out.help = true;
    else out.files.push(a);
  }
  return out;
}

function toRepoRel(file, root) {
  const abs = path.isAbsolute(file) ? path.resolve(file) : path.resolve(root, file);
  const rel = path.relative(root, abs);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
  return file.replace(/^\.\//, "");
}

function readRecordsDir(depsRoot) {
  // Vitest writes <hash>/dependencies.json per config hash and unions
  // partial runs into it. Merge every hash dir we find (union is safe:
  // extra module paths only widen the declared input set).
  const byFile = new Map();
  const base = path.join(depsRoot, "node_modules", ".vite", "vitest");
  if (!existsSync(base)) return byFile;
  for (const entry of readdirSync(base)) {
    const file = path.join(base, entry, "dependencies.json");
    if (!existsSync(file)) continue;
    let data;
    try {
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    for (const project of Object.values(data.projects ?? {})) {
      const modules = project.modules ?? [];
      for (const [testFile, rec] of Object.entries(project.files ?? {})) {
        const set = byFile.get(testFile) ?? new Set();
        for (const idx of rec.deps ?? []) {
          const mod = modules[idx];
          if (typeof mod === "string") set.add(mod);
        }
        byFile.set(testFile, set);
      }
    }
  }
  return byFile;
}

function loadTraces(traceDir, root) {
  // Primary worker traces carry workerFilepath and no traceParent. Traced
  // child traces (sync Node children the tracer propagated into) carry
  // traceParent = the parent test file; their reads merge into the parent
  // file's inputs as childReads, and their own children lists are kept per
  // pid for the clean-trace check in lib.isChildTraceClean.
  const byFile = new Map();
  if (!traceDir || !existsSync(traceDir)) return byFile;
  for (const name of readdirSync(traceDir)) {
    if (!name.startsWith("trace-") || !name.endsWith(".json")) continue;
    let data;
    try {
      data = JSON.parse(readFileSync(path.join(traceDir, name), "utf8"));
    } catch {
      continue;
    }
    const attributed = data.traceParent ?? data.workerFilepath;
    if (!attributed) continue;
    const rel = toRepoRel(attributed, root);
    const acc =
      byFile.get(rel) ??
      { reads: [], childReads: [], created: [], children: [], net: [], childTracePids: new Set(), tracesByPid: new Map(), primaryPids: new Set() };
    if (data.traceParent) {
      acc.childReads.push(...(data.reads ?? []));
      if (data.pid) {
        acc.childTracePids.add(data.pid);
        acc.tracesByPid.set(data.pid, data.children ?? []);
      }
    } else {
      acc.reads.push(...(data.reads ?? []));
      acc.children.push(...(data.children ?? []));
      if (data.pid) acc.primaryPids.add(data.pid);
    }
    acc.created.push(...(data.created ?? []));
    acc.net.push(...(data.net ?? []));
    byFile.set(rel, acc);
  }
  return byFile;
}

function loadEnvTraces(traceDir, root) {
  const byFile = new Map();
  if (!traceDir || !existsSync(traceDir)) return byFile;
  for (const name of readdirSync(traceDir)) {
    if (!name.startsWith("env-") || !name.endsWith(".json")) continue;
    let data;
    try {
      data = JSON.parse(readFileSync(path.join(traceDir, name), "utf8"));
    } catch {
      continue;
    }
    if (!data.workerFilepath) continue;
    const rel = toRepoRel(data.workerFilepath, root);
    const acc = byFile.get(rel) ?? { stubbed: new Set() };
    for (const k of data.stubbed ?? []) acc.stubbed.add(k);
    byFile.set(rel, acc);
  }
  return byFile;
}

function tracedScriptArg(cmd, args) {
  const base = path.basename(String(cmd ?? "")).replace(/\.exe$/i, "").toLowerCase();
  const bare = (x) => path.basename(String(x ?? "")).replace(/\.exe$/i, "").toLowerCase();
  if (base === "node" || base === "nodejs" || base === "tsx" || String(cmd ?? "").includes(`${path.sep}.bin${path.sep}tsx`)) {
    if (["-e", "--eval", "-p", "--print"].includes(args[0])) return null;
    return args.find((a) => !String(a).startsWith("-")) ?? null;
  }
  if (base === "pnpm" || base === "pnpx") {
    if (args[0] === "exec" && bare(args[1]) === "tsx") return args[2] ?? null;
    if (bare(args[0]) === "tsx") return args[1] ?? null;
    return null;
  }
  return null;
}

// Args can embed per-run tmp paths (mint fixtures, tsc fixture configs);
// normalize test-created roots so records do not accumulate one child entry
// per run. The probe states do not depend on those path bytes.
function normalizeChildArgs(args, createdRoots) {
  const roots = [...createdRoots].sort((a, b) => String(b).length - String(a).length);
  return (args ?? []).map((arg) => {
    let s = String(arg);
    for (const r of roots) {
      const root = path.resolve(r);
      const variants = [root, root.startsWith("/private/") ? root.slice("/private".length) : `/private${root}`];
      for (const v of variants) if (s.includes(v)) s = s.split(v).join("<created>");
    }
    return s;
  });
}

function atomicWriteJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

async function main() {
  const started = Date.now();
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "usage: node tools/test-result-cache/run.mjs [--cache-dir DIR] [--files-from LIST | files...] [--json OUT] [--shadow] [--no-store]",
    );
    return 0;
  }
  // --shadow on the CLI wins over the environment; IS89_SHADOW=1 also enables it.
  const shadow = args.shadow ?? parseBoolFlag(process.env.IS89_SHADOW ?? "");
  const ctx = defaultCtx(repoRoot);
  const cacheDir = path.resolve(
    args.cacheDir ?? process.env.IS89_CACHE_DIR ?? path.join(homedir(), ".cache", "openclinxr-test-result-cache"),
  );
  const recordsDir = path.join(cacheDir, "records");
  mkdirSync(recordsDir, { recursive: true });
  const recordPathFor = (rel) => path.join(recordsDir, `${sha256(rel)}.json`);

  let candidates;
  if (args.files.length > 0) candidates = args.files.map((f) => toRepoRel(f, repoRoot));
  else if (args.filesFrom) {
    candidates = readFileSync(path.resolve(args.filesFrom), "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"))
      .map((f) => toRepoRel(f, repoRoot));
  } else candidates = includedTestFiles(repoRoot);

  // ---- probe phase ----
  const hits = [];
  const misses = []; // {file, reasons}
  const oldRecords = new Map();
  for (const file of candidates) {
    const rp = recordPathFor(file);
    let record = null;
    if (existsSync(rp)) {
      try {
        record = JSON.parse(readFileSync(rp, "utf8"));
      } catch {
        record = null;
      }
    }
    if (!record || record.version !== RECORD_VERSION || record.result !== "pass" || record.file !== file) {
      misses.push({ file, reasons: ["no-record"] });
      continue;
    }
    oldRecords.set(file, record);
    let mismatches;
    try {
      mismatches = probeRecord(record, ctx).mismatches;
    } catch (e) {
      mismatches = [`probe-error:${e?.code ?? e?.message ?? "unknown"}`];
    }
    if (mismatches.length === 0) hits.push(file);
    else misses.push({ file, reasons: mismatches });
  }

  // ---- execute exactly like spine, plus instrumentation ----
  // Normal mode executes misses only. Shadow mode executes every candidate
  // (would-be hits included) with the same invocation, then compares.
  const toExecute = shadow ? [...candidates] : misses.map((m) => m.file);
  const failed = [];
  const soundnessViolations = []; // [{file, status}] (shadow mode only)
  let executed = 0;
  let vitestExitCode = null;
  let traceDir = null;
  if (toExecute.length > 0) {
    executed = toExecute.length;
    traceDir = mkdtempSync(path.join(tmpdir(), "is89-trace-"));
    const jsonOut = path.join(traceDir, "vitest.json");
    const vitestArgs = [
      "exec",
      "vitest",
      "run",
      "--maxWorkers",
      String(ctx.maxWorkers),
      "--fileParallelism",
      "--testTimeout",
      "30000",
      "--hookTimeout",
      "60000",
      "--experimental.recordDependencies=true",
      `--execArgv=--import=${tracerAbs}`,
      "--config",
      wrapperAbs,
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${jsonOut}`,
      ...toExecute,
    ];
    console.log(
      `is89-cache: ${candidates.length} files, ${hits.length} hits, ${misses.length} misses; running vitest (maxWorkers=${ctx.maxWorkers})${shadow ? " [shadow: executing all candidates]" : ""}`,
    );
    const res = spawnSync("pnpm", vitestArgs, {
      cwd: repoRoot,
      env: { ...process.env, IS89_TRACE_DIR: traceDir },
      stdio: "inherit",
      timeout: 900_000,
    });
    vitestExitCode = res.status;
    if (res.error) console.error(`is89-cache: vitest spawn error: ${res.error.code ?? res.error.message}`);

    // ---- per-file outcomes from the JSON reporter ----
    const statusByFile = new Map();
    if (existsSync(jsonOut)) {
      try {
        const report = JSON.parse(readFileSync(jsonOut, "utf8"));
        for (const t of report.testResults ?? []) statusByFile.set(toRepoRel(t.name, repoRoot), t.status);
      } catch {}
    }
    const passedFiles = [];
    for (const file of toExecute) {
      if (statusByFile.get(file) === "passed") passedFiles.push(file);
      else failed.push(file); // failed, errored, or absent from report: never stored
    }
    if (shadow) {
      soundnessViolations.push(...compareShadow(hits, statusByFile).violations);
      // A would-be hit that did not pass matched the current inputs, so its
      // stored pass is unsound. Drop it so no later run can reuse it.
      if (!args.noStore) {
        for (const v of soundnessViolations) rmSync(recordPathFor(v.file), { force: true });
      }
    }

    // ---- harvest traces + module graph, store PASS records (unioned) ----
    const traces = loadTraces(traceDir, repoRoot);
    const envTraces = loadEnvTraces(traceDir, repoRoot);
    const depsByFile = readRecordsDir(repoRoot);
    const globalNow = computeGlobal(ctx);

    for (const file of passedFiles) {
      const testAbs = path.join(repoRoot, file);
      const testState = stateOfPath(testAbs);
      const testHash = testState.startsWith("file:") ? testState.slice(5) : testState;
      const trace =
        traces.get(file) ?? { reads: [], childReads: [], created: [], children: [], net: [], childTracePids: new Set(), tracesByPid: new Map(), primaryPids: new Set() };
      const envTrace = envTraces.get(file) ?? null;
      // Union with the previous record's uncacheable reasons: a reason seen
      // on an earlier run (for example a branch that spawned an untracked
      // child) stays, so a later run that did not take that branch cannot
      // turn the file cacheable. Improved classification reaches old records
      // through a RECORD_VERSION bump, which discards them.
      const uncacheable = new Set(oldRecords.get(file)?.uncacheable ?? []);
      if (!traces.has(file)) uncacheable.add("no-trace");
      
      // fs inputs (fresh): primary reads plus traced-child reads (the
      // child's own file reads are this test's inputs when it is cacheable).
      const fsFresh = new Map();
      for (const read of [...trace.reads, ...(trace.childReads ?? [])]) {
        const cls = classifyFsPath(read.path, ctx, {
          createdRoots: trace.created,
          traceDir,
          cacheDir,
          testAbs,
          ops: read.ops ?? [],
        });
        if (cls.uncacheable) uncacheable.add(cls.uncacheable);
        if (!cls.keep) continue;
        const norm = normalizePath(read.path, ctx);
        const absentAtCheck = (read.sawEnoent || read.existsFalse) && !read.sawSuccess && !read.existsTrue;
        const state = absentAtCheck ? "absent" : stateOfPath(read.path);
        const prev = fsFresh.get(norm);
        fsFresh.set(norm, {
          path: norm,
          state,
          ops: [...new Set([...(prev?.ops ?? []), ...(read.ops ?? [])])].sort(),
        });
      }
      // modules (fresh): vitest-recorded loaded modules for this file
      const modulesFresh = new Map();
      for (const mod of depsByFile.get(file) ?? []) {
        if (mod.split(/[\\/]/).includes("node_modules")) continue;
        const norm = path.isAbsolute(mod) ? normalizePath(mod, ctx) : mod;
        modulesFresh.set(norm, stateOfPath(resolveNormalized(norm, ctx)));
      }

      // env (fresh): statically declared from the loaded modules (every env
      // variable named there) plus keys the test stubbed via vi.stubEnv.
      const envFresh = {};
      const decl = declaredEnvForModules([file, ...modulesFresh.keys(), ...Object.keys(oldRecords.get(file)?.modules ?? {})], ctx);
      for (const key of decl.names) envFresh[key] = envValueHash(key, ctx.env);
      for (const key of envTrace?.stubbed ?? []) {
        if (!isIgnoredEnvKey(key)) envFresh[key] = envValueHash(key, ctx.env);
      }
      // Whole-environment hash only for genuinely dynamic reads in the
      // test's own loaded modules. A previous record's envDynamic is NOT
      // inherited: it was computed by the older scanner (records are
      // v3 now, so stale records do not reach here in practice).
      let enumerated = Boolean(decl.dynamic);
      const envPrefixes = {};
      for (const prefix of decl.prefixes ?? []) envPrefixes[prefix] = envPrefixHash(ctx.env, prefix);

      // children (fresh classification)
      const childFresh = new Map();
      const tracedScriptFiles = new Set();
      const cleanMemo = new Map();
      const tracedTracesClean =
        trace.childTracePids &&
        trace.childTracePids.size > 0 &&
        [...trace.childTracePids].every((pid) =>
          isChildTraceClean(pid, trace.tracesByPid, ctx, { createdRoots: trace.created, memo: cleanMemo }),
        );
      for (const raw of trace.children) {
        const syncNodeish =
          !raw.shell &&
          (raw.api === "execFileSync" || raw.api === "spawnSync") &&
          isNodeishCommand(raw.cmd, raw.args ?? []);
        const cls = classifyChild(raw, ctx, {
          createdRoots: trace.created,
          tracedChild: Boolean(syncNodeish && tracedTracesClean),
        });
        if (cls.kind === "test-local") continue;
        if (cls.kind === "uncacheable") {
          uncacheable.add(cls.reason);
          continue;
        }
        if (cls.kind === "traced-child") {
          // Module loads bypass the fs patches, so declare the script's
          // static import graph explicitly. No script (node -e) needs none.
          const script = tracedScriptArg(cls.cmd, cls.args);
          if (script) {
            const cwdAbs = raw.cwdAbs ? path.resolve(raw.cwdAbs) : repoRoot;
            const graph = scriptImportGraph(path.resolve(cwdAbs, script), ctx);
            if (!graph) {
              uncacheable.add(`traced-child-untracked-imports:${path.basename(script)}`);
              continue;
            }
            for (const p of graph) {
              tracedScriptFiles.add(p);
              if (!fsFresh.has(p)) fsFresh.set(p, { path: p, state: stateOfPath(resolveNormalized(p, ctx)), ops: ["traced-child-import"] });
            }
          }
        }
        if (cls.kind === "tsc-project") {
          // Declare every file a batch tsc program could read (workspace
          // source trees + the child cwd tree) as fs inputs.
          const cwdAbs = raw.cwdAbs ? path.resolve(raw.cwdAbs) : repoRoot;
          const tree = treeInputFiles(
            [cwdAbs, path.join(repoRoot, "packages"), path.join(repoRoot, "apps"), path.join(repoRoot, "tools")],
            ctx,
          );
          if (!tree) {
            uncacheable.add("tsc-tree-too-large");
            continue;
          }
          for (const p of tree) {
            if (!fsFresh.has(p)) fsFresh.set(p, { path: p, state: stateOfPath(resolveNormalized(p, ctx)), ops: ["tsc"] });
          }
        }
        const entry = {
          kind: cls.kind,
          cmd: cls.cmd,
          args: cls.kind === "traced-child" || cls.kind === "tsc-project" ? normalizeChildArgs(cls.args, trace.created) : cls.args,
          cwd: normalizePath(raw.cwdAbs ?? repoRoot, ctx),
          ...(cls.stdin !== undefined ? { stdin: cls.stdin } : {}),
          ...(cls.stdinB64 !== undefined ? { stdinB64: cls.stdinB64 } : {}),
        };
        entry.state = probeChild(entry, ctx);
        childFresh.set(childKey(entry), entry);
      }
      // Child-env spreads paired with a probed git read: the git child's
      // behaviour depends on GIT_*/PATH/HOME, so declare those names
      // explicitly instead of hashing the whole environment.
      const hasGitRead =
        [...childFresh.values()].some((e) => e.kind === "git-read") ||
        (oldRecords.get(file)?.child ?? []).some((e) => e.kind === "git-read");
      if (decl.childEnv && hasGitRead) {
        const gitNames = new Set([...GIT_ENV_NAMES, ...Object.keys(ctx.env).filter((k) => k.startsWith("GIT_"))]);
        for (const key of gitNames) {
          if (!isIgnoredEnvKey(key)) envFresh[key] = envValueHash(key, ctx.env);
        }
      }
      // Traced children declare the env inputs of the modules they read.
      const hasTracedChild =
        [...childFresh.values()].some((e) => e.kind === "traced-child") ||
        (oldRecords.get(file)?.child ?? []).some((e) => e.kind === "traced-child");
      if (hasTracedChild && (trace.childReads?.length || tracedScriptFiles.size > 0)) {
        const childMods = [...tracedScriptFiles];
        for (const read of trace.childReads) {
          const cls = classifyFsPath(read.path, ctx, { createdRoots: trace.created, traceDir, cacheDir, testAbs });
          if (!cls.keep) continue;
          childMods.push(normalizePath(read.path, ctx));
        }
        const childDecl = declaredEnvForModules(childMods, ctx);
        for (const key of childDecl.names) envFresh[key] = envValueHash(key, ctx.env);
        if (childDecl.dynamic) enumerated = true;
      }
      for (const n of trace.net ?? []) {
        const relative = String(n.host).startsWith("/") || String(n.host).startsWith(".");
        if (!relative && !isLoopbackHost(String(n.host))) uncacheable.add(`network:${n.kind}:${n.host}`);
      }

      // union with the previous record: previously observed inputs stay
      // tracked (states refreshed to current probed values).
      const old = oldRecords.get(file);
      const modules = {};
      for (const mod of new Set([...Object.keys(old?.modules ?? {}), ...modulesFresh.keys()])) {
        modules[mod] = stateOfPath(resolveNormalized(mod, ctx));
      }
      const fsByPath = new Map();
      for (const inp of old?.fsInputs ?? []) {
        const norm = inp.path;
        // Do not resurrect inputs the current classification drops (e.g. the
        // shared tmpdir listing): the union widens, it must not undo a
        // classification fix.
        const cls = classifyFsPath(resolveNormalized(norm, ctx), ctx, {
          createdRoots: trace.created,
          traceDir,
          cacheDir,
          testAbs,
          ops: inp.ops ?? [],
        });
        if (!cls.keep) continue;
        fsByPath.set(norm, { path: norm, state: stateOfPath(resolveNormalized(norm, ctx)), ops: inp.ops ?? [] });
      }
      for (const [norm, inp] of fsFresh) {
        const prev = fsByPath.get(norm);
        fsByPath.set(norm, { ...inp, ops: [...new Set([...(prev?.ops ?? []), ...inp.ops])].sort() });
      }
      const envUnion = { ...(old?.env ?? {}), ...envFresh };
      for (const key of Object.keys(envUnion)) envUnion[key] = envValueHash(key, ctx.env);
      const childByKey = new Map();
      for (const entry of old?.child ?? []) {
        const refreshed = { ...entry, state: probeChild(entry, ctx) };
        childByKey.set(childKey(refreshed), refreshed);
      }
      for (const [k, entry] of childFresh) {
        if (!childByKey.has(k)) childByKey.set(k, entry);
      }

      const fsInputs = [...fsByPath.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
      const child = [...childByKey.values()].sort((a, b) => (childKey(a) < childKey(b) ? -1 : 1));
      const record = {
        version: RECORD_VERSION,
        result: "pass",
        file,
        testHash,
        modules,
        fsInputs,
        env: envUnion,
        ...(enumerated ? { envDynamic: dynamicEnvHash(ctx.env) } : {}),
        ...(Object.keys(envPrefixes).length > 0 ? { envPrefixes } : {}),
        child,
        global: globalNow,
        uncacheable: [...uncacheable].sort(),
        key: computeKey({
          testHash,
          modules,
          fsInputs: fsInputs.map((i) => [i.path, i.state]),
          env: envUnion,
          envDynamic: enumerated ? dynamicEnvHash(ctx.env) : null,
          envPrefixes: Object.keys(envPrefixes).length > 0 ? envPrefixes : null,
          child: child.map((c) => [childKey(c), c.state]),
          global: globalNow,
        }),
        storedAt: new Date().toISOString(),
      };
      if (!args.noStore) atomicWriteJson(recordPathFor(file), record);
    }
  }

  const elapsedMs = Date.now() - started;
  const uncacheableFiles = misses
    .filter((m) => m.reasons.some((r) => r.startsWith("uncacheable:")))
    .map((m) => m.file);
  console.log(
    `is89-cache: total=${candidates.length} hits=${hits.length} misses=${misses.length} failed=${failed.length} elapsedMs=${elapsedMs}`,
  );
  for (const m of misses) console.log(`  miss ${m.file}: ${m.reasons.join(", ")}`);
  for (const f of failed) console.log(`  FAILED ${f}`);
  if (failed.length > 0) console.log("is89-cache: failed files are never cached; they will rerun next time");

  const missReasonHistogram = {};
  for (const m of misses) {
    for (const r of m.reasons) {
      const key = r.split(":")[0];
      missReasonHistogram[key] = (missReasonHistogram[key] ?? 0) + 1;
    }
  }
  const shadowInfo = shadow
    ? {
        total: candidates.length,
        wouldReuse: hits.length,
        wouldRerun: misses.length,
        executed,
        failed: failed.length,
        soundnessViolations: soundnessViolations.length,
        soundnessViolationFiles: soundnessViolations,
        missReasonHistogram,
        noStore: args.noStore,
      }
    : null;
  if (shadowInfo) {
    console.log(
      `is89-cache: shadow total=${shadowInfo.total} wouldReuse=${shadowInfo.wouldReuse} wouldRerun=${shadowInfo.wouldRerun} executed=${shadowInfo.executed} failed=${shadowInfo.failed} soundnessViolations=${shadowInfo.soundnessViolations}`,
    );
    for (const v of soundnessViolations) {
      console.log(`  SOUNDNESS VIOLATION ${v.file}: would-be hit but actual status is ${v.status}`);
    }
    if (soundnessViolations.length > 0) {
      console.log("is89-cache: shadow mode found unsound would-be reuse(s); see SOUNDNESS VIOLATION lines above");
    }
  }

  if (args.json) {
    atomicWriteJson(path.resolve(args.json), {
      total: candidates.length,
      hits,
      misses,
      failed,
      uncacheable: uncacheableFiles,
      vitestExitCode,
      elapsedMs,
      ...(shadowInfo ? { shadow: shadowInfo } : {}),
    });
  }
  if (traceDir && process.env.IS89_KEEP_TRACE !== "1") {
    try {
      rmSync(traceDir, { recursive: true, force: true });
    } catch {}
  } else if (traceDir) {
    console.log(`is89-cache: trace dir kept at ${traceDir}`);
  }
  return failed.length > 0 || soundnessViolations.length > 0 || (vitestExitCode !== null && vitestExitCode !== 0) ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`is89-cache: fatal: ${err?.stack ?? err}`);
    process.exit(1);
  },
);
