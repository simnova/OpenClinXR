/**
 * Large generated assets live in the local content store, not in git (operator 2026-12-16:
 * "large assets should be stored in asset store").
 *
 * Git keeps, per asset: the manifest entry below (path, sha256, bytes, git blob id), the
 * provenance sidecar and the recipe files that regenerate it. Only the bytes move.
 *
 * Store layout reuses the content-store reader from 0cbf775dd (`resolve-store-ref.ts`):
 * `<store>/sha256/<sha256>/<basename>`, read through `readStoreRefBytes`, which re-hashes.
 * `<store>` is OPENCLINXR_ASSET_STORE or /Volumes/files/openclinxr-assets/store.
 *
 * Byte sources, in order:
 *   1. the store (local machines);
 *   2. the git blob whose id the manifest records. Every asset moved out of the tree on
 *      2026-12-16 is still in history, so a partial clone (CI) fetches it by id. A new
 *      asset becomes fetchable this way after `publish-ci` pushes a ref to its blob.
 * Every byte source is verified against the manifest sha256 before it is written.
 *
 * CLI:
 *   materialize [--from store|git|any] [--strict] [--force] [--offline]
 *   ingest <path>... [--provenance <tracked file>] [--recipe <tracked file>]...
 *   check
 *   publish-ci <path>...
 *   stage-store <dir>
 *     Copy every manifest file into <dir> in store CAS layout, sha256-verified, so CI can
 *     cache that one directory and a later run materializes from it with --from any: a
 *     file whose bytes do not hash to its CAS name is refused by the store reader and
 *     the git copy is fetched instead, so a partly wrong cache is repaired, never used.
 *   stage-history <dir>
 *     Write each historical blob to <dir>/<gitBlob>, sha256-verified, for the CI cache.
 *     prefetch-history seeds missing blobs from OPENCLINXR_HISTORY_CACHE_DIR the same way.
 *   prefetch-history
 *     Batch-fetch (one git fetch, into the object store only) the historical
 *     blobs listed in test-history-blobs.json and verify each against its
 *     pinned sha256. CI runs this before `pnpm spine` so a blob:none clone's
 *     lazy promisor fetch never happens inside a timed test (IS-83).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { readStoreRefBytes } from "../evidence/asset-store/resolve-store-ref.js";

export const MANIFEST_REPO_PATH = "tools/openclinxr/asset-store/runtime-assets.json";
export const HISTORY_MANIFEST_REPO_PATH = "tools/openclinxr/asset-store/test-history-blobs.json";
export const DEFAULT_STORE = "/Volumes/files/openclinxr-assets/store";
export const CAS_SUBDIR = "sha256";
export const GITIGNORE_BEGIN = `# >>> asset-store: generated from ${MANIFEST_REPO_PATH}; edit with pnpm assets:ingest >>>`;
export const GITIGNORE_END = "# <<< asset-store <<<";
export const ASSET_REF_PREFIX = "refs/openclinxr-assets/";

export interface AssetEntry {
  path: string;
  sha256: string;
  bytes: number;
  /** git blob id of the bytes (sha1 of "blob <n>\0" + bytes); the CI download key. */
  gitBlob: string;
  /** Tracked provenance sidecar that records how the bytes were made. */
  provenance: string;
  /** Tracked recipe files (station configs, generator scripts) that regenerate the bytes. */
  recipe: string[];
}

export interface AssetManifest {
  schemaVersion: 1;
  entries: AssetEntry[];
}

const HEX64 = /^[0-9a-f]{64}$/u;
const HEX40 = /^[0-9a-f]{40}$/u;
const SAFE_PATH = /^[A-Za-z0-9._][A-Za-z0-9._\-/]*$/u;
const SAFE_BASENAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

function refuse(why: string): never {
  throw new Error(`runtime-assets: refused — ${why}.`);
}

function safeRepoPath(p: unknown, what: string): string {
  if (typeof p !== "string" || !SAFE_PATH.test(p) || p.split("/").some((s) => s === "" || s === "." || s === "..")) {
    refuse(`unsafe ${what} ${String(p)}`);
  }
  return p;
}

