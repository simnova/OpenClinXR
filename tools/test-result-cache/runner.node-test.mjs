// IS-89 runner key/probe unit tests (node:test; not part of the spine list).
// Run: mise exec -- node --test tools/test-result-cache/runner.node-test.mjs
// Named .node-test.mjs (not .test.mjs) so `vitest run tools` does not collect it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  classifyChild,
  classifyFsPath,
  classifyStackOrigin,
  compareShadow,
  computeGlobal,
  defaultCtx,
  envValueHash,
  isChildTraceClean,
  isLoopbackHost,
  isNodeishCommand,
  isUnder,
  normalizePath,
  probeChild,
  probeRecord,
  envKeySetHash,
  declaredEnvForModules,
  resolveNormalized,
  scanEnvNames,
  scriptImportGraph,
  sha256,
  stateOfPath,
  treeInputFiles,
} from "./lib.mjs";

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "is89-unit-"));
  const repo = path.join(root, "repo");
  const home = path.join(root, "home");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(path.join(root, "tmp"), { recursive: true });
  const testFile = path.join(repo, "src", "a.test.ts");
  const modFile = path.join(repo, "src", "mod.ts");
  const assetFile = path.join(repo, "src", "asset.glb");
  writeFileSync(testFile, "test body\n");
  writeFileSync(modFile, "export const x = 1;\n");
  writeFileSync(assetFile, Buffer.from([1, 2, 3, 4]));
  const ctx = defaultCtx(repo, {
    homeDir: home,
    tmpDir: path.join(root, "tmp"),
    env: { FOO: "one", PATH: process.env.PATH },
    vitestVersion: "0.0.0-unit",
    harnessDir: path.join(root, "harness"),
  });
  return { root, repo, home, testFile, modFile, assetFile, ctx };
}

function passRecord(ctx, { file = "src/a.test.ts", extraFs = [], env = { FOO: "one" } } = {}) {
  const envObj = { ...ctx.env, ...env };
  const envHashes = {};
  for (const k of Object.keys(env)) envHashes[k] = envValueHash(k, envObj);
  return {
    version: 1,
    result: "pass",
    file,
    testHash: sha256(readFileSync(path.join(ctx.repoRoot, file))),
    modules: { "src/mod.ts": stateOfPath(path.join(ctx.repoRoot, "src/mod.ts")) },
    fsInputs: [{ path: "src/asset.glb", state: stateOfPath(path.join(ctx.repoRoot, "src/asset.glb")), ops: ["readFileSync"] }, ...extraFs],
    env: envHashes,
    child: [],
    global: computeGlobal(ctx),
    uncacheable: [],
  };
}

test("hit: unchanged test, modules, asset, env and globals probe clean", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  assert.deepEqual(probeRecord(passRecord(f.ctx), f.ctx).mismatches, []);
});

test("changed asset byte is an fs-input mismatch; test and module unchanged", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const rec = passRecord(f.ctx);
  const buf = Buffer.from([1, 2, 3, 5]);
  writeFileSync(f.assetFile, buf);
  const { mismatches } = probeRecord(rec, f.ctx);
  assert.deepEqual(mismatches, ["fs-input-changed:src/asset.glb"]);
});

test("changed module is a module mismatch", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const rec = passRecord(f.ctx);
  writeFileSync(f.modFile, "export const x = 2;\n");
  assert.deepEqual(probeRecord(rec, f.ctx).mismatches, ["module-changed:src/mod.ts"]);
});

test("changed and unset env values mismatch (values hashed, never plain)", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const rec = passRecord(f.ctx);
  assert.equal(rec.env.FOO, sha256("one"));
  const changed = { ...f.ctx, env: { ...f.ctx.env, FOO: "two" } };
  assert.deepEqual(probeRecord(rec, changed).mismatches, ["env-changed:FOO"]);
  const unset = { ...f.ctx, env: { PATH: f.ctx.env.PATH } };
  assert.deepEqual(probeRecord(rec, unset).mismatches, ["env-changed:FOO"]);
  assert.equal(envValueHash("FOO", unset.env), "<unset>");
});

