#!/usr/bin/env -S pnpm exec tsx
/**
 * compile-cli.ts — print the recipe graph for a scenario as JSON.
 * The server spawns this per request so case edits are always fresh.
 *
 *   pnpm exec tsx tools/openclinxr/recipe-graph/compile-cli.ts <scenarioId> [--run-dir d]
 *   pnpm exec tsx tools/openclinxr/recipe-graph/compile-cli.ts <scenarioId> --from-object < case.json
 *
 * --from-object (F1): the case object arrives on stdin (fetched by the
 * server through the admin REST routes); compile works on the object,
 * never on a fixture file path.
 */
import { compileRecipeGraph } from "./compile.js";

function usage(): never {
  process.stderr.write("usage: compile-cli.ts <scenarioId> [--run-dir d] [--from-object]\n");
  process.exit(2);
}

const scenarioId = process.argv[2];
if (!scenarioId || scenarioId.startsWith("--")) usage();
const runDirFlag = process.argv.indexOf("--run-dir");
const runDir = runDirFlag >= 0 ? process.argv[runDirFlag + 1] : undefined;
if (runDirFlag >= 0 && !runDir) usage();
const fromObject = process.argv.includes("--from-object");

let scenario: Record<string, unknown> | undefined;
if (fromObject) {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    scenario = JSON.parse(text) as Record<string, unknown>;
  } catch {
    process.stderr.write("compile-cli: --from-object stdin is not valid JSON\n");
    process.exit(2);
  }
}

const graph = await compileRecipeGraph(
  scenarioId as string,
  {
    ...(runDir ? { runDir } : {}),
    ...(scenario !== undefined ? { scenario } : {}),
  },
);
process.stdout.write(`${JSON.stringify(graph, null, 2)}\n`);
