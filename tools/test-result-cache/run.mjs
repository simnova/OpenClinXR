#!/usr/bin/env node
// IS-89 per-test-file result-cache runner for the spine unit check.
//
//   node tools/test-result-cache/run.mjs [--cache-dir DIR]
//       [--files-from LIST | <explicit test files...>] [--json OUT]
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
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  RECORD_VERSION,
  childKey,
  classifyChild,
  classifyFsPath,
  classifyStackOrigin,
  computeGlobal,
  computeKey,
  defaultCtx,
  envKeySetHash,
  declaredEnvForModules,
  dynamicEnvHash,
  envValueHash,
  includedTestFiles,
  isIgnoredEnvKey,
  isLoopbackHost,
  normalizePath,
  probeChild,
  probeRecord,
  resolveNormalized,
  sha256,
  stableStringify,
  stateOfPath,
} from "./lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(HERE, "..", "..");
const tracerAbs = path.join(HERE, "tracer.mjs");
const wrapperAbs = path.join(HERE, "vitest.is89.config.ts");

function parseArgs(argv) {
  const out = { cacheDir: null, filesFrom: null, json: null, files: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--cache-dir") out.cacheDir = argv[++i];
    else if (a.startsWith("--cache-dir=")) out.cacheDir = a.slice("--cache-dir=".length);
    else if (a === "--files-from") out.filesFrom = argv[++i];
    else if (a.startsWith("--files-from=")) out.filesFrom = a.slice("--files-from=".length);
    else if (a === "--json") out.json = argv[++i];
    else if (a.startsWith("--json=")) out.json = a.slice("--json=".length);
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
    if (!data.workerFilepath) continue;
    const rel = toRepoRel(data.workerFilepath, root);
    const acc = byFile.get(rel) ?? { reads: [], created: [], children: [], net: [] };
    acc.reads.push(...(data.reads ?? []));
    acc.created.push(...(data.created ?? []));
    acc.children.push(...(data.children ?? []));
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
      "usage: node tools/test-result-cache/run.mjs [--cache-dir DIR] [--files-from LIST | files...] [--json OUT]",
    );
    return 0;
  }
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

  // ---- execute misses exactly like spine, plus instrumentation ----
  const failed = [];
  let vitestExitCode = null;
  let traceDir = null;
  if (misses.length > 0) {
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
      ...misses.map((m) => m.file),
    ];
    console.log(
      `is89-cache: ${candidates.length} files, ${hits.length} hits, ${misses.length} misses; running vitest (maxWorkers=${ctx.maxWorkers})`,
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
    for (const m of misses) {
      if (statusByFile.get(m.file) === "passed") passedFiles.push(m.file);
      else failed.push(m.file); // failed, errored, or absent from report: never stored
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
      const trace = traces.get(file) ?? { reads: [], created: [], children: [], net: [] };
      const envTrace = envTraces.get(file) ?? null;
      const uncacheable = new Set(oldRecords.get(file)?.uncacheable ?? []);
      if (!traces.has(file)) uncacheable.add("no-trace");
      
      // fs inputs (fresh)
      const fsFresh = new Map();
      for (const read of trace.reads) {
        const cls = classifyFsPath(read.path, ctx, {
          createdRoots: trace.created,
          traceDir,
          cacheDir,
          testAbs,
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
      const enumerated = Boolean(decl.dynamic || oldRecords.get(file)?.envDynamic);

      // children (fresh classification)
      const childFresh = new Map();
      for (const raw of trace.children) {
        const cls = classifyChild(raw, ctx, { createdRoots: trace.created });
        if (cls.kind === "test-local") continue;
        if (cls.kind === "uncacheable") {
          uncacheable.add(cls.reason);
          continue;
        }
        const entry = {
          kind: cls.kind,
          cmd: cls.cmd,
          args: cls.args,
          cwd: normalizePath(raw.cwdAbs ?? repoRoot, ctx),
        };
        entry.state = probeChild(entry, ctx);
        childFresh.set(childKey(entry), entry);
      }
      for (const n of trace.net ?? []) {
        const host = String(n.host).split(":")[0];
        const relative = String(n.host).startsWith("/") || String(n.host).startsWith(".");
        if (!relative && !isLoopbackHost(host)) uncacheable.add(`network:${n.kind}:${n.host}`);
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
        child,
        global: globalNow,
        uncacheable: [...uncacheable].sort(),
        key: computeKey({
          testHash,
          modules,
          fsInputs: fsInputs.map((i) => [i.path, i.state]),
          env: envUnion,
          envDynamic: enumerated ? dynamicEnvHash(ctx.env) : null,
          child: child.map((c) => [childKey(c), c.state]),
          global: globalNow,
        }),
        storedAt: new Date().toISOString(),
      };
      atomicWriteJson(recordPathFor(file), record);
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

  if (args.json) {
    atomicWriteJson(path.resolve(args.json), {
      total: candidates.length,
      hits,
      misses,
      failed,
      uncacheable: uncacheableFiles,
      vitestExitCode,
      elapsedMs,
    });
  }
  if (traceDir && process.env.IS89_KEEP_TRACE !== "1") {
    try {
      rmSync(traceDir, { recursive: true, force: true });
    } catch {}
  } else if (traceDir) {
    console.log(`is89-cache: trace dir kept at ${traceDir}`);
  }
  return failed.length > 0 || (vitestExitCode !== null && vitestExitCode !== 0) ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`is89-cache: fatal: ${err?.stack ?? err}`);
    process.exit(1);
  },
);
