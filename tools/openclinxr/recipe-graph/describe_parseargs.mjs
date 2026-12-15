#!/usr/bin/env node
/**
 * describe_parseargs.mjs — describe a node tool's `parseArgs` options without running its body.
 *
 *   node describe_parseargs.mjs <tool.mjs|tool.js|tool.cjs>
 *   pnpm exec tsx describe_parseargs.mjs <tool.ts>   (ts tools need tsx to load)
 *
 * Registers a temporary ESM loader hook that swaps `node:util` for a capturer,
 * but ONLY for imports whose parent is the target tool file. The capturer maps
 * the parseArgs `options` object to openclinxr.recipe-argparse.v1 `args` and
 * exits 0, so the tool's own body (anything after parseArgs) never runs.
 * A tool that never calls parseArgs (e.g. hand-rolled process.argv parsing)
 * exits 3 with a describe_argparse.py-style message on stderr.
 *
 * The loader hook lives in a runtime temp file (not the repo): module.register
 * needs a file URL, and keeping this to one repo file avoids a second module
 * whose only job is hook export.
 */

import { createHash } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { register } from "node:module";

function fail(msg) {
  process.stderr.write(`${msg}\n`);
  process.exit(3);
}

const toolArg = process.argv[2];
if (!toolArg) {
  process.stderr.write("usage: describe_parseargs.mjs <tool>\n");
  process.exit(2);
}
const toolAbs = resolve(toolArg);
let toolBytes;
try {
  toolBytes = readFileSync(toolAbs);
} catch {
  fail(`describe_parseargs: tool not found: ${toolAbs}`);
}
const toolSha256 = createHash("sha256").update(toolBytes).digest("hex");
const toolUrl = pathToFileURL(toolAbs).href;

const loaderSource = `// runtime describe hook for ${toolUrl}
const TOOL_URL = ${JSON.stringify(toolUrl)};
const TOOL_ABS = ${JSON.stringify(toolAbs)};
const TOOL_SHA = ${JSON.stringify(toolSha256)};
export async function resolve(specifier, context, next) {
  if (specifier === "node:util" && context.parentURL === TOOL_URL) {
    return { url: "describe-parseargs:node-util-stub", shortCircuit: true };
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url === "describe-parseargs:node-util-stub") {
    return {
      format: "module",
      shortCircuit: true,
      source: [
        "import { writeSync } from " + JSON.stringify("node:fs") + ";",
        "export * from " + JSON.stringify("node:util") + ";",
        "export function parseArgs(config) {",
        "  const options = (config && config.options) || {};",
        "  const args = Object.entries(options).map(([dest, o]) => ({",
        "    dest,",
        "    flags: (o && o.short ? [" + JSON.stringify("-") + " + o.short] : []).concat([" + JSON.stringify("--") + " + dest]),",
        "    positional: false,",
        "    type: !o || o.type === undefined || o.type === " + JSON.stringify("string") + " ? " + JSON.stringify("string") + " : o.type === " + JSON.stringify("boolean") + " ? " + JSON.stringify("boolean") + " : String(o.type),",
        "    required: false,",
        "    default: (o && Object.hasOwn(o, " + JSON.stringify("default") + ")) ? (o.default === undefined ? null : o.default) : null,",
        "    choices: null,",
        "    nargs: null,",
        "    repeatable: Boolean(o && o.multiple),",
        "    help: null,",
        "  }));",
        "  const out = { schema: " + JSON.stringify("openclinxr.recipe-argparse.v1") + ", tool: " + JSON.stringify(TOOL_ABS) + ", toolSha256: " + JSON.stringify(TOOL_SHA) + ", description: null, args };",
        "  writeSync(1, JSON.stringify(out));",
        "  process.exit(0);",
        "}",
      ].join("\\n"),
    };
  }
  return next(url, context);
}
`;

const loaderPath = join(tmpdir(), `describe-parseargs-loader-${process.pid}-${Date.now()}.mjs`);
writeFileSync(loaderPath, loaderSource);
register(pathToFileURL(loaderPath).href);

// Give the tool a clean argv (argv[1] = tool) so argv-sniffing mains behave.
process.argv = [process.argv[0], toolAbs];
try {
  await import(toolUrl);
} catch (e) {
  const msg = e instanceof Error && e.message ? e.message : String(e);
  try {
    unlinkSync(loaderPath);
  } catch {
    /* best effort */
  }
  fail(`describe_parseargs: ${basename(toolAbs)} crashed before parsing arguments (${msg.split("\n").slice(-3).join(" | ")})`);
}
try {
  unlinkSync(loaderPath);
} catch {
  /* best effort */
}
fail(`describe_parseargs: ${basename(toolAbs)} never called parseArgs`);
