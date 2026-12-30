import { describe, expect, it } from "vitest";
import { parseModuleRecord } from "@architecture-rules-lib/source-scan";

/**
 * RI11: synthetic source-text test moved from architecture-rules
 * `public-interface-boundaries.test.ts` ("public-interface checker logic")
 * into the owning source-scan part. `parseModuleStatements` is unpublished
 * (no non-test consumer outside this part needs it); the same text and
 * expected statements are asserted through the published
 * `parseModuleRecord`, whose `.statements` is exactly what
 * `parseModuleStatements` returned.
 */
describe("module statement parsing", () => {
  it("parses import specifiers from the AST, never from comments or template literals", () => {
    const text = [
      `// import { fake } from "@openclinxr/foo/src/fake.js";`,
      "const fixture = `import { alsoFake } from \"@openclinxr/foo/src/fake2.js\";`;",
      `import def, { a as b, type T } from "./x.js";`,
      `import * as ns from "./ns.js";`,
      `import "./side.js";`,
      `export { c } from "./re.js";`,
      `export * from "./star.js";`,
      `const loaded = import("./dyn.js");`,
      `void [fixture, ns, def, b, loaded];`,
    ].join("\n");
    const statements = parseModuleRecord(text, "fixture.ts").statements;
    expect(statements.map((s) => `${s.kind}:${s.specifier}`)).toEqual([
      "import:./x.js",
      "import:./ns.js",
      "side-effect:./side.js",
      "export:./re.js",
      "export:./star.js",
      "dynamic:./dyn.js",
    ]);
    const first = statements[0];
    expect(first?.named).toEqual([
      { imported: "a", localOrExported: "b" },
      { imported: "T", localOrExported: "T" },
    ]);
    expect(first?.defaultImport).toBe(true);
  });

  it("reports referenced locals only for files with a local export block", () => {
    const onlyReExported = parseModuleRecord(
      'import { x } from "./x.js";\nexport { x };\n',
      "fixture.ts",
    );
    expect(onlyReExported.referencedLocalNames).toEqual([]);
    const alsoUsed = parseModuleRecord(
      'import { x } from "./x.js";\nexport { x };\nexport const y = x + 1;\n',
      "fixture.ts",
    );
    expect(alsoUsed.referencedLocalNames).toContain("x");
    const noLocalExport = parseModuleRecord(
      'import { x } from "./x.js";\nexport const y = x + 1;\n',
      "fixture.ts",
    );
    expect(noLocalExport.referencedLocalNames).toEqual([]);
  });
});
