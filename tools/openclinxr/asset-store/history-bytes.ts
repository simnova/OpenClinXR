/**
 * Bytes of a file as it was at a past revision, authenticated by its sha256.
 *
 * The 2026-12-16 history shrink stripped large blobs from git history (git-filter-repo
 * --strip-blobs-with-ids). A stripped change is dropped, so `git show <rev>:<path>` silently
 * returns the file's EARLIER version for those revisions. Every stripped blob was ingested
 * into the asset store first (store/history-purge-2026-12-16/index.json), so a caller that
 * pins the sha256 it expects reads the store copy, and falls back to git only when the store
 * does not hold it.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { storeRoot } from "./runtime-assets.js";

export function historyBytes(repo: string, rev: string, relPath: string, sha256: string): Buffer {
  const stored = path.join(storeRoot(), "sha256", sha256, path.posix.basename(relPath));
  if (existsSync(stored)) {
    const bytes = readFileSync(stored);
    if (createHash("sha256").update(bytes).digest("hex") === sha256) return bytes;
  }
  return execFileSync("git", ["-C", repo, "show", `${rev}:${relPath}`], { maxBuffer: 512 * 1024 * 1024 });
}
