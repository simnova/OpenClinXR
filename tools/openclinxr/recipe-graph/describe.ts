import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ArgparseDescription } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, "../../..");
const PY_SHIM = join(HERE, "describe_argparse.py");
const NODE_SHIM = join(HERE, "describe_parseargs.mjs");

const cache = new Map<string, ArgparseDescription>();

/**
 * The parameter schema of a station tool, read from its own argument parser.
 * Python tools are described from their own argparse parser; node tools
 * (.mjs/.js/.cjs/.ts) from their own node:util parseArgs options. Cached by
 * the tool's sha256, so an edited tool is re-described.
 */
export function describeTool(toolRepoPath: string): ArgparseDescription {
  const abs = resolve(REPO, toolRepoPath);
  const sha = createHash("sha256").update(readFileSync(abs)).digest("hex");
  const hit = cache.get(abs);
  if (hit && hit.toolSha256 === sha) return hit;
  const ext = extname(abs).toLowerCase();
  let cmd: string;
  let args: string[];
  if (ext === ".py") {
    cmd = "mise";
    args = ["exec", "--", "python3", PY_SHIM, abs];
  } else if (ext === ".mjs" || ext === ".js" || ext === ".cjs") {
    cmd = "node";
    args = [NODE_SHIM, abs];
  } else if (ext === ".ts" || ext === ".mts" || ext === ".cts") {
    cmd = "pnpm";
    args = ["exec", "tsx", NODE_SHIM, abs];
  } else {
    throw new Error(`describe ${toolRepoPath}: no describe shim for extension ${ext || "(none)"}`);
  }
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: "utf8", maxBuffer: 16 << 20 });
  if (r.status !== 0) {
    throw new Error(`describe ${toolRepoPath} failed (${r.status}): ${(r.stderr ?? "").trim().split("\n").slice(-3).join(" | ")}`);
  }
  const desc = JSON.parse(r.stdout) as ArgparseDescription;
  desc.tool = toolRepoPath;
  cache.set(abs, desc);
  return desc;
}

/**
 * The version stamp of a step's code: the tool file alone, or, for a step that
 * names helper files, the tool and those files together. A step whose stamp
 * changed no longer matches its saved output and is built again.
 */
export function stepToolSha256(toolSha256: string, helperFiles: readonly string[] | undefined): string {
  if (helperFiles === undefined || helperFiles.length === 0) return toolSha256;
  const hash = createHash("sha256").update(toolSha256);
  for (const file of helperFiles) hash.update(file).update(createHash("sha256").update(readFileSync(resolve(REPO, file))).digest("hex"));
  return hash.digest("hex");
}