export function validateManifest(raw: unknown): AssetManifest {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) refuse("manifest is not an object");
  const m = raw as Record<string, unknown>;
  if (m["schemaVersion"] !== 1) refuse("want schemaVersion 1");
  if (!Array.isArray(m["entries"])) refuse("entries is not an array");
  const seen = new Set<string>();
  const entries = (m["entries"] as unknown[]).map((e): AssetEntry => {
    if (e === null || typeof e !== "object" || Array.isArray(e)) refuse("entry is not an object");
    const r = e as Record<string, unknown>;
    const p = safeRepoPath(r["path"], "path");
    if (!SAFE_BASENAME.test(path.posix.basename(p))) refuse(`unsafe basename in ${p}`);
    if (seen.has(p)) refuse(`duplicate path ${p}`);
    seen.add(p);
    if (typeof r["sha256"] !== "string" || !HEX64.test(r["sha256"])) refuse(`bad sha256 for ${p}`);
    if (typeof r["gitBlob"] !== "string" || !HEX40.test(r["gitBlob"])) refuse(`bad gitBlob for ${p}`);
    if (typeof r["bytes"] !== "number" || !Number.isInteger(r["bytes"]) || r["bytes"] <= 0) refuse(`bad bytes for ${p}`);
    const provenance = safeRepoPath(r["provenance"], `provenance for ${p}`);
    if (!Array.isArray(r["recipe"])) refuse(`recipe for ${p} is not an array`);
    const recipe = (r["recipe"] as unknown[]).map((x) => safeRepoPath(x, `recipe for ${p}`));
    return { path: p, sha256: r["sha256"], bytes: r["bytes"], gitBlob: r["gitBlob"], provenance, recipe };
  });
  return { schemaVersion: 1, entries };
}

export function loadManifest(repo: string): AssetManifest {
  return validateManifest(JSON.parse(readFileSync(path.join(repo, MANIFEST_REPO_PATH), "utf8")));
}

export interface HistoryBlobEntry {
  /** Short or full commit sha naming the revision the consumer test reads. */
  ref: string;
  /** Repo path at `ref`. */
  path: string;
  /** Git blob id at `ref:path`; the CI batch-fetch key. */
  gitBlob: string;
  /** sha256 of the blob bytes; the consumer test pins the same value. */
  sha256: string;
  bytes: number;
  /** Tracked test file that reads these bytes via `git show <ref>:<path>`. */
  consumer: string;
}

export interface HistoryManifest {
  schemaVersion: 1;
  entries: HistoryBlobEntry[];
}

const HISTORY_REF = /^[0-9a-f]{7,40}$/u;

export function validateHistoryManifest(raw: unknown): HistoryManifest {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) refuse("history manifest is not an object");
  const m = raw as Record<string, unknown>;
  if (m["schemaVersion"] !== 1) refuse("history manifest schemaVersion 1");
  if (!Array.isArray(m["entries"]) || m["entries"].length === 0) refuse("history manifest entries is not a non-empty array");
  const seen = new Set<string>();
  const entries = (m["entries"] as unknown[]).map((e): HistoryBlobEntry => {
    if (e === null || typeof e !== "object" || Array.isArray(e)) refuse("history entry is not an object");
    const r = e as Record<string, unknown>;
    if (typeof r["ref"] !== "string" || !HISTORY_REF.test(r["ref"])) refuse(`bad ref for history entry ${String(r["ref"])}`);
    const p = safeRepoPath(r["path"], "history entry path");
    const key = `${r["ref"]}:${p}`;
    if (seen.has(key)) refuse(`duplicate history entry ${key}`);
    seen.add(key);
    if (typeof r["gitBlob"] !== "string" || !HEX40.test(r["gitBlob"])) refuse(`bad gitBlob for ${key}`);
    if (typeof r["sha256"] !== "string" || !HEX64.test(r["sha256"])) refuse(`bad sha256 for ${key}`);
    if (typeof r["bytes"] !== "number" || !Number.isInteger(r["bytes"]) || r["bytes"] <= 0) refuse(`bad bytes for ${key}`);
    const consumer = safeRepoPath(r["consumer"], `consumer for ${key}`);
    return { ref: r["ref"], path: p, gitBlob: r["gitBlob"], sha256: r["sha256"], bytes: r["bytes"], consumer };
  });
  return { schemaVersion: 1, entries };
}