test("absent -> present home cache path mismatches, and back", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const cacheDir = path.join(f.home, ".openclinxr-cache", "grok-voice");
  const rec = passRecord(f.ctx, {
    extraFs: [{ path: "~/.openclinxr-cache/grok-voice", state: "absent", ops: ["existsSync"] }],
  });
  assert.deepEqual(probeRecord(rec, f.ctx).mismatches, []);
  mkdirSync(cacheDir, { recursive: true });
  assert.deepEqual(probeRecord(rec, f.ctx).mismatches, [
    "fs-input-changed:~/.openclinxr-cache/grok-voice",
  ]);
  // record the present (empty dir) state, then remove it again
  rec.fsInputs[1].state = stateOfPath(cacheDir);
  rmSync(cacheDir, { recursive: true, force: true });
  assert.deepEqual(probeRecord(rec, f.ctx).mismatches, [
    "fs-input-changed:~/.openclinxr-cache/grok-voice",
  ]);
});

test("dist presence is a global mismatch", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const rec = passRecord(f.ctx);
  const dist = path.join(f.repo, "packages", "openclinxr", "xr-dialogue", "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(path.join(dist, "actor-audio-runtime.js"), "export {};\n");
  assert.deepEqual(probeRecord(rec, f.ctx).mismatches, ["global-changed:actorAudioDist"]);
});

test("path normalization round-trips repo, home and absolute paths", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  assert.equal(normalizePath(path.join(f.repo, "a/b.ts"), f.ctx), "a/b.ts");
  assert.equal(normalizePath(f.repo, f.ctx), ".");
  assert.equal(normalizePath(path.join(f.home, ".cache/x"), f.ctx), "~/.cache/x");
  assert.equal(resolveNormalized("a/b.ts", f.ctx), path.join(f.repo, "a/b.ts"));
  assert.equal(resolveNormalized("~/.cache/x", f.ctx), path.join(f.home, ".cache/x"));
  assert.equal(resolveNormalized(".", f.ctx), f.repo);
});

test("fs classification: node_modules and test-created roots ignored, pre-existing tmp kept, /proc uncacheable", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  assert.equal(classifyFsPath(path.join(f.repo, "node_modules/vitest/x.js"), f.ctx).keep, false);
  const created = path.join(f.root, "made-by-test");
  assert.equal(classifyFsPath(path.join(created, "fixture.json"), f.ctx, { createdRoots: [created] }).keep, false);
  const preExisting = path.join(f.root, "pre-existing.json");
  assert.equal(classifyFsPath(preExisting, f.ctx, {}).keep, true);
  const proc = classifyFsPath("/proc/self/status", f.ctx, {});
  assert.equal(proc.keep, true);
  assert.match(proc.uncacheable, /^proc-read:/);
});

test("child classification: git show probeable, mise --version probeable, ffmpeg-with-file uncacheable, tmp git test-local", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const show = classifyChild({ cmd: "git", args: ["show", "abc:file.glb"], cwdAbs: f.repo }, f.ctx, {});
  assert.equal(show.kind, "git-read");
  const ver = classifyChild({ cmd: "mise", args: ["--version"], cwdAbs: f.repo }, f.ctx, {});
  assert.equal(ver.kind, "version");
  const ff = classifyChild({ cmd: "ffmpeg", args: ["-i", "x.mp3", "-"], cwdAbs: f.repo }, f.ctx, {});
  assert.equal(ff.kind, "uncacheable");
  const tmpRepo = path.join(f.ctx.tmpDir, "tmp-repo");
  const local = classifyChild({ cmd: "git", args: ["init"], cwdAbs: tmpRepo }, f.ctx, {});
  assert.equal(local.kind, "test-local");
  const shellGit = classifyChild({ shell: true, cmd: "git show HEAD:file.txt", args: [], cwdAbs: f.repo }, f.ctx, {});
  assert.equal(shellGit.kind, "git-read");
});

