import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AssetManifest,
  checkManifest,
  gitBlobOf,
  ingest,
  loadHistoryManifest,
  loadManifest,
  MANIFEST_REPO_PATH,
  materialize,
  materializeEntry,
  prefetchBlobs,
  prefetchHistoryBlobs,
  publishCi,
  runCheck,
  sha256Of,
  validateHistoryManifest,
  validateManifest,
  withGitignoreBlock,
  writeManifestAndIgnore,
} from "./runtime-assets.js";

const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
const git = (dir: string, args: string[]): string => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: CLEAN_ENV }).trim();

function put(dir: string, rel: string, content: string | Buffer): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

/** Fixture repo: one tracked provenance sidecar, an empty manifest, a .gitignore; a private store root. */
function fixture(): { repo: string; env: NodeJS.ProcessEnv } {
  const repo = mkdtempSync(join(tmpdir(), "runtime-assets-"));
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "t@t"]);
  git(repo, ["config", "user.name", "t"]);
  put(repo, "public/actor.provenance.json", '{"generator":"fixture"}\n');
  put(repo, "recipes/actor.recipe.json", '{"seed":7}\n');
  put(repo, MANIFEST_REPO_PATH, '{"schemaVersion":1,"entries":[]}\n');
  put(repo, ".gitignore", "node_modules\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "seed"]);
  return { repo, env: { OPENCLINXR_ASSET_STORE: mkdtempSync(join(tmpdir(), "runtime-assets-store-")) } };
}

const opts = (env: NodeJS.ProcessEnv, extra: Partial<Parameters<typeof materializeEntry>[2]> = {}) => ({
  from: "any" as const,
  force: false,
  offline: true,
  env,
  ...extra,
});

