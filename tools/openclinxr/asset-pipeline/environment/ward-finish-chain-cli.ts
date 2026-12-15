/**
 * Ward finish chain CLI (thin shell, ward-finish-chain slice).
 *
 * The chain itself lives INSIDE `@openclinxr/factory-stations` at
 * `packages/openclinxr/factory-stations/src/room_chain/` (package-internal
 * module, not on the reviewed public surface). Chain execution is forwarded
 * across a process boundary to the package-internal entrypoint; this wrapper
 * validates selection against the tools-owned shipped-room intersection first.
 *
 * Usage:
 *   pnpm exec tsx tools/openclinxr/asset-pipeline/environment/ward-finish-chain-cli.ts \
 *     [--seed 205] [--out-dir .openclinxr/evidence/ward-finish-chain]
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireShippedRoomEnvironment, shippedRoomEnvironments } from "./shipped-rooms.js";

const CHAIN_CLI_REL = "packages/openclinxr/factory-stations/src/room_chain/cli.ts";
const HELP_TEXT = [
  "Usage: tsx tools/openclinxr/asset-pipeline/environment/ward-finish-chain-cli.ts [options]",
  "  --seed <n>             Deterministic room seed (default: recipe seed)",
  "  --out-dir <dir>        Output directory (default: .openclinxr/evidence/ward-finish-chain)",
  "  --pass-timeout-ms <n>  Per-pass timeout",
  "  --no-cache             Ignore the stage cache",
  "  --environment <id>     Shipped room environment (default: inpatient_ward_room_v1)",
].join("\n");

export function wardFinishChainHelp(): string {
  return `${HELP_TEXT}\n  Allowed environments: ${shippedRoomEnvironments().map((room) => room.environmentId).join(", ")}`;
}

function environmentArg(args: readonly string[]): string | undefined {
  const index = args.indexOf("--environment");
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error("--environment requires an id");
  return value;
}

function findRepoRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return startDir;
}

function findTsx(repoRoot: string): string {
  const local = path.join(repoRoot, "node_modules", ".bin", "tsx");
  return existsSync(local) ? local : "tsx";
}

/** Spawn the package-internal chain entrypoint; returns its exit code. */
export function runWardFinishChainShell(args: readonly string[] = process.argv.slice(2)): number {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(`${wardFinishChainHelp()}\n`);
    return 0;
  }
  try {
    const environmentId = environmentArg(args) ?? "inpatient_ward_room_v1";
    requireShippedRoomEnvironment(environmentId);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const repoRoot = findRepoRoot(path.dirname(fileURLToPath(import.meta.url)));
  const result = spawnSync(findTsx(repoRoot), [CHAIN_CLI_REL, ...args], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) {
    process.stderr.write(`[ward-chain] spawn failed: ${result.error.message}\n`);
    return 1;
  }
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(runWardFinishChainShell());
}