test("git-read probe hashes stdout and flips when history content changes", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const git = (args) =>
    execFileSync("git", args, { cwd: f.repo, env: { ...process.env, HOME: f.home }, encoding: "utf8" });
  git(["init", "-q"]);
  writeFileSync(path.join(f.repo, "data.txt"), "version-one\n");
  git(["add", "data.txt"]);
  git(["-c", "user.email=u@u", "-c", "user.name=u", "commit", "-qm", "one"]);
  const entry = { kind: "git-read", cmd: "git", args: ["show", "HEAD:data.txt"], cwd: "." };
  const first = probeChild(entry, f.ctx);
  assert.equal(first.stdoutHash, sha256("version-one\n"));
  writeFileSync(path.join(f.repo, "data.txt"), "version-two\n");
  git(["add", "data.txt"]);
  git(["-c", "user.email=u@u", "-c", "user.name=u", "commit", "-qm", "two"]);
  const second = probeChild(entry, f.ctx);
  assert.equal(second.stdoutHash, sha256("version-two\n"));
  assert.notEqual(first.stdoutHash, second.stdoutHash);
});

test("env key-set hash ignores values and vitest-internal keys, but not key presence", () => {
  assert.equal(
    envKeySetHash({ A: "1", VITEST_POOL_ID: "3", NODE_ENV: "test" }),
    envKeySetHash({ A: "2", VITEST_POOL_ID: "9", NODE_ENV: "production" }),
  );
  assert.notEqual(envKeySetHash({ A: "1" }), envKeySetHash({ A: "1", B: "2" }));
  assert.notEqual(envKeySetHash({ A: "1", B: "2" }), envKeySetHash({ A: "1" }));
});

test("stack origin classification: node internals, libraries, repo code", () => {
  const nodeStack =
    "Error: x\n    at Object.ownKeys (/repo/tools/test-result-cache/env-setup.mjs:35:29)\n" +
    "    at normalizeSpawnArguments (node:child_process:701:43)\n" +
    "    at Object.spawnSync (node:child_process:887:8)\n" +
    "    at glbBytes (/repo/packages/openclinxr/xr-pose/src/supine-support-contact.test.ts:118:19)";
  assert.equal(classifyStackOrigin(nodeStack), "node");
  const libStack =
    "Error: x\n    at Object.keys (<anonymous>)\n" +
    "    at Object.<anonymous> (/repo/node_modules/.pnpm/debug@4.4.3/node_modules/debug/src/node.js:124:30)";
  assert.equal(classifyStackOrigin(libStack), "library");
  const repoStack =
    "Error: x\n    at Object.get (/repo/tools/test-result-cache/env-setup.mjs:60:20)\n" +
    "    at Object.<anonymous> (/repo/packages/openclinxr/xr-dialogue/src/foo.ts:10:5)";
  assert.equal(classifyStackOrigin(repoStack), "repo");
  assert.equal(classifyStackOrigin(null), "unknown");
});

test("env scan: const-string and const-array loop keys resolve to literal names", () => {
  const src = [
    'const STORE_ENV_VAR = "OPENCLINXR_ASSET_STORE";',
    "export const BLEND_ENV = 'OPENCLINXR_BLEND';",
    "export function a() { return process.env[STORE_ENV_VAR] ?? process.env[BLEND_ENV]; }",
    'const KEYS = ["OPENROUTER_API_KEY", "DEEPSEEK_API_KEY"] as const;',
    "for (const key of KEYS) { delete process.env[key]; }",
    "const { EXPLICIT_ONE, OTHER: alias } = process.env;",
  ].join("\n");
  const r = scanEnvNames(src);
  assert.equal(r.dynamic, false);
  for (const n of ["OPENCLINXR_ASSET_STORE", "OPENCLINXR_BLEND", "OPENROUTER_API_KEY", "DEEPSEEK_API_KEY", "EXPLICIT_ONE", "OTHER"])
    assert.ok(r.names.has(n), n);
});

test("env scan: child-env spreads/enumerations are childEnv, in-process enumeration stays dynamic", () => {
  const spawnSrc = [
    'import { spawn } from "node:child_process";',
    "export function run() { spawn('x', [], { env: { ...process.env, A: '1' } }); }",
    "export function sanitizedEnv() { const out = {}; for (const [k, v] of Object.entries(process.env)) out[k] = v; return out; }",
    "export function use() { spawn('y', [], { env: { ...sanitizedEnv() } }); }",
    "function envOutsideHook() { const { GIT_DIR: _d, ...rest } = process.env; return rest; }",
    "export function g() { spawn('git', [], { env: { ...envOutsideHook() } }); }",
  ].join("\n");
  const child = scanEnvNames(spawnSrc);
  assert.equal(child.dynamic, false);
  assert.equal(child.childEnv, true);
  assert.ok(child.names.has("GIT_DIR"));

  const inProcess = scanEnvNames("export const keys = Object.keys(process.env);\nexport const mine = { ...process.env };\n");
  assert.equal(inProcess.dynamic, true);
});

