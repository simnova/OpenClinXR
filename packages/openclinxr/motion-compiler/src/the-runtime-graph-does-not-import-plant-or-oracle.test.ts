import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const src = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(src, "../../../..");

function importsFrom(text: string): string[] {
  const source = ts.createSourceFile("source.ts", text, ts.ScriptTarget.Latest, true);
  return source.statements.flatMap((statement) => {
    if (
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
      && statement.moduleSpecifier !== undefined
      && ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      return [statement.moduleSpecifier.text];
    }
    return [];
  });
}

/**
 * RI17 layout: production entries import the extracted parts by bare name, so the
 * graph probe resolves `@motion-compiler-lib/<part>` to that part's src/index.ts
 * and keeps walking. Other bare specifiers (scenario-fixtures, asset-registry,
 * node builtins) are leaves for this graph.
 */
function resolveSpecifier(specifier: string, fromDir: string): string | undefined {
  if (specifier.startsWith(".")) {
    return resolve(fromDir, specifier.replace(/\.js$/u, ".ts"));
  }
  if (specifier.startsWith("@motion-compiler-lib/")) {
    const part = specifier.slice("@motion-compiler-lib/".length);
    return resolve(repoRoot, "packages/openclinxr/motion-compiler-lib", part, "src/index.ts");
  }
  if (specifier === "@openclinxr/motion-compiler") {
    return resolve(src, "index.ts");
  }
  if (specifier === "@openclinxr/motion-compiler/compiler") return resolve(src, "compiler.ts");
  if (specifier === "@openclinxr/motion-compiler/glb-bake") return resolve(src, "glb-bake.ts");
  return undefined;
}

function productionGraph(entry: string): Set<string> {
  const reached = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop();
    if (file === undefined || reached.has(file) || !existsSync(file)) continue;
    reached.add(file);
    for (const specifier of importsFrom(readFileSync(file, "utf8"))) {
      const target = resolveSpecifier(specifier, dirname(file));
      if (target !== undefined) pending.push(target);
    }
  }
  return reached;
}

describe("production wire data remains independent of test oracles", () => {
  it("the actual runtime graph compiles through shared production data without importing plants or the destructive oracle", () => {
    // Production entrypoints after the 2026-10-05 subpath move: the planner root plus the
    // compiler and bake subpaths. The union is the production graph the guard owns.
    const graph = new Set<string>();
    for (const entry of ["index.ts", "compiler.ts", "glb-bake.ts"]) {
      for (const file of productionGraph(resolve(src, entry))) graph.add(file);
    }
    for (const path of [
      "packages/openclinxr/motion-compiler/src/compile-motion-program.ts",
      "packages/openclinxr/motion-compiler-lib/primitives/src/primitive-registry.ts",
      "packages/openclinxr/motion-compiler-lib/trajectory/src/motion-wire-format.ts",
      "packages/openclinxr/motion-compiler-lib/regions/src/regions/region-anchor-space.ts",
    ]) {
      expect(graph.has(resolve(repoRoot, path)), `production graph must reach ${path}`).toBe(true);
    }
    // RI17 amendment: canonical-motion-contract.ts is production code now — the canonical
    // compile entry calls its violationsInTracks on every compiled clip — so the graph
    // MAY reach it (in the trajectory part). The planted fixture vocabulary
    // (plant-motion-regions.ts, deleted in RI17) must still never be reached: production
    // reaches regions through the rig profile, never through plant fixtures.
    expect(
      graph.has(resolve(repoRoot, "packages/openclinxr/motion-compiler-lib/trajectory/src/canonical-motion-contract.ts")),
      "production graph must reach the canonical contract the entry self-checks against",
    ).toBe(true);
    for (const file of graph) {
      expect(file.endsWith("plant-motion-regions.ts"), `production must not import test data/oracle ${file}`).toBe(false);
    }
  });

  it("the independent graph probe follows genuine declarations, including reexports, without interpreting comments or quoted fixture source", () => {
    expect(importsFrom(`
      // import { fake } from "comment.js";
      const fixture = 'import { fake } from "quoted.js";';
      import type { Type } from "type.js";
      import { runtime } from "runtime.js";
      export { forwarded } from "forwarded.js";
    `)).toEqual(["type.js", "runtime.js", "forwarded.js"]);
  });
});