describe("runtime assets: bytes in the store, recipe and provenance in git", () => {
  it("records git's own blob id, so CI can fetch the bytes from history", () => {
    const { repo } = fixture();
    put(repo, "scratch.dat", "abc\n");
    expect(gitBlobOf(Buffer.from("abc\n"))).toBe(git(repo, ["hash-object", "scratch.dat"]));
  });

  it("ingest stores the bytes, writes the manifest and the ignore block; materialize restores them", async () => {
    const { repo, env } = fixture();
    put(repo, "public/actor.dat", Buffer.alloc(4096, 7));
    const manifest = loadManifest(repo);
    const entry = ingest(repo, manifest, "public/actor.dat", { provenance: "public/actor.provenance.json", recipe: ["recipes/actor.recipe.json"], env });
    writeManifestAndIgnore(repo, manifest);
    expect(existsSync(join(env["OPENCLINXR_ASSET_STORE"] as string, "sha256", entry.sha256, "actor.dat"))).toBe(true);
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toContain("/public/actor.dat");
    expect(runCheck(repo)).toEqual([]);

    execFileSync("rm", [join(repo, "public/actor.dat")]);
    const fromStore = await materializeEntry(repo, loadManifest(repo).entries[0]!, opts(env));
    expect(fromStore.status).toBe("from-store");
    expect(readFileSync(join(repo, "public/actor.dat")).equals(Buffer.alloc(4096, 7))).toBe(true);
    expect((await materializeEntry(repo, loadManifest(repo).entries[0]!, opts(env))).status).toBe("present");
  });

  it("falls back to the git blob, and never overwrites a locally rebuilt file unless forced", async () => {
    const { repo, env } = fixture();
    const bytes = Buffer.alloc(2048, 3);
    put(repo, "public/actor.dat", bytes);
    git(repo, ["add", "public/actor.dat"]);
    git(repo, ["commit", "-q", "-m", "tracked once"]);
    const manifest = loadManifest(repo);
    const entry = ingest(repo, manifest, "public/actor.dat", { provenance: "public/actor.provenance.json", env });
    const emptyStore = { OPENCLINXR_ASSET_STORE: mkdtempSync(join(tmpdir(), "runtime-assets-empty-")) };
    execFileSync("rm", [join(repo, "public/actor.dat")]);
    expect((await materializeEntry(repo, entry, opts(emptyStore))).status).toBe("from-git");
    expect((await materializeEntry(repo, entry, opts(emptyStore, { from: "store" }))).status).toBe("present");

    put(repo, "public/actor.dat", "rebuilt by a station\n");
    const kept = await materializeEntry(repo, entry, opts(env));
    expect(kept.status).toBe("locally-modified");
    expect(readFileSync(join(repo, "public/actor.dat"), "utf8")).toBe("rebuilt by a station\n");
    expect((await materializeEntry(repo, entry, opts(env, { force: true }))).status).toBe("from-store");
  });

  it("reports unavailable when neither the store nor git has the bytes", async () => {
    const { repo, env } = fixture();
    put(repo, "public/actor.dat", "never committed\n");
    const manifest = loadManifest(repo);
    const entry = ingest(repo, manifest, "public/actor.dat", { provenance: "public/actor.provenance.json", env: { OPENCLINXR_ASSET_STORE: mkdtempSync(join(tmpdir(), "x-")) } });
    execFileSync("rm", [join(repo, "public/actor.dat")]);
    const result = await materializeEntry(repo, entry, opts(env));
    expect(result.status).toBe("unavailable");
    expect(result.detail).toContain(entry.gitBlob);
  });

  it("rejects store bytes that do not hash to the manifest", async () => {
    const { repo, env } = fixture();
    put(repo, "public/actor.dat", "good\n");
    const manifest = loadManifest(repo);
    const entry = ingest(repo, manifest, "public/actor.dat", { provenance: "public/actor.provenance.json", env });
    const stored = join(env["OPENCLINXR_ASSET_STORE"] as string, "sha256", entry.sha256, "actor.dat");
    execFileSync("chmod", ["u+w", stored]);
    writeFileSync(stored, "evil\n");
    execFileSync("rm", [join(repo, "public/actor.dat")]);
    const result = await materializeEntry(repo, entry, opts(env, { from: "store" }));
    expect(result.status).toBe("unavailable");
    expect(existsSync(join(repo, "public/actor.dat"))).toBe(false);
  });

  it("a new path cannot be ingested without a provenance sidecar", () => {
    const { repo, env } = fixture();
    put(repo, "public/orphan.dat", "x\n");
    expect(() => ingest(repo, loadManifest(repo), "public/orphan.dat", { env })).toThrow(/--provenance/u);
  });

  it("check names every entry whose recipe or provenance is missing, untracked, or whose bytes are tracked", () => {
    const entry = {
      path: "public/a.dat",
      sha256: "a".repeat(64),
      bytes: 1,
      gitBlob: "b".repeat(40),
      provenance: "public/a.provenance.json",
      recipe: ["recipes/a.recipe.json"],
    };
    const manifest: AssetManifest = { schemaVersion: 1, entries: [entry] };
    const all = new Set(["public/a.provenance.json", "recipes/a.recipe.json"]);
    expect(checkManifest(manifest, all, new Set(["public/a.dat"]), () => true)).toEqual([]);
    expect(checkManifest(manifest, new Set(["recipes/a.recipe.json"]), new Set(["public/a.dat"]), () => true)).toEqual([
      "public/a.dat: provenance public/a.provenance.json is not tracked in git",
    ]);
    expect(checkManifest(manifest, all, new Set(["public/a.dat"]), (p) => p !== "recipes/a.recipe.json")).toEqual([
      "public/a.dat: recipe recipes/a.recipe.json does not exist",
    ]);
    const problems = checkManifest(manifest, new Set([...all, "public/a.dat"]), new Set(), () => true);
    expect(problems.map((p) => p.split(":")[1]?.trim().split(" ")[0])).toEqual(["bytes", "not"]);
  });

  it("validation refuses unsafe paths, bad hashes and a missing provenance", () => {
    const good = { path: "a/b.dat", sha256: "c".repeat(64), bytes: 3, gitBlob: "d".repeat(40), provenance: "a/b.json", recipe: [] };
    expect(validateManifest({ schemaVersion: 1, entries: [good] }).entries).toHaveLength(1);
    for (const bad of [{ path: "../x.dat" }, { sha256: "XYZ" }, { gitBlob: "1" }, { provenance: undefined }, { recipe: ["/etc/passwd"] }]) {
      expect(() => validateManifest({ schemaVersion: 1, entries: [{ ...good, ...bad }] })).toThrow(/refused/u);
    }
  });

  it("the ignore block is replaced in place, not appended twice", () => {
    const manifest: AssetManifest = { schemaVersion: 1, entries: [] };
    const once = withGitignoreBlock("node_modules\n", manifest);
    expect(withGitignoreBlock(once, manifest)).toBe(once);
  });
});