export function loadHistoryManifest(repo: string): HistoryManifest {
  return validateHistoryManifest(JSON.parse(readFileSync(path.join(repo, HISTORY_MANIFEST_REPO_PATH), "utf8")));
}

/** One key per line, so a sha256 never shares a line with a .glb path (thinning pin rule). */
export function serializeManifest(manifest: AssetManifest): string {
  const entries = [...manifest.entries].sort((a, b) => a.path.localeCompare(b.path));
  return `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`;
}

export function storeRoot(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env["OPENCLINXR_ASSET_STORE"];
  return fromEnv?.trim() ? fromEnv : DEFAULT_STORE;
}

export function casRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(storeRoot(env), CAS_SUBDIR);
}

export function storeRefOf(entry: Pick<AssetEntry, "sha256" | "path">): string {
  return `store:${entry.sha256}/${path.posix.basename(entry.path)}`;
}

export function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function gitBlobOf(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** `repo` names the repository, so drop the GIT_DIR and index a git hook exports for another one. */
function envOutsideHook(): NodeJS.ProcessEnv {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, GIT_PREFIX: _prefix, ...rest } = process.env;
  return rest;
}

function git(repo: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string | Buffer; timeoutMs?: number } = {}): Buffer {
  return execFileSync("git", args, {
    cwd: repo,
    maxBuffer: 1 << 30,
    ...(opts.timeoutMs === undefined ? {} : { timeout: opts.timeoutMs, killSignal: "SIGKILL" as const }),
    stdio: ["pipe", "pipe", "pipe"],
    ...(opts.input === undefined ? {} : { input: opts.input }),
    env: { ...envOutsideHook(), ...opts.env },
  });
}

/**
 * Copy-on-write where the filesystem allows it: worktrees and the store share one APFS volume,
 * so a clone costs no space. libuv returns ENOSYS for COPYFILE_FICLONE_FORCE on this Mac
 * (measured 2026-12-16), so darwin uses `cp -c` (clonefile). Never a hardlink or symlink: a
 * station that rewrites the materialized file in place would then rewrite the store.
 */
function cloneFile(from: string, to: string): void {
  if (process.platform === "darwin") {
    try {
      execFileSync("cp", ["-c", from, to], { stdio: "ignore" });
      return;
    } catch {
      // different volume or no clone support: byte copy below
    }
  }
  copyFileSync(from, to, constants.COPYFILE_FICLONE);
}

