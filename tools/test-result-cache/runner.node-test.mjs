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
  computeGlobal,
  defaultCtx,
  envValueHash,
  normalizePath,
  probeChild,
  probeRecord,
  envKeySetHash,
  resolveNormalized,
  sha256,
  stateOfPath,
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