describe("asset upload to origin", () => {
  it("uploads a file two entries share once, and every blob becomes fetchable", () => {
    const { repo } = fixture();
    const origin = mkdtempSync(join(tmpdir(), "runtime-assets-origin-"));
    git(origin, ["init", "-q", "--bare"]);
    git(repo, ["remote", "add", "origin", origin]);
    const entries = [["public/a.bin", "same"], ["public/b.bin", "same"], ["public/c.bin", "other"]].map(([path = "", text = ""]) => {
      put(repo, path, text);
      return { path, sha256: "0".repeat(64), bytes: text.length, gitBlob: gitBlobOf(Buffer.from(text)), provenance: "public/actor.provenance.json", recipe: [] };
    });
    publishCi(repo, { schemaVersion: 1, entries }, entries.map((entry) => entry.path));
    const uploaded = git(origin, ["for-each-ref", "--format=%(objectname)"]).split("\n").sort();
    expect(uploaded).toEqual([...new Set(entries.map((entry) => entry.gitBlob))].sort());
  });
});

describe("asset fetch from origin", () => {
  /** A partial clone missing one blob, whose origin hangs for its first `stalls` connections. */
  function stallingClone(stalls: number): { clone: string; blob: string; connections: () => number } {
    const { repo } = fixture();
    const bytes = Buffer.alloc(4096, 5);
    put(repo, "public/remote.dat", bytes);
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "remote"]);
    git(repo, ["config", "uploadpack.allowFilter", "true"]);
    git(repo, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
    const dir = mkdtempSync(join(tmpdir(), "runtime-assets-clone-"));
    const clone = join(dir, "clone");
    git(dir, ["clone", "-q", "--no-checkout", "--filter=blob:none", `file://${repo}`, clone]);
    const log = join(dir, "connections");
    const server = join(dir, "server.sh");
    writeFileSync(server, `#!/bin/sh\necho x >> '${log}'\n[ "$(wc -l < '${log}')" -gt ${stalls} ] || exec sleep 20\nexec git-upload-pack "$@"\n`, { mode: 0o755 });
    git(clone, ["config", "remote.origin.uploadpack", server]);
    return { clone, blob: gitBlobOf(bytes), connections: () => readFileSync(log, "utf8").trim().split("\n").length };
  }
  const isLocal = (clone: string, blob: string): boolean =>
    git(clone, ["cat-file", "--batch-check=%(objectname)", "--batch-all-objects"]).split("\n").includes(blob);

  it("stops a stalled fetch and gets the blob on the next attempt", () => {
    const { clone, blob, connections } = stallingClone(1);
    expect(isLocal(clone, blob)).toBe(false);
    prefetchBlobs(clone, [blob], { timeoutMs: 3000 });
    expect(isLocal(clone, blob)).toBe(true);
    expect(connections()).toBe(2);
  });

  it("gives up with a clear error when every attempt stalls", () => {
    const { clone, blob, connections } = stallingClone(99);
    expect(() => prefetchBlobs(clone, [blob], { timeoutMs: 1000 })).toThrow(/stalled 3 times/u);
    expect(connections()).toBe(3);
  });

  it("offline restores a blob the partial clone already holds and skips one it does not", async () => {
    const { clone, blob } = stallingClone(0);
    const entry = { path: "public/remote.dat", sha256: sha256Of(Buffer.alloc(4096, 5)), bytes: 4096, gitBlob: blob, provenance: "p", recipe: [] };
    const held = stallingClone(0);
    prefetchBlobs(held.clone, [held.blob], { timeoutMs: 20_000 });
    const noStore = { OPENCLINXR_ASSET_STORE: mkdtempSync(join(tmpdir(), "runtime-assets-store-")) };
    expect((await materializeEntry(clone, entry, opts(noStore))).status).toBe("unavailable");
    const copy = join(dirname(held.clone), "copy");
    execFileSync("cp", ["-R", held.clone, copy]);
    expect((await materializeEntry(copy, entry, opts(noStore))).status).toBe("from-git");
  });

  it("does not contact origin for bytes the store already has", async () => {
    const { clone, blob, connections } = stallingClone(0);
    const bytes = Buffer.alloc(4096, 5);
    const entry = { path: "public/remote.dat", sha256: sha256Of(bytes), bytes: 4096, gitBlob: blob, provenance: "p", recipe: [] };
    const store = mkdtempSync(join(tmpdir(), "runtime-assets-store-"));
    put(store, `sha256/${entry.sha256}/remote.dat`, bytes);
    const done = await materialize(clone, { schemaVersion: 1, entries: [entry] }, opts({ OPENCLINXR_ASSET_STORE: store }, { offline: false }));
    expect(done.map((r) => r.status)).toEqual(["from-store"]);
    expect(connections).toThrow(/ENOENT/u);
  });
});