/** Write via temp + rename. */
function placeFile(dest: string, bytes: Buffer | null, cloneFrom: string | null): void {
  mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.materialize-${process.pid}`;
  if (cloneFrom) cloneFile(cloneFrom, tmp);
  else if (bytes) writeFileSync(tmp, bytes);
  chmodSync(tmp, 0o644);
  renameSync(tmp, dest);
}

export type MaterializeStatus = "present" | "from-store" | "from-git" | "locally-modified" | "unavailable";

export interface MaterializeResult {
  path: string;
  status: MaterializeStatus;
  detail?: string;
}

export interface MaterializeOptions {
  from: "store" | "git" | "any";
  force: boolean;
  /** Never trigger a partial-clone network fetch (postinstall). */
  offline: boolean;
  env?: NodeJS.ProcessEnv;
}

async function bytesFromStore(entry: AssetEntry, env: NodeJS.ProcessEnv): Promise<{ bytes: Buffer; file: string } | string> {
  try {
    const got = await readStoreRefBytes(storeRefOf(entry), { storeRoot: casRoot(env) });
    return { bytes: got.bytes, file: got.filesystemPath };
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * A partial clone fetches a missing blob from origin on read; git 2.44 ignores GIT_NO_LAZY_FETCH.
 * `git clone --filter` marks the remote as a promisor; older git set extensions.partialClone instead.
 */
function isPartialClone(repo: string): boolean {
  try {
    return git(repo, ["config", "--get-regexp", String.raw`^(extensions\.partialclone|remote\..*\.promisor)$`])
      .toString("utf8")
      .split("\n")
      .some((line) => line !== "" && !line.endsWith(" false"));
  } catch {
    return false;
  }
}

const objectLists = new Map<string, Set<string>>();
/** Objects this clone held when first asked; listing them never triggers a fetch. */
function localObjects(repo: string): Set<string> {
  let list = objectLists.get(repo);
  if (!list) {
    list = new Set(git(repo, ["cat-file", "--batch-check=%(objectname)", "--batch-all-objects"]).toString("utf8").split("\n"));
    objectLists.set(repo, list);
  }
  return list;
}

function bytesFromGit(repo: string, entry: AssetEntry, offline: boolean): Buffer | string {
  if (offline && isPartialClone(repo) && !localObjects(repo).has(entry.gitBlob)) return `git blob ${entry.gitBlob} skipped: partial clone and --offline`;
  try {
    return git(repo, [...STALL_LIMIT, "cat-file", "blob", entry.gitBlob], { env: offline ? { GIT_NO_LAZY_FETCH: "1" } : {} });
  } catch {
    return `git blob ${entry.gitBlob} is not ${offline ? "in the local object store" : "fetchable from origin"}`;
  }
}

export async function materializeEntry(repo: string, entry: AssetEntry, opts: MaterializeOptions): Promise<MaterializeResult> {
  const env = opts.env ?? process.env;
  const dest = path.join(repo, entry.path);
  if (existsSync(dest)) {
    const have = readFileSync(dest);
    if (have.length === entry.bytes && sha256Of(have) === entry.sha256) return { path: entry.path, status: "present" };
    if (!opts.force) {
      return {
        path: entry.path,
        status: "locally-modified",
        detail: "differs from the manifest; `pnpm assets:ingest` records it, --force discards it",
      };
    }
  }
  const reasons: string[] = [];
  if (opts.from !== "git") {
    const got = await bytesFromStore(entry, env);
    if (typeof got !== "string") {
      if (got.bytes.length !== entry.bytes) refuse(`${entry.path}: store copy is ${got.bytes.length} bytes, manifest says ${entry.bytes}`);
      placeFile(dest, null, got.file);
      return { path: entry.path, status: "from-store" };
    }
    reasons.push(got);
  }
  if (opts.from !== "store") {
    const got = bytesFromGit(repo, entry, opts.offline);
    if (typeof got !== "string") {
      if (got.length !== entry.bytes || sha256Of(got) !== entry.sha256) refuse(`${entry.path}: git blob ${entry.gitBlob} does not hash to the manifest sha256`);
      placeFile(dest, got, null);
      return { path: entry.path, status: "from-git" };
    }
    reasons.push(got);
  }
  return { path: entry.path, status: "unavailable", detail: reasons.join("; ") };
}

/** git drops a transfer slower than 1 kB/s for 60 s instead of waiting on it for ever. */
const STALL_LIMIT = ["-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=60"];
const FETCH_ATTEMPTS = 3;
/** Blobs per request: a retry repeats one batch, not the whole 2.8 GB set. */
const FETCH_BATCH = 16;
const FETCH_TIMEOUT_MS = 6 * 60_000;

/** One request. A stall is stopped and tried again; true when it ended without a stall. */
function fetchBatch(repo: string, oids: string[], timeoutMs: number): boolean {
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt += 1) {
    try {
      git(
        repo,
        [...STALL_LIMIT, "-c", "fetch.negotiationAlgorithm=noop", "fetch", "origin", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin"],
        { input: `${oids.join("\n")}\n`, timeoutMs },
      );
      return true;
    } catch (error) {
      const failure = error as { code?: string; stderr?: Buffer };
      const stalled = failure.code === "ETIMEDOUT" || /too slow|timed out/i.test(failure.stderr?.toString("utf8") ?? "");
      process.stderr.write(`asset fetch attempt ${attempt} of ${FETCH_ATTEMPTS} ${stalled ? "stalled" : "failed"} (${oids.length} blobs)\n`);
      if (!stalled) return true;
    }
  }
  return false;
}

/**
 * Batched partial-clone fetches for the blobs not already local, the same request git's lazy
 * fetch sends one object at a time. Throws when a batch stalls on every attempt, because the
 * per-object fetch would stall once per blob; after any other failure the per-object fetch in
 * bytesFromGit is left to try.
 */
export function prefetchBlobs(repo: string, oids: string[], opts: { timeoutMs?: number } = {}): void {
  if (oids.length === 0 || !isPartialClone(repo)) return;
  const local = localObjects(repo);
  const missing = oids.filter((oid) => !local.has(oid));
  for (let i = 0; i < missing.length; i += FETCH_BATCH) {
    if (!fetchBatch(repo, missing.slice(i, i + FETCH_BATCH), opts.timeoutMs ?? FETCH_TIMEOUT_MS)) {
      refuse(`asset fetch from origin stalled ${FETCH_ATTEMPTS} times`);
    }
  }
}

/**
 * Seed missing historical blobs from plain cached files (`<cacheDir>/<gitBlob>`), CI's
 * history cache. Bytes are used only when they hash to the manifest sha256 and
 * `hash-object -w` returns the manifest gitBlob; anything else is ignored here and
 * the origin fetch below repairs it. Never writes unverified bytes.
 */
function seedHistoryBlobs(repo: string, manifest: HistoryManifest, cacheDir: string): void {
  const local = localObjects(repo);
  for (const entry of manifest.entries) {
    if (local.has(entry.gitBlob)) continue;
    const file = path.join(cacheDir, entry.gitBlob);
    if (!existsSync(file)) continue;
    const bytes = readFileSync(file);
    if (bytes.length !== entry.bytes || sha256Of(bytes) !== entry.sha256) {
      process.stderr.write(`history cache file ${file} does not hash to the manifest sha256; ignoring it\n`);
      continue;
    }
    let oid: string;
    try {
      oid = git(repo, ["hash-object", "-w", "--stdin"], { input: bytes }).toString("utf8").trim();
    } catch {
      continue;
    }
    if (oid !== entry.gitBlob) process.stderr.write(`history cache file ${file} hashes to git blob ${oid}, manifest says ${entry.gitBlob}; ignoring it\n`);
  }
}

/**
 * IS-83: make every historical test blob a local object before any timed test
 * runs. In CI's blob:none clone none of these blobs is present (checkout
 * fetches trees/commits only; materialize fetches current manifest blobs
 * only), so `git show <ref>:<path>` inside a test lazily fetches each
 * 11-40 MB blob over the network, one synchronous fetch at a time - the
 * 30 s testTimeout failure. One batched fetch here (the same request shape
 * as materialize's prefetch) moves that cost to an untimed CI step; every
 * blob is then sha256-verified and checked against `rev-parse <ref>:<path>`
 * (trees are local in a blob:none clone), so a missing or stripped blob
 * fails this step fast instead of timing out or silently reading earlier
 * bytes. Writes no working-tree file: the consumer reads by ref:path.
 * Blob bytes already seeded from the CI history cache are verified the same
 * way; only still-missing blobs fetch.
 */
export function prefetchHistoryBlobs(repo: string, manifest: HistoryManifest, opts: { offline?: boolean; cacheDir?: string } = {}): HistoryBlobEntry[] {
  if (opts.cacheDir) seedHistoryBlobs(repo, manifest, opts.cacheDir);
  if (!opts.offline) prefetchBlobs(repo, manifest.entries.map((e) => e.gitBlob));
  for (const entry of manifest.entries) {
    let resolved: string;
    try {
      resolved = git(repo, ["rev-parse", `${entry.ref}:${entry.path}`]).toString("utf8").trim();
    } catch {
      return refuse(`history blob ${entry.ref}:${entry.path} does not resolve in this clone (full-history trees required; CI uses fetch-depth: 0)`);
    }
    if (resolved !== entry.gitBlob) refuse(`history manifest gitBlob for ${entry.ref}:${entry.path} is ${entry.gitBlob}, this clone resolves ${resolved}`);
    let bytes: Buffer;
    try {
      bytes = git(repo, [...STALL_LIMIT, "cat-file", "blob", entry.gitBlob], { env: opts.offline ? { GIT_NO_LAZY_FETCH: "1" } : {} });
    } catch {
      return refuse(`history blob ${entry.gitBlob} (${entry.ref}:${entry.path}, consumer ${entry.consumer}) is not present and could not be fetched; run assets:prefetch-history on a clone with network and origin`);
    }
    if (bytes.length !== entry.bytes || sha256Of(bytes) !== entry.sha256) {
      refuse(`history blob ${entry.gitBlob} (${entry.ref}:${entry.path}) does not hash to the history manifest sha256 ${entry.sha256}`);
    }
  }
  return manifest.entries;
}

/** Write each historical blob to `<cacheDir>/<gitBlob>` for the CI cache; refuses unverified bytes. */
export function stageHistoryBlobs(repo: string, manifest: HistoryManifest, cacheDir: string): number {
  mkdirSync(cacheDir, { recursive: true });
  for (const entry of manifest.entries) {
    let bytes: Buffer;
    try {
      bytes = git(repo, ["cat-file", "blob", entry.gitBlob]);
    } catch {
      return refuse(`history blob ${entry.gitBlob} (${entry.ref}:${entry.path}) is not local; run prefetch-history first`);
    }
    if (bytes.length !== entry.bytes || sha256Of(bytes) !== entry.sha256) {
      return refuse(`history blob ${entry.gitBlob} (${entry.ref}:${entry.path}) does not hash to the history manifest sha256 ${entry.sha256}`);
    }
    placeFile(path.join(cacheDir, entry.gitBlob), bytes, null);
  }
  return manifest.entries.length;
}

export async function materialize(repo: string, manifest: AssetManifest, opts: MaterializeOptions): Promise<MaterializeResult[]> {
  if (opts.from !== "store" && !opts.offline) {
    const inStore = (e: AssetEntry): boolean =>
      opts.from === "any" && existsSync(path.join(casRoot(opts.env ?? process.env), e.sha256, path.basename(e.path)));
    prefetchBlobs(repo, manifest.entries.filter((e) => !existsSync(path.join(repo, e.path)) && !inStore(e)).map((e) => e.gitBlob));
  }
  const out: MaterializeResult[] = [];
  for (const entry of manifest.entries) out.push(await materializeEntry(repo, entry, opts));
  return out;
}

/** Copy bytes into the store (read-only), keyed by sha256. Idempotent. */
export function putInStore(file: string, sha256: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = path.basename(file);
  if (!SAFE_BASENAME.test(base)) refuse(`unsafe basename ${base}`);
  const dest = path.join(casRoot(env), sha256, base);
  if (existsSync(dest)) {
    if (sha256Of(readFileSync(dest)) !== sha256) refuse(`store copy ${dest} is corrupt`);
    return dest;
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.ingest-${process.pid}`;
  cloneFile(file, tmp);
  if (sha256Of(readFileSync(tmp)) !== sha256) refuse(`${file} changed while it was copied into the store`);
  chmodSync(tmp, 0o444);
  renameSync(tmp, dest);
  return dest;
}

