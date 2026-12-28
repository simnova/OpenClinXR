// IS-89 worker tracer (loaded via --execArgv=--import=<this file> in forks).
// Records, per test file (worker pid + globalThis.__vitest_worker__.filepath):
//   - fs reads/stats/listings with outcome (success / ENOENT / exists bool)
//   - test-created roots (mkdtemp, mkdir, write targets, rename/cp dests)
//   - child_process calls with cmd/args/cwd and outcome (status, stdout hash)
//   - fetch/http(s) hosts (loopback vs external is judged by the runner)
// Forks are killed by signal, so dumps are periodic (unref'd 500ms),
// on SIGTERM/SIGINT, and on exit. All output goes through the ORIGINAL fs
// functions captured before patching, written atomically (tmp + rename),
// so the tracer can never recurse through its own wrappers.
import cp from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT = process.env.IS89_TRACE_DIR;

if (OUT) {
  const origFs = fs;
  const origFsp = fsp;
  const origCp = cp;
  const writeSync = origFs.writeFileSync.bind(origFs);
  const renameSync = origFs.renameSync.bind(origFs);
  // Capture originals BY VALUE: origFs/origCp are the same objects we patch,
  // so origFs.existsSync at call time would be the wrapper (infinite
  // recursion). Every wrapper below must call one of these captured fns.
  const oExistsSync = origFs.existsSync;
  const oCreateReadStream = origFs.createReadStream;
  const oCreateWriteStream = origFs.createWriteStream;
  const oMkdtempSync = origFs.mkdtempSync;
  const oRenameSync = origFs.renameSync;
  const oCpSync = origFs.cpSync;
  const oExecFileSync = origCp.execFileSync;
  const oExecSync = origCp.execSync;
  const oSpawnSync = origCp.spawnSync;
  const oSpawn = origCp.spawn;
  const oExecFile = origCp.execFile;
  const oExec = origCp.exec;
  const oFork = origCp.fork;

  const reads = new Map(); // abs path -> entry
  const created = new Set();
  const children = []; // serializable entries (+ _chunks for async capture)
  const net = [];
  // Child-trace propagation: when this process is itself a traced child
  // (IS89_TRACE_PARENT set by its parent's spawn), dumps are attributed to
  // the parent test file and signal handlers stay out of the way (see dump).
  const TRACE_PARENT = process.env.IS89_TRACE_PARENT || null;
  const TRACER_ABS = fileURLToPath(import.meta.url);
  let dumping = false;

  const absOf = (p) => {
    try {
      if (p instanceof URL) p = p.pathname;
      if (Buffer.isBuffer(p)) p = p.toString();
      if (typeof p === "number" || p == null) return null;
      if (typeof p !== "string") return null;
      return path.resolve(p);
    } catch {
      return null;
    }
  };

  const recRead = (p, op) => {
    const abs = absOf(p);
    if (!abs || abs.startsWith(OUT)) return null;
    let e = reads.get(abs);
    if (!e) {
      e = { path: abs, ops: new Set(), sawSuccess: false, sawEnoent: false, existsTrue: false, existsFalse: false };
      reads.set(abs, e);
    }
    e.ops.add(op);
    return e;
  };
  const markOk = (e) => {
    if (e) e.sawSuccess = true;
  };
  const markErr = (e, err) => {
    if (e && err && err.code === "ENOENT") e.sawEnoent = true;
  };
  const recCreated = (p) => {
    const abs = absOf(p);
    if (abs && !abs.startsWith(OUT)) created.add(abs);
  };
  const trunc = (v) => {
    const s = String(v);
    return s.length > 1024 ? `${s.slice(0, 1024)}…[truncated]` : s;
  };
  const hashOut = (out) => {
    if (out == null) return null;
    try {
      return createHash("sha256").update(Buffer.isBuffer(out) ? out : Buffer.from(String(out))).digest("hex");
    } catch {
      return null;
    }
  };
  const cwdOf = (options) => {
    try {
      const c = options && options.cwd;
      return path.resolve(c ? absOf(c) ?? String(c) : process.cwd());
    } catch {
      return process.cwd();
    }
  };
  const pushChild = (entry, stdoutBuf) => {
    entry.stdoutHash = hashOut(stdoutBuf);
    delete entry._chunks;
    delete entry._overflow;
    children.push(entry);
    return entry;
  };

  // ---- tracer propagation into synchronous Node-based children ----
  // A sync child that is a Node program (node/tsx/pnpm exec of one)
  // would otherwise read files invisibly. Inject NODE_OPTIONS so it loads
  // this tracer too, plus IS89_TRACE_PARENT so its dump is attributed to
  // this test file. Async spawns are deliberately not injected: detached
  // servers and fork pools keep today's handling (and classification).
  // Deliberately NOT "vitest": injecting into a nested vitest run makes its
  // pool forks traced children without the pool-worker SIGTERM handling
  // they need, and the nested run exits non-zero (measured on a-live).
  // Nested vitest children stay untraced and uncacheable.
  const NODEISH_BASES = new Set(["node", "nodejs", "tsx"]);
  const isNodeishCmd = (cmd, args) => {
    if (typeof cmd !== "string") return false;
    const base = cmd.split(/[\\/]/).pop().replace(/\.exe$/i, "").toLowerCase();
    if (NODEISH_BASES.has(base)) return true;
    if (cmd.includes(`${path.sep}.bin${path.sep}tsx`)) return true;
    if (base === "pnpm" || base === "pnpx") {
      const target = (x) => NODEISH_BASES.has(String(x ?? "").split(/[\\/]/).pop().replace(/\.exe$/i, "").toLowerCase());
      const argv = Array.isArray(args) ? args : [];
      return (argv[0] === "exec" && target(argv[1])) || target(argv[0]);
    }
    return false;
  };
  const withTraceEnv = (options) => {
    const parent = TRACE_PARENT ?? globalThis.__vitest_worker__?.filepath ?? null;
    if (!parent) return options;
    const env = options && options.env ? { ...options.env } : { ...process.env };
    if (!env.IS89_TRACE_DIR) env.IS89_TRACE_DIR = OUT;
    const existing = String(env.NODE_OPTIONS ?? "");
    if (!existing.includes(TRACER_ABS)) env.NODE_OPTIONS = existing ? `${existing} --import=${TRACER_ABS}` : `--import=${TRACER_ABS}`;
    env.IS89_TRACE_PARENT = parent;
    return { ...(options ?? {}), env };
  };
  // Returns a copy of the call args with trace env injected into the options
  // slot, or the original args when the child is not a traced candidate.
  const injectSyncOptions = (args, cmd, childArgs, optsIndex) => {
    if (!isNodeishCmd(cmd, childArgs)) return args;
    const out = [...args];
    const current = out[optsIndex] && typeof out[optsIndex] === "object" ? out[optsIndex] : undefined;
    const replaced = withTraceEnv(current);
    if (replaced === current) return args;
    if (current === undefined) out.splice(optsIndex, 0, replaced);
    else out[optsIndex] = replaced;
    return out;
  };
  const stdinFieldsOf = (options) => {
    const input = options && typeof options === "object" ? options.input : undefined;
    if (input === undefined || input === null) return {};
    if (Buffer.isBuffer(input)) return input.length > 65536 ? { stdinOverflow: true } : { stdinB64: input.toString("base64") };
    const s = String(input);
    return s.length > 65536 ? { stdinOverflow: true } : { stdin: s };
  };

  // ---- sync fs ----
  for (const name of ["readFileSync", "statSync", "lstatSync", "readdirSync", "openSync", "accessSync", "realpathSync", "readlinkSync"]) {
    const orig = origFs[name];
    if (typeof orig !== "function") continue;
    fs[name] = function (...a) {
      const e = recRead(a[0], name);
      try {
        const r = orig.apply(this, a);
        markOk(e);
        return r;
      } catch (err) {
        markErr(e, err);
        throw err;
      }
    };
  }
  fs.existsSync = function (...a) {
    const e = recRead(a[0], "existsSync");
    const r = oExistsSync.apply(this, a);
    if (e) {
      if (r) e.existsTrue = true;
      else e.existsFalse = true;
    }
    return r;
  };
  fs.createReadStream = function (...a) {
    recRead(a[0], "createReadStream");
    return oCreateReadStream.apply(this, a);
  };
  fs.createWriteStream = function (...a) {
    recCreated(a[0]);
    return oCreateWriteStream.apply(this, a);
  };
  fs.mkdtempSync = function (...a) {
    const r = oMkdtempSync.apply(this, a);
    recCreated(r);
    return r;
  };
  for (const name of ["mkdirSync", "writeFileSync", "appendFileSync"]) {
    const orig = origFs[name];
    fs[name] = function (...a) {
      recCreated(a[0]);
      return orig.apply(this, a);
    };
  }
  fs.renameSync = function (...a) {
    recCreated(a[1]);
    return oRenameSync.apply(this, a);
  };
  fs.cpSync = function (...a) {
    recCreated(a[1]);
    return oCpSync.apply(this, a);
  };

  // ---- promises fs ----
  const wrapPromise = (obj, name, { isCreated = false, createdFromResult = false } = {}) => {
    const orig = obj[name];
    if (typeof orig !== "function") return;
    obj[name] = function (...a) {
      const e = isCreated ? null : recRead(a[0], name);
      if (isCreated && !createdFromResult) recCreated(a[0]);
      const r = orig.apply(this, a);
      if (r && typeof r.then === "function") {
        r.then(
          (v) => {
            markOk(e);
            if (createdFromResult) recCreated(v);
          },
          (err) => markErr(e, err),
        );
      }
      return r;
    };
  };
  for (const n of ["readFile", "stat", "lstat", "readdir", "open", "access", "realpath", "readlink", "glob"])
    wrapPromise(fsp, n);
  wrapPromise(fsp, "mkdtemp", { createdFromResult: true });
  for (const n of ["mkdir", "writeFile", "appendFile", "rename", "cp"]) {
    const orig = fsp[n];
    if (typeof orig !== "function") continue;
    fsp[n] = function (...a) {
      recCreated(n === "rename" || n === "cp" ? a[1] : a[0]);
      return orig.apply(this, a);
    };
  }

  // ---- child_process sync ----
  cp.execFileSync = function (...a) {
    const optsIndex = Array.isArray(a[1]) ? 2 : 1;
    const entry = { api: "execFileSync", cmd: trunc(a[0]), args: (Array.isArray(a[1]) ? a[1] : []).map(trunc), cwdAbs: cwdOf(a[2] ?? a[1]), status: null, errorCode: null, ...stdinFieldsOf(a[optsIndex]) };
    a = injectSyncOptions(a, a[0], Array.isArray(a[1]) ? a[1] : [], optsIndex);
    try {
      const r = oExecFileSync.apply(this, a);
      entry.status = 0;
      pushChild(entry, r);
      return r;
    } catch (err) {
      entry.status = err?.status ?? null;
      entry.errorCode = err?.code ?? null;
      pushChild(entry, err?.stdout);
      throw err;
    }
  };
  cp.execSync = function (...a) {
    const entry = { api: "execSync", shell: true, cmd: trunc(a[0]), args: [], cwdAbs: cwdOf(a[1]), status: null, errorCode: null, ...stdinFieldsOf(a[1]) };
    try {
      const r = oExecSync.apply(this, a);
      entry.status = 0;
      pushChild(entry, r);
      return r;
    } catch (err) {
      entry.status = err?.status ?? null;
      entry.errorCode = err?.code ?? null;
      pushChild(entry, err?.stdout);
      throw err;
    }
  };
  cp.spawnSync = function (...a) {
    const optsIndex = Array.isArray(a[1]) ? 2 : 1;
    const entry = { api: "spawnSync", cmd: trunc(a[0]), args: (Array.isArray(a[1]) ? a[1] : []).map(trunc), cwdAbs: cwdOf(a[2] ?? a[1]), status: null, errorCode: null, ...stdinFieldsOf(a[optsIndex]) };
    a = injectSyncOptions(a, a[0], Array.isArray(a[1]) ? a[1] : [], optsIndex);
    const r = oSpawnSync.apply(this, a);
    entry.childPid = r?.pid ?? null;
    entry.status = r?.status ?? null;
    entry.errorCode = r?.error?.code ?? null;
    pushChild(entry, r?.stdout);
    return r;
  };

  // ---- child_process async ----
  const watchAsync = (child, entry) => {
    if (!child || typeof child.on !== "function") return child;
    entry.childPid = child.pid ?? null;
    entry._chunks = [];
    entry._bytes = 0;
    try {
      child.stdout?.on("data", (chunk) => {
        entry._bytes += chunk.length;
        if (entry._bytes <= 32 * 1024 * 1024) entry._chunks.push(Buffer.from(chunk));
        else entry._overflow = true;
      });
    } catch {}
    child.on("exit", (code, signal) => {
      entry.status = code;
      entry.signal = signal ?? null;
      entry.stdoutHash = entry._overflow ? "overflow" : hashOut(Buffer.concat(entry._chunks ?? []));
    });
    child.on("error", (err) => {
      entry.errorCode = err?.code ?? null;
    });
    // Finalize into the shared list only once when the child ends; periodic
    // dumps serialize live entries with whatever stdout was captured so far.
    child.on("close", () => {
      if (entry.stdoutHash === undefined)
        entry.stdoutHash = entry._overflow ? "overflow" : hashOut(Buffer.concat(entry._chunks ?? []));
    });
    return child;
  };
  const asyncEntry = (api, cmd, args, options) => ({
    api,
    cmd: trunc(cmd),
    args: (Array.isArray(args) ? args : []).map(trunc),
    cwdAbs: cwdOf(options),
    status: null,
    errorCode: null,
  });
  cp.spawn = function (...a) {
    const entry = asyncEntry("spawn", a[0], a[1], a[2]);
    children.push(entry);
    return watchAsync(oSpawn.apply(this, a), entry);
  };
  cp.execFile = function (...a) {
    const entry = asyncEntry("execFile", a[0], Array.isArray(a[1]) ? a[1] : [], Array.isArray(a[1]) ? a[2] : a[1]);
    children.push(entry);
    return watchAsync(oExecFile.apply(this, a), entry);
  };
  cp.exec = function (...a) {
    const entry = asyncEntry("exec", a[0], [], a[1]);
    entry.shell = true;
    children.push(entry);
    return watchAsync(oExec.apply(this, a), entry);
  };
  cp.fork = function (...a) {
    const entry = asyncEntry("fork", a[0], a[1], a[2]);
    children.push(entry);
    return watchAsync(oFork.apply(this, a), entry);
  };
  syncBuiltinESMExports();

  // ---- network (fetch / http / https) ----
  const hostOf = (input, options) => {
    try {
      if (typeof input === "string" || input instanceof URL) return new URL(input).host;
      if (input && typeof input === "object" && "url" in input) return new URL(String(input.url)).host;
    } catch {}
    try {
      if (options && typeof options === "object") {
        const h = options.hostname ?? options.host;
        if (h) return options.port ? `${h}:${options.port}` : String(h);
      }
      if (typeof input === "string") return input;
    } catch {}
    return null;
  };
  if (typeof globalThis.fetch === "function") {
    const origFetch = globalThis.fetch;
    globalThis.fetch = function (...a) {
      const host = hostOf(a[0]);
      if (host) net.push({ kind: "fetch", host });
      return origFetch.apply(this, a);
    };
  }
  for (const [mod, kind] of [[http, "http"], [https, "https"]]) {
    for (const name of ["request", "get"]) {
      const orig = mod[name];
      if (typeof orig !== "function") continue;
      mod[name] = function (...a) {
        const host = hostOf(a[0], typeof a[0] === "object" ? a[0] : a[1]);
        if (host) net.push({ kind, host });
        return orig.apply(this, a);
      };
    }
  }

  const dump = () => {
    if (dumping) return;
    dumping = true;
    try {
      const payload = {
        pid: process.pid,
        traceParent: TRACE_PARENT,
        workerFilepath: globalThis.__vitest_worker__?.filepath ?? null,
        reads: [...reads.values()].map((e) => ({
          path: e.path,
          ops: [...e.ops].sort(),
          sawSuccess: e.sawSuccess,
          sawEnoent: e.sawEnoent,
          existsTrue: e.existsTrue,
          existsFalse: e.existsFalse,
        })),
        created: [...created],
        children: children.map((c) => {
          const { _chunks, _bytes, _overflow, ...rest } = c;
          const out = { ...rest };
          if (out.stdoutHash === undefined)
            out.stdoutHash = _overflow ? "overflow" : hashOut(Buffer.concat(_chunks ?? []));
          return out;
        }),
        net,
      };
      const tmp = path.join(OUT, `trace-${process.pid}.json.tmp`);
      const fin = path.join(OUT, `trace-${process.pid}.json`);
      writeSync(tmp, JSON.stringify(payload));
      renameSync(tmp, fin);
    } catch {}
    dumping = false;
  };
  globalThis.__is89Tracer = { dump };
  setInterval(dump, 500).unref();
  process.on("exit", dump);
  // In child-trace mode the process is a real child program (tsx script,
  // nested vitest): keep default signal semantics so timeouts/kills behave
  // exactly as untraced. Periodic + exit dumps still capture its reads for
  // programs that exit normally; a signal-killed child may lose its trace,
  // which the runner treats as "not traced" (safe fallback).
  if (!TRACE_PARENT) {
    for (const sig of ["SIGTERM", "SIGINT"]) {
      process.on(sig, () => {
        dump();
        process.exit(0);
      });
    }
  }
}
