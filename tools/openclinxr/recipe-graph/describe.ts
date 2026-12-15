import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ArgparseDescription } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, "../../..");
const SHIM = join(HERE, "describe_argparse.py");

const cache = new Map<string, ArgparseDescription>();

/**
 * The parameter schema of a station tool, read from its own argparse parser.
 * Cached by the tool's sha256, so an edited tool is re-described.
 */
export function describeTool(toolRepoPath: string): ArgparseDescription {
  const abs = resolve(REPO, toolRepoPath);
  const sha = createHash("sha256").update(readFileSync(abs)).digest("hex");
  const hit = cache.get(abs);
  if (hit && hit.toolSha256 === sha) return hit;
  const r = spawnSync("mise", ["exec", "--", "python3", SHIM, abs], { cwd: REPO, encoding: "utf8", maxBuffer: 16 << 20 });
  if (r.status !== 0) {
    throw new Error(`describe ${toolRepoPath} failed (${r.status}): ${r.stderr.trim().split("\n").slice(-3).join(" | ")}`);
  }
  const desc = JSON.parse(r.stdout) as ArgparseDescription;
  desc.tool = toolRepoPath;
  cache.set(abs, desc);
  return desc;
}