/**
 * Copy every manifest file into a staging store under `storeDir` (CAS layout) for the
 * CI cache. Each file must already match its manifest sha256; anything else is refused,
 * so the cache never holds bytes the next run would have to guess at.
 */
export function stageStore(repo: string, manifest: AssetManifest, storeDir: string): number {
  const env: NodeJS.ProcessEnv = { ...process.env, OPENCLINXR_ASSET_STORE: storeDir };
  for (const entry of manifest.entries) {
    const file = path.join(repo, entry.path);
    if (!existsSync(file)) refuse(`cannot stage ${entry.path}: missing; run materialize first`);
    if (sha256Of(readFileSync(file)) !== entry.sha256) refuse(`cannot stage ${entry.path}: bytes do not hash to the manifest sha256`);
    // A restored CI cache may hold a corrupt copy under this name; drop it so the
    // verified file below replaces it instead of the store reader refusing forever.
    const staged = path.join(casRoot(env), entry.sha256, path.basename(entry.path));
    if (existsSync(staged) && sha256Of(readFileSync(staged)) !== entry.sha256) unlinkSync(staged);
    putInStore(file, entry.sha256, env);
  }
  return manifest.entries.length;
}

export interface IngestOptions {
  provenance?: string;
  recipe?: string[];
  env?: NodeJS.ProcessEnv;
}

