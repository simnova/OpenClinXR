#!/usr/bin/env -S pnpm exec tsx
/**
 * compile-cli.ts — print the recipe graph for a scenario as JSON.
 * The server spawns this per request so case edits are always fresh.
 *
 *   pnpm exec tsx tools/openclinxr/recipe-graph/compile-cli.ts <scenarioId> [--run-dir d]
 */
import { compileRecipeGraph } from "./compile.js";

function usage(): never {
  process.stderr.write("usage: compile-cli.ts <scenarioId> [--run-dir d]\n");
  process.exit(2);
}

const scenarioId = process.argv[2];
if (!scenarioId || scenarioId.startsWith("--")) usage();
const runDirFlag = process.argv.indexOf("--run-dir");
const runDir = runDirFlag >= 0 ? process.argv[runDirFlag + 1] : undefined;
if (runDirFlag >= 0 && !runDir) usage();

const graph = await compileRecipeGraph(scenarioId as string, runDir ? { runDir } : undefined);
process.stdout.write(`${JSON.stringify(graph, null, 2)}\n`);