test("env scan: imported const-string key resolves across modules", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  writeFileSync(path.join(f.repo, "src/shared.ts"), 'export const MY_ENV_VAR = "OPENCLINXR_MY_STORE";\n');
  writeFileSync(path.join(f.repo, "src/user.ts"), "import { MY_ENV_VAR } from './shared.js';\nexport const v = process.env[MY_ENV_VAR];\n");
  const alone = scanEnvNames(readFileSync(path.join(f.repo, "src/user.ts"), "utf8"));
  assert.equal(alone.dynamic, true);
  const decl = declaredEnvForModules(["src/user.ts", "src/shared.ts"], f.ctx);
  assert.equal(decl.dynamic, false);
  assert.deepEqual(decl.names, ["OPENCLINXR_MY_STORE"]);
});

test("env scan: unresolved computed key stays dynamic", () => {
  const r = scanEnvNames("export function f(name: string) { return process.env[name]; }\n");
  assert.equal(r.dynamic, true);
});

test("loopback host parsing handles bracketed IPv6 and ports", () => {
  for (const h of ["[::1]:9", "::1", "127.0.0.1:8080", "localhost:3000", "[::1]", "foo.localhost:1"]) assert.equal(isLoopbackHost(h), true, h);
  for (const h of ["example.com:443", "10.0.0.5", "2001:db8::1", ""]) assert.equal(isLoopbackHost(h), false, h);
});

test("isUnder canonicalizes the macOS /private prefix", () => {
  assert.equal(isUnder("/private/var/folders/x/y", "/var/folders/x"), true);
  assert.equal(isUnder("/var/folders/x/y", "/private/var/folders/x"), true);
  assert.equal(isUnder("/var/folders/other", "/var/folders/x"), false);
});

test("fs classification: shared tmpdir listing dropped, tmpdir file read kept", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  assert.equal(classifyFsPath(f.ctx.tmpDir, f.ctx, { ops: ["readdir"] }).keep, false);
  assert.equal(classifyFsPath(f.ctx.tmpDir, f.ctx, { ops: ["realpathSync"] }).keep, false);
  assert.equal(classifyFsPath("/private/tmp", f.ctx, { ops: ["realpathSync"] }).keep, false);
  assert.equal(classifyFsPath("/tmp", f.ctx, { ops: ["readdir"] }).keep, false);
  assert.equal(classifyFsPath(path.join(f.ctx.tmpDir, "someone-elses-file.txt"), f.ctx, { ops: ["readFileSync"] }).keep, true);
});

test("child classification: file ops under created roots test-local, outside uncacheable", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const made = path.join(f.ctx.tmpDir, "made");
  mkdirSync(made, { recursive: true });
  const opts = { createdRoots: [made] };
  assert.equal(classifyChild({ cmd: "cp", args: ["-c", path.join(made, "a"), path.join(made, "b")], cwdAbs: f.repo }, f.ctx, opts).kind, "test-local");
  assert.equal(classifyChild({ cmd: "rm", args: [path.join(made, "a")], cwdAbs: f.repo }, f.ctx, opts).kind, "test-local");
  assert.equal(classifyChild({ cmd: "chmod", args: ["u+w", path.join(made, "a")], cwdAbs: f.repo }, f.ctx, opts).kind, "test-local");
  assert.equal(classifyChild({ cmd: "cp", args: [path.join(made, "a"), path.join(f.repo, "escape.txt")], cwdAbs: f.repo }, f.ctx, opts).kind, "uncacheable");
});