/** Record the bytes now at `repoPath` in the store and the manifest. New paths need --provenance. */
export function ingest(repo: string, manifest: AssetManifest, repoPath: string, opts: IngestOptions = {}): AssetEntry {
  safeRepoPath(repoPath, "path");
  const bytes = readFileSync(path.join(repo, repoPath));
  const sha256 = sha256Of(bytes);
  putInStore(path.join(repo, repoPath), sha256, opts.env);
  const existing = manifest.entries.find((e) => e.path === repoPath);
  const provenance = opts.provenance ?? existing?.provenance;
  if (!provenance) refuse(`${repoPath} is new to the store; pass --provenance <tracked sidecar>`);
  const entry: AssetEntry = {
    path: repoPath,
    sha256,
    bytes: bytes.length,
    gitBlob: gitBlobOf(bytes),
    provenance,
    recipe: opts.recipe && opts.recipe.length > 0 ? opts.recipe : (existing?.recipe ?? []),
  };
  if (existing) Object.assign(existing, entry);
  else manifest.entries.push(entry);
  return entry;
}

export function renderGitignoreBlock(manifest: AssetManifest): string {
  const lines = [...manifest.entries].map((e) => `/${e.path}`).sort((a, b) => Number(a > b) - Number(a < b));
  return [GITIGNORE_BEGIN, ...lines, GITIGNORE_END].join("\n");
}

