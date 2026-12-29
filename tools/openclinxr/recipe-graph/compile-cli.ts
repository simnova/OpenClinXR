#!/usr/bin/env -S pnpm exec tsx
/**
 * compile-cli.ts — print the recipe graph for a scenario as JSON.
 * The server spawns this per request so case edits are always fresh.
 *
 *   pnpm exec tsx tools/openclinxr/recipe-graph/compile-cli.ts <scenarioId> [--run-dir d]
 *   pnpm exec tsx tools/openclinxr/recipe-graph/compile-cli.ts <scenarioId> --from-object < case.json
 *   pnpm exec tsx tools/openclinxr/recipe-graph/compile-cli.ts <scenarioId> --scenario-file case.json
 *
 * --from-object / --scenario-file (F1): the case object arrives on stdin
 * or from a file (fetched by the server through the admin REST routes);
 * compile works on the object, never on a fixture file path. The server
 * uses --scenario-file: stdin does not survive its `pnpm exec` spawn.
 */
import { readFileSync } from "node:fs";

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
const scenarioFileFlag = process.argv.indexOf("--scenario-file");
const scenarioFile = scenarioFileFlag >= 0 ? process.argv[scenarioFileFlag + 1] : undefined;
if (scenarioFileFlag >= 0 && !scenarioFile) usage();

let scenario: Record<string, unknown> | undefined;
if (scenarioFile !== undefined) {
  try {
    scenario = JSON.parse(readFileSync(scenarioFile, "utf8")) as Record<string, unknown>;
  } catch {
    process.stderr.write("compile-cli: --scenario-file is not valid JSON\n");
    process.exit(2);
  }
} else if (fromObject) {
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
// Name every equipment line with no single item, on stderr so the JSON on
// stdout stays parseable for the server that spawns this CLI.
for (const row of graph.equipmentBinding ?? []) {
  if (row.status === "not_available") {
    process.stderr.write(`equipment binding: "${row.authoredPhrase}" — not available\n`);
  } else if (row.status === "ambiguous") {
    process.stderr.write(
      `equipment binding: "${row.authoredPhrase}" — more than one possible item (${row.candidateEquipmentIds.join(", ")})\n`,
    );
  } else if (row.status === "found_not_placed") {
    process.stderr.write(
      `equipment binding: "${row.authoredPhrase}": in the app, but this case does not add it to the room yet (${row.boundEquipmentLabel ?? row.boundEquipmentId ?? ""})\n`,
    );
  }
}
process.stdout.write(`${JSON.stringify(graph, null, 2)}\n`);