describe("history prefetch (IS-83): historical test blobs local before timed tests", () => {
  it("prefetch verifies a present blob against rev-parse and sha256, and refuses a wrong pin", () => {
    const { repo } = fixture();
    const bytes = Buffer.alloc(4096, 9);
    put(repo, "public/historical.dat", bytes);
    git(repo, ["add", "public/historical.dat"]);
    git(repo, ["commit", "-q", "-m", "historical"]);
    const entry = {
      ref: git(repo, ["rev-parse", "HEAD"]),
      path: "public/historical.dat",
      gitBlob: gitBlobOf(bytes),
      sha256: sha256Of(bytes),
      bytes: bytes.length,
      consumer: "public/actor.provenance.json",
    };
    expect(prefetchHistoryBlobs(repo, { schemaVersion: 1, entries: [entry] }, { offline: true })).toEqual([entry]);
    expect(() => prefetchHistoryBlobs(repo, { schemaVersion: 1, entries: [{ ...entry, sha256: "0".repeat(64) }] }, { offline: true })).toThrow(/does not hash/u);
    expect(() => prefetchHistoryBlobs(repo, { schemaVersion: 1, entries: [{ ...entry, gitBlob: "0".repeat(40) }] }, { offline: true })).toThrow(/resolves/u);
  });

  it("history validation refuses bad refs, hashes, paths and duplicates", () => {
    const good = { ref: "1439e023f", path: "a/b.glb", gitBlob: "d".repeat(40), sha256: "c".repeat(64), bytes: 3, consumer: "a/b.test.ts" };
    expect(validateHistoryManifest({ schemaVersion: 1, entries: [good] }).entries).toHaveLength(1);
    for (const bad of [
      { ...good, ref: "main" },
      { ...good, ref: "XYZ" },
      { ...good, sha256: "XYZ" },
      { ...good, gitBlob: "1" },
      { ...good, path: "../x" },
      { ...good, consumer: "../x" },
    ]) {
      expect(() => validateHistoryManifest({ schemaVersion: 1, entries: [bad] })).toThrow(/refused/u);
    }
    expect(() => validateHistoryManifest({ schemaVersion: 1, entries: [good, good] })).toThrow(/duplicate/u);
    expect(() => validateHistoryManifest({ schemaVersion: 1, entries: [] })).toThrow(/refused/u);
  });
});

describe("the shipped manifest", () => {
  it("every entry names a tracked recipe/provenance file that exists, and its bytes are not tracked", () => {
    const repo = git(dirname(new URL(import.meta.url).pathname), ["rev-parse", "--show-toplevel"]);
    expect(runCheck(repo)).toEqual([]);
  });

  it("every history entry's gitBlob is what its ref:path resolves to (trees only, no blob fetch)", () => {
    const repo = git(dirname(new URL(import.meta.url).pathname), ["rev-parse", "--show-toplevel"]);
    for (const e of loadHistoryManifest(repo).entries) {
      expect(git(repo, ["rev-parse", `${e.ref}:${e.path}`]), `${e.ref}:${e.path} consumer=${e.consumer}`).toBe(e.gitBlob);
    }
  });
});