export function withGitignoreBlock(gitignore: string, manifest: AssetManifest): string {
  const block = renderGitignoreBlock(manifest);
  const start = gitignore.indexOf(GITIGNORE_BEGIN);
  const end = gitignore.indexOf(GITIGNORE_END);
  if (start >= 0 && end > start) return `${gitignore.slice(0, start)}${block}${gitignore.slice(end + GITIGNORE_END.length)}`;
  return `${gitignore.replace(/\n*$/u, "\n\n")}${block}\n`;
}

export function writeManifestAndIgnore(repo: string, manifest: AssetManifest): void {
  writeFileSync(path.join(repo, MANIFEST_REPO_PATH), serializeManifest(manifest));
  const ignoreFile = path.join(repo, ".gitignore");
  writeFileSync(ignoreFile, withGitignoreBlock(readFileSync(ignoreFile, "utf8"), manifest));
}

/**
 * Operator 2026-12-16: every stored asset keeps its recipe and provenance in git.
 * Pure: `tracked` is `git ls-files`, `ignored` is the set of manifest paths git ignores.
 */
export function checkManifest(
  manifest: AssetManifest,
  tracked: Set<string>,
  ignored: Set<string>,
  exists: (repoPath: string) => boolean,
): string[] {
  const problems: string[] = [];
  for (const e of manifest.entries) {
    for (const [role, file] of [["provenance", e.provenance], ...e.recipe.map((r) => ["recipe", r] as const)] as const) {
      if (!tracked.has(file)) problems.push(`${e.path}: ${role} ${file} is not tracked in git`);
      else if (!exists(file)) problems.push(`${e.path}: ${role} ${file} does not exist`);
    }
    if (tracked.has(e.path)) problems.push(`${e.path}: bytes are tracked in git; the store holds them (git rm --cached)`);
    if (!ignored.has(e.path)) problems.push(`${e.path}: not gitignored; run pnpm assets:ingest to regenerate the .gitignore block`);
  }
  return problems;
}

export function runCheck(repo: string): string[] {
  const manifest = loadManifest(repo);
  const tracked = new Set(git(repo, ["ls-files"]).toString("utf8").split("\n").filter(Boolean));
  const input = manifest.entries.map((e) => e.path).join("\n");
  let ignoredText = "";
  try {
    ignoredText = git(repo, ["check-ignore", "--no-index", "--stdin"], { input: `${input}\n` }).toString("utf8");
  } catch (error) {
    // exit 1 = none ignored
    ignoredText = (error as { stdout?: Buffer }).stdout?.toString("utf8") ?? "";
  }
  const ignored = new Set(ignoredText.split("\n").filter(Boolean));
  return checkManifest(manifest, tracked, ignored, (p) => existsSync(path.join(repo, p)) && statSync(path.join(repo, p)).isFile());
}

/** Make a new asset's blob fetchable by id from origin, so CI can materialize it. */
export function publishCi(repo: string, manifest: AssetManifest, repoPaths: string[]): string[] {
  const refs: string[] = [];
  for (const p of repoPaths) {
    const entry = manifest.entries.find((e) => e.path === p);
    if (!entry) refuse(`${p} is not in the manifest`);
    const oid = git(repo, ["hash-object", "-w", path.join(repo, p)]).toString("utf8").trim();
    if (oid !== entry.gitBlob) refuse(`${p} on disk is blob ${oid}, manifest says ${entry.gitBlob}; run pnpm assets:ingest first`);
    const ref = `${ASSET_REF_PREFIX}${oid}`;
    git(repo, ["update-ref", ref, oid]);
    // Two people can share the same file; git refuses a push that names one ref twice.
    if (!refs.includes(ref)) refs.push(ref);
  }
  if (refs.length > 0) git(repo, ["push", "origin", ...refs.map((r) => `${r}:${r}`)]);
  return refs;
}