test("child classification: git check-ignore needs captured stdin; tsc batch vs --api; node -e pure vs impure", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const syncCI = classifyChild({ api: "execFileSync", cmd: "git", args: ["check-ignore", "--no-index", "--stdin"], stdin: "a.dat\n", cwdAbs: f.repo }, f.ctx, {});
  assert.equal(syncCI.kind, "git-read");
  assert.equal(syncCI.stdin, "a.dat\n");
  const asyncCI = classifyChild({ api: "spawn", cmd: "git", args: ["check-ignore", "--no-index", "--stdin"], cwdAbs: f.repo }, f.ctx, {});
  assert.equal(asyncCI.kind, "uncacheable");
  const overflow = classifyChild({ api: "execFileSync", cmd: "git", args: ["check-ignore", "--stdin"], stdinOverflow: true, cwdAbs: f.repo }, f.ctx, {});
  assert.equal(overflow.kind, "uncacheable");
  assert.equal(classifyChild({ cmd: "cellix-tsc", args: ["--noEmit", "-p", "tsconfig.json"], cwdAbs: f.repo }, f.ctx, {}).kind, "tsc-project");
  assert.equal(classifyChild({ cmd: "/repo/node_modules/.pnpm/x/lib/tsc", args: ["--api", "--cwd", "."], cwdAbs: f.repo }, f.ctx, {}).kind, "uncacheable");
  assert.equal(classifyChild({ cmd: "node", args: ["-e", "process.exit(0)"], cwdAbs: f.repo }, f.ctx, {}).kind, "node-eval");
  assert.equal(classifyChild({ cmd: "node", args: ["-e", "require('node:fs').readFileSync('/etc/passwd')"], cwdAbs: f.repo }, f.ctx, {}).kind, "uncacheable");
  assert.equal(classifyChild({ cmd: "node", args: ["-e", "require('node:fs').readFileSync('/etc/passwd')"], cwdAbs: f.repo }, f.ctx, { tracedChild: true }).kind, "traced-child");
});

test("nodeish command: pnpm exec tsx/node yes, pnpm exec vitest no", () => {
  assert.equal(isNodeishCommand("pnpm", ["exec", "tsx", "script.ts"]), true);
  assert.equal(isNodeishCommand("pnpm", ["exec", "node", "script.js"]), true);
  assert.equal(isNodeishCommand("pnpm", ["exec", "vitest", "run"]), false);
  assert.equal(isNodeishCommand("node", ["-e", "1"]), true);
  assert.equal(isNodeishCommand("mongod", []), false);
});

test("node-eval probe flips between exit 0 and exit 1 scripts", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const ok = probeChild({ kind: "node-eval", cmd: "node", args: ["-e", "process.exit(0)"], cwd: "." }, f.ctx);
  const bad = probeChild({ kind: "node-eval", cmd: "node", args: ["-e", "process.exit(1)"], cwd: "." }, f.ctx);
  assert.equal(ok.status, 0);
  assert.equal(bad.status, 1);
  assert.notEqual(ok.stdoutHash, null);
});

test("git check-ignore probe replays stdin and flips when .gitignore changes", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const git = (args) =>
    execFileSync("git", args, { cwd: f.repo, env: { ...process.env, HOME: f.home }, encoding: "utf8" });
  git(["init", "-q"]);
  writeFileSync(path.join(f.repo, ".gitignore"), "ignored.dat\n");
  const entry = { kind: "git-read", cmd: "git", args: ["check-ignore", "--no-index", "--stdin"], cwd: ".", stdin: "ignored.dat\nother.dat\n" };
  const first = probeChild(entry, f.ctx);
  assert.equal(first.stdoutHash, sha256("ignored.dat\n"));
  writeFileSync(path.join(f.repo, ".gitignore"), "nothing-here\n");
  const second = probeChild(entry, f.ctx);
  assert.notEqual(first.stdoutHash, second.stdoutHash);
});

test("script import graph resolves relative imports and bails on bare specifiers", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const src = path.join(f.repo, "src");
  writeFileSync(path.join(src, "data.json"), "{}\n");
  writeFileSync(path.join(src, "b.ts"), "import './data.json' with { type: 'json' };\nexport const b = 1;\n");
  writeFileSync(path.join(src, "a.ts"), "import { b } from './b.js';\nimport { readFileSync } from 'node:fs';\nexport const a = b;\n");
  assert.deepEqual(scriptImportGraph(path.join(src, "a.ts"), f.ctx), ["src/a.ts", "src/b.ts", "src/data.json"]);
  writeFileSync(path.join(src, "c.ts"), "import pad from 'left-pad';\nexport default pad;\n");
  assert.equal(scriptImportGraph(path.join(src, "c.ts"), f.ctx), null);
});

