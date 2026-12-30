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

describe("signature type references (RI25)", () => {
  it("collects parameter, return and type-parameter names for exported functions, skipping bodies and unexported declarations", () => {
    const record = parseModuleRecord(
      [
        `export type Constraint = { c: number };`,
        `export type Fallback = { f: number };`,
        `function hidden(input: Hidden): Hidden { return input; }`,
        `export function plain() { return 1; }`,
        `export function typed<T extends Constraint = Fallback>(input: T, untyped, label: string): Constraint {`,
        `  const bodyOnly: BodyLocal = input as BodyLocal;`,
        `  void bodyOnly; void label; void untyped;`,
        `  return { c: 1 };`,
        `}`,
        `function viaBlock(input: Constraint): Constraint { return input; }`,
        `export { viaBlock };`,
      ].join("\n"),
      "fixture.ts",
    );
    expect(record.signatureTypesByExport).toContainEqual({
      exported: "typed",
      referenced: ["Constraint", "Fallback", "T"],
    });
    expect(record.signatureTypesByExport).toContainEqual({ exported: "viaBlock", referenced: ["Constraint"] });
    expect(record.signatureTypesByExport.map((entry) => entry.exported)).not.toContain("hidden");
    expect(record.signatureTypesByExport.map((entry) => entry.exported)).not.toContain("plain");
    expect(record.signatureTypesByExport.flatMap((entry) => entry.referenced)).not.toContain("BodyLocal");
    expect(record.signatureTypesByExport.flatMap((entry) => entry.referenced)).not.toContain("Hidden");
  });

  it("collects class and interface member signature names, excluding method bodies", () => {
    const record = parseModuleRecord(
      [
        `export interface Shape { area: Area; measure(unit: Unit): Area; }`,
        `export class Widget implements Shape {`,
        `  constructor(size: Size) { const bodyOnly: BodyLocal = size; void bodyOnly; }`,
        `  get area(): Area { return { v: 1 }; }`,
        `  measure(unit: Unit): Area { const alsoBody: BodyLocal = unit; void alsoBody; return { v: 1 }; }`,
        `}`,
        `class LocalWidget { method(input: Size): Area { return { v: input.v }; } }`,
        `export { LocalWidget };`,
        `interface HiddenShape { area: Area; }`,
      ].join("\n"),
      "fixture.ts",
    );
    const byExport = new Map(record.signatureTypesByExport.map((entry) => [entry.exported, entry.referenced]));
    expect(byExport.get("Shape")).toEqual(expect.arrayContaining(["Area", "Unit"]));
    expect(byExport.get("Widget")).toEqual(expect.arrayContaining(["Area", "Size", "Unit"]));
    expect(byExport.get("LocalWidget")).toEqual(expect.arrayContaining(["Area", "Size"]));
    expect([...byExport.keys()]).not.toContain("HiddenShape");
    expect(record.signatureTypesByExport.flatMap((entry) => entry.referenced)).not.toContain("BodyLocal");
  });

  it("collects type-alias and annotated-variable names, drops self-references, and skips anonymous bindings", () => {
    const record = parseModuleRecord(
      [
        `export type Holder = { inner: Inner };`,
        `export type Recursive = { child?: Recursive; inner: Inner };`,
        `export type SelfOnly = { child?: SelfOnly };`,
        `type InternalAlias = { inner: Inner };`,
        `export const annotated: Holder = { inner: { v: 1 } };`,
        `export const unannotated = 42;`,
        `export const { destructured }: Holder = { inner: { v: 2 } }; void destructured;`,
      ].join("\n"),
      "fixture.ts",
    );
    const byExport = new Map(record.signatureTypesByExport.map((entry) => [entry.exported, entry.referenced]));
    expect(byExport.get("Holder")).toEqual(["Inner", "inner"]);
    expect(byExport.get("Recursive")).toEqual(["Inner", "child", "inner"]);
    expect(byExport.get("SelfOnly")).toEqual(["child"]);
    expect(byExport.get("annotated")).toEqual(["Holder"]);
    expect([...byExport.keys()]).not.toContain("InternalAlias");
    expect([...byExport.keys()]).not.toContain("unannotated");
  });
});