function flagValues(args: string[], flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === flag && args[i + 1]) out.push(args[i + 1] as string);
  return out;
}

function positional(args: string[], valued: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (valued.includes(a)) i++;
    else if (!a.startsWith("--")) out.push(a);
  }
  return out;
}

async function main(argv: string[]): Promise<number> {
  const repo = git(process.cwd(), ["rev-parse", "--show-toplevel"]).toString("utf8").trim();
  const [cmd, ...args] = argv;
  const manifest = loadManifest(repo);
  if (cmd === "materialize") {
    const from = (flagValues(args, "--from")[0] ?? "any") as MaterializeOptions["from"];
    if (!["store", "git", "any"].includes(from)) refuse(`--from ${from}`);
    const results = await materialize(repo, manifest, { from, force: args.includes("--force"), offline: args.includes("--offline") });
    const count = (s: MaterializeStatus) => results.filter((r) => r.status === s).length;
    for (const r of results) if (r.status === "locally-modified" || r.status === "unavailable") console.log(`  ${r.status}: ${r.path} (${r.detail ?? ""})`);
    console.log(
      `assets:materialize ${results.length} entries: present ${count("present")}, from-store ${count("from-store")}, from-git ${count("from-git")}, locally-modified ${count("locally-modified")}, unavailable ${count("unavailable")}`,
    );
    return args.includes("--strict") && count("unavailable") + count("locally-modified") > 0 ? 1 : 0;
  }
  if (cmd === "ingest") {
    const paths = positional(args, ["--provenance", "--recipe"]);
    if (paths.length === 0) refuse("usage: ingest <path>... [--provenance <file>] [--recipe <file>]...");
    const provenance = flagValues(args, "--provenance")[0];
    for (const p of paths) {
      const e = ingest(repo, manifest, p, { recipe: flagValues(args, "--recipe"), ...(provenance ? { provenance } : {}) });
      console.log(`assets:ingest ${e.path} ${e.bytes} bytes -> ${storeRefOf(e)}`);
    }
    writeManifestAndIgnore(repo, manifest);
    console.log("  CI fetches new bytes by git blob id; run `pnpm assets:publish-ci <path>...` before pushing a commit that needs them.");
    return 0;
  }
  if (cmd === "check") {
    const problems = runCheck(repo);
    for (const p of problems) console.log(`  ${p}`);
    console.log(`assets:check ${manifest.entries.length} entries, ${problems.length} problems`);
    return problems.length > 0 ? 1 : 0;
  }
  if (cmd === "publish-ci") {
    const refs = publishCi(repo, manifest, positional(args, []));
    console.log(`assets:publish-ci pushed ${refs.length} blob refs`);
    return 0;
  }
  if (cmd === "stage-store") {
    const dir = positional(args, [])[0];
    if (!dir) refuse("usage: stage-store <dir>");
    const n = stageStore(repo, manifest, path.resolve(repo, dir));
    console.log(`assets:stage-store ${n} entries staged under ${path.resolve(repo, dir)}`);
    return 0;
  }
  if (cmd === "stage-history") {
    const dir = positional(args, [])[0];
    if (!dir) refuse("usage: stage-history <dir>");
    const n = stageHistoryBlobs(repo, loadHistoryManifest(repo), path.resolve(repo, dir));
    console.log(`assets:stage-history ${n} entries staged under ${path.resolve(repo, dir)}`);
    return 0;
  }
  if (cmd === "prefetch-history") {
    const cacheDir = process.env["OPENCLINXR_HISTORY_CACHE_DIR"]?.trim();
    const verified = prefetchHistoryBlobs(repo, loadHistoryManifest(repo), cacheDir ? { cacheDir: path.resolve(repo, cacheDir) } : {});
    console.log(`assets:prefetch-history ${verified.length} entries: all historical blobs present and sha256-verified`);
    return 0;
  }
  console.error("usage: runtime-assets.ts materialize|ingest|check|publish-ci|prefetch-history|stage-store|stage-history");
  return 2;
}

if (process.argv[1]?.endsWith("runtime-assets.ts")) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}