test("child trace cleanliness recurses through traced grandchildren and fails on native ones", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const clean = new Map([
    [10, [{ cmd: "node", args: ["worker.js"], childPid: 11, api: "fork" }]],
    [11, []],
  ]);
  assert.equal(isChildTraceClean(10, clean, f.ctx, {}), true);
  const dirty = new Map([[10, [{ cmd: "mongod", args: [], childPid: 12, api: "spawn" }]]]);
  assert.equal(isChildTraceClean(10, dirty, f.ctx, {}), false);
  const tracedButDirty = new Map([
    [10, [{ cmd: "node", args: ["worker.js"], childPid: 11, api: "fork" }]],
    [11, [{ cmd: "python3", args: ["s.py"], childPid: null, api: "spawn" }]],
  ]);
  assert.equal(isChildTraceClean(10, tracedButDirty, f.ctx, {}), false);
});

test("tree input files walk source trees and skip node_modules/dist", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  mkdirSync(path.join(f.repo, "node_modules/pkg"), { recursive: true });
  writeFileSync(path.join(f.repo, "node_modules/pkg/index.ts"), "export {};\n");
  mkdirSync(path.join(f.repo, "dist"), { recursive: true });
  writeFileSync(path.join(f.repo, "dist/out.ts"), "export {};\n");
  writeFileSync(path.join(f.repo, "src/extra.json"), "{}\n");
  const files = treeInputFiles([f.repo], f.ctx);
  assert.ok(files.includes("src/mod.ts"), files.join(","));
  assert.ok(files.includes("src/extra.json"), files.join(","));
  assert.ok(!files.some((p) => p.includes("node_modules") || p.startsWith("dist/")), files.join(","));
});

test("shadow comparison: predicted hits that passed are in agreement (no violations)", () => {
  const statusByFile = new Map([
    ["src/a.test.ts", "passed"],
    ["src/b.test.ts", "passed"],
  ]);
  const r = compareShadow(["src/a.test.ts", "src/b.test.ts"], statusByFile);
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.soundnessViolations, []);
  assert.deepEqual(r.violationFiles, []);
  assert.equal(r.soundnessViolationCount, 0);
  assert.equal(r.checked, 2);
  assert.equal(r.passed, 2);
});

test("shadow comparison: a predicted hit that failed is a soundness violation", () => {
  const statusByFile = new Map([
    ["src/a.test.ts", "passed"],
    ["src/b.test.ts", "failed"],
  ]);
  const r = compareShadow(["src/a.test.ts", "src/b.test.ts"], statusByFile);
  assert.deepEqual(r.violations, [{ file: "src/b.test.ts", status: "failed" }]);
  assert.deepEqual(r.violationFiles, ["src/b.test.ts"]);
  assert.equal(r.soundnessViolationCount, 1);
  assert.equal(r.passed, 1);
});

test("shadow comparison: a predicted miss that failed is not a violation", () => {
  // src/b.test.ts was predicted as a miss (not in predictedHits); its actual
  // failure is an ordinary failure, never a soundness violation.
  const statusByFile = new Map([
    ["src/a.test.ts", "passed"],
    ["src/b.test.ts", "failed"],
  ]);
  const r = compareShadow(["src/a.test.ts"], statusByFile);
  assert.deepEqual(r.violations, []);
  assert.equal(r.soundnessViolationCount, 0);
});

test("shadow comparison: errored and missing predicted hits are violations; plain-object status works", () => {
  const errored = compareShadow(["src/a.test.ts"], { "src/a.test.ts": "errored" });
  assert.deepEqual(errored.violations, [{ file: "src/a.test.ts", status: "errored" }]);
  const missing = compareShadow(["src/a.test.ts"], new Map());
  assert.deepEqual(missing.violations, [{ file: "src/a.test.ts", status: "missing" }]);
  const noHits = compareShadow([], new Map([["src/a.test.ts", "failed"]]));
  assert.deepEqual(noHits.violations, []);
  assert.equal(noHits.checked, 0);
});
