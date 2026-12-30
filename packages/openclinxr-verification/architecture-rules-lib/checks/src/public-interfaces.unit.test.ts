import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  baselineDrift,
  formatBaselineRow,
  parseBaselineRows,
} from "@architecture-rules-lib/source-scan";
import {
  existingPackagesGrowth,
  parseExistingPackages,
  parseExtractedPackages,
  scanPublicInterfaces,
} from "@architecture-rules-lib/checks";

/**
 * RI11: scan-logic synthetic tests moved from architecture-rules
 * `public-interface-boundaries.test.ts` ("public-interface checker logic")
 * into the owning checks part, importing published functions by package
 * name. Same inputs and expected values as before the move, except the
 * clause D temp-fixture test, which now reads the same violation through
 * the published `scanPublicInterfaces` instead of the unpublished
 * `crossPackageFsReadsInTests` walker it calls.
 */
describe("public-interface checker logic (temp fixtures)", () => {
  it("detects a planted test-only export, bare deep/unpublished imports and a planted cycle on a temp fixture", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/foo/src/index.ts",
        [
          `export const usedOutside = 1;`,
          `export const testOnly = 2;`,
          `export const neverUsed = 3;`,
          `export { helper } from "./helper.js";`,
        ].join("\n"),
      );
      write("packages/openclinxr/foo/src/helper.ts", `export const helper = 4;\n`);
      write("packages/openclinxr/foo/src/external.ts", `export type ExternalParam = { v: number };\n`);
      write("packages/openclinxr/foo/src/def.ts", `export default { v: 1 };\n`);
      write(
        "packages/openclinxr/foo/src/internal.ts",
        `import type { InternalSigOnly } from "./index.js";\nexport function unpublishedPub(input: InternalSigOnly): number { return input.v; }\n`,
      );
      write(
        "packages/openclinxr/foo/src/index.test.ts",
        `import { testOnly, usedOutside } from './index.js';\nexport const seen = [testOnly, usedOutside];\n`,
      );
      write(
        "packages/openclinxr/bar/package.json",
        JSON.stringify({
          name: "@openclinxr/bar",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/bar/src/index.ts",
        [
          `import { helper, usedOutside } from "@openclinxr/foo";`,
          `export const barValue = usedOutside + helper;`,
          // Fixture strings that must NOT be read as imports (AST, not regex).
          "const fixtureText = `import { nope } from \"@openclinxr/foo/src/nope.js\";`;",
          `// import { nope2 } from "@openclinxr/foo/src/nope2.js";`,
          `void fixtureText;`,
          ``,
        ].join("\n"),
      );
      write(
        "packages/openclinxr/bar/src/deep.ts",
        `import { usedOutside } from "@openclinxr/foo/src/index.js";\nexport const deepValue = usedOutside;\n`,
      );
      write(
        "packages/openclinxr/bar/src/unpublished.ts",
        `import { usedOutside } from "@openclinxr/foo/not-published";\nexport const unpublishedValue = usedOutside;\n`,
      );
      write("packages/openclinxr/bar/src/cycle-a.ts", `import { b } from "./cycle-b.js";\nexport const a = b + 1;\n`);
      write("packages/openclinxr/bar/src/cycle-b.ts", `import { a } from "./cycle-a.js";\nexport const b = a + 1;\n`);
      write(
        "tools/tool.ts",
        `import { barValue } from "@openclinxr/bar";\nimport { usedOutside } from "@openclinxr/foo";\nexport const toolValue = usedOutside + barValue;\n`,
      );

      const scan = scanPublicInterfaces(root);
      expect(scan.testOnly.map((r) => formatBaselineRow(r.packageName, r.symbol))).toEqual([
        "@openclinxr/foo | testOnly",
      ]);
      expect(scan.testOnly[0]?.testConsumers).toEqual(["packages/openclinxr/foo/src/index.test.ts"]);
      expect(scan.unused.map((r) => formatBaselineRow(r.packageName, r.symbol))).toEqual([
        "@openclinxr/foo | neverUsed",
      ]);
      expect(
        scan.bareViolations.map((v) => `${v.file} -> ${v.specifier} (${v.reason})`),
      ).toEqual([
        "packages/openclinxr/bar/src/deep.ts -> @openclinxr/foo/src/index.js (deep-src-or-dist)",
        "packages/openclinxr/bar/src/unpublished.ts -> @openclinxr/foo/not-published (unpublished-subpath)",
      ]);
      expect(scan.fileCycles).toEqual([
        ["packages/openclinxr/bar/src/cycle-a.ts", "packages/openclinxr/bar/src/cycle-b.ts"],
      ]);
      expect(scan.packageImportCycles).toEqual([]);
      expect(scan.packageJsonCycles).toEqual([]);
      // No declaration and no existing manifest in this fixture: strict enforcement stays inert.
      expect(scan.extractedPackages).toEqual([]);
      expect(scan.strictPackages).toEqual([]);
      expect(scan.existingPackages).toEqual([]);
      expect(scan.extractedViolations).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("parses the existing-packages manifest, rejects malformed shapes, and detects shrink-only growth", () => {
    expect(
      parseExistingPackages(
        '{"existingPackages":["@openclinxr/b","@openclinxr/a","@openclinxr/b"],"packageCountCeiling":2,"notes":"x"}',
      ),
    ).toEqual({ existingPackages: ["@openclinxr/a", "@openclinxr/b"], packageCountCeiling: 2 });
    expect(() => parseExistingPackages('{"existingPackages":["@openclinxr/a"]}')).toThrow(/existing-packages manifest/);
    expect(() => parseExistingPackages('{"existingPackages":[1],"packageCountCeiling":1}')).toThrow(
      /existing-packages manifest/,
    );
    expect(() => parseExistingPackages('{"existingPackages":[],"packageCountCeiling":-1}')).toThrow(
      /packageCountCeiling/,
    );
    expect(existingPackagesGrowth(3, 2)).toContain("above its shrink-only ceiling of 2");
    expect(existingPackagesGrowth(2, 2)).toBeNull();
    expect(existingPackagesGrowth(1, 2)).toBeNull();
  });

  it("parses the extracted-packages declaration and rejects malformed shapes", () => {
    expect(parseExtractedPackages('{"extractedPackages":["@openclinxr/b","@openclinxr/a","@openclinxr/b"]}')).toEqual([
      "@openclinxr/a",
      "@openclinxr/b",
    ]);
    expect(parseExtractedPackages('["@openclinxr/a"]')).toEqual(["@openclinxr/a"]);
    expect(() => parseExtractedPackages('{"extractedPackages":[1]}')).toThrow(/extracted-packages declaration/);
    expect(() => parseExtractedPackages("{}")).toThrow(/extracted-packages declaration/);
  });

  it("enforces extracted clauses (a) and (b): test internal imports and symbols with no external production consumer", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-extracted-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-extracted-packages.json",
        JSON.stringify({ extractedPackages: ["@openclinxr/foo"] }),
      );
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/foo/src/index.ts",
        [
          `export const usedOutside = 1;`,
          `export const testOnly = 2;`,
          `export const internalOnly = 3;`,
          `export { helper } from "./helper.js";`,
          ``,
        ].join("\n"),
      );
      write("packages/openclinxr/foo/src/helper.ts", `export const helper = 4;\n`);
      write(
        "packages/openclinxr/foo/src/internal-user.ts",
        `import { internalOnly } from './index.js';\nexport const internalSeen = internalOnly + 1;\n`,
      );
      // Package-name import of `testOnly` is clause-(a) clean; the relative import of
      // the internal helper module is not. `helper` still passes clause (b) below
      // because bar's production code consumes it.
      write(
        "packages/openclinxr/foo/src/index.test.ts",
        `import { testOnly } from "@openclinxr/foo";\nimport { helper } from "./helper.js";\nexport const seen = [testOnly, helper];\n`,
      );
      write(
        "packages/openclinxr/bar/package.json",
        JSON.stringify({
          name: "@openclinxr/bar",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/bar/src/index.ts",
        `import { helper, usedOutside } from "@openclinxr/foo";\nexport const barValue = usedOutside + helper;\n`,
      );

      const scan = scanPublicInterfaces(root);
      expect(scan.extractedPackages).toEqual(["@openclinxr/foo"]);
      expect(scan.strictPackages).toEqual(["@openclinxr/foo"]);
      expect(
        scan.extractedViolations.map(
          (v) => `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`} [${v.reason}]`,
        ),
      ).toEqual([
        "@openclinxr/foo | internalOnly [no-external-production-consumer]",
        "@openclinxr/foo | testOnly [no-external-production-consumer]",
        "@openclinxr/foo [test-imports-internal-file]",
      ]);
      expect(scan.extractedViolations[0]?.detail).toContain("only consumers inside @openclinxr/foo");
      expect(scan.extractedViolations[1]?.detail).toContain(
        "only test consumers: packages/openclinxr/foo/src/index.test.ts",
      );
      expect(scan.extractedViolations[2]?.file).toBe("packages/openclinxr/foo/src/index.test.ts");
      expect(scan.extractedViolations[2]?.specifier).toBe("./helper.js");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("enforces extracted clause (c): a declared package must exist and be consumed by other production code", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-extracted-honesty-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-extracted-packages.json",
        JSON.stringify({ extractedPackages: ["@openclinxr/foo", "@openclinxr/missing"] }),
      );
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write("packages/openclinxr/foo/src/index.ts", `export const lonely = 1;\n`);
      write(
        "packages/openclinxr/foo/src/index.test.ts",
        `import { lonely } from "@openclinxr/foo";\nexport const seen = lonely;\n`,
      );
      write(
        "packages/openclinxr/bar/package.json",
        JSON.stringify({
          name: "@openclinxr/bar",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write("packages/openclinxr/bar/src/index.ts", `export const barValue = 1;\n`);
      // Test-only consumption by another package satisfies neither (b) nor (c).
      write(
        "packages/openclinxr/bar/src/bar.test.ts",
        `import { lonely } from "@openclinxr/foo";\nexport const seen = lonely;\n`,
      );

      const scan = scanPublicInterfaces(root);
      expect(scan.extractedPackages).toEqual(["@openclinxr/foo", "@openclinxr/missing"]);
      expect(scan.strictPackages).toEqual(["@openclinxr/foo", "@openclinxr/missing"]);
      expect(
        scan.extractedViolations.map(
          (v) => `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`} [${v.reason}]`,
        ),
      ).toEqual([
        "@openclinxr/foo [declared-package-not-consumed-by-production]",
        "@openclinxr/foo | lonely [no-external-production-consumer]",
        "@openclinxr/missing [declared-package-missing]",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("holds a new package absent from the existing manifest to strict clauses (a) and (b) with no declaration", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-auto-new-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      // Only bar is "existing"; foo is absent and there is NO extracted declaration.
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-existing-packages.json",
        JSON.stringify({ existingPackages: ["@openclinxr/bar"], packageCountCeiling: 1 }),
      );
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/foo/src/index.ts",
        [`export const usedOutside = 1;`, `export const testOnly = 2;`, `export { helper } from "./helper.js";`, ``].join(
          "\n",
        ),
      );
      write("packages/openclinxr/foo/src/helper.ts", `export const helper = 4;\n`);
      // `testOnly` via the package name is clause-(a) clean but fails (b); the relative
      // internal import of `helper` fails (a). Neither needs a declaration to be caught.
      write(
        "packages/openclinxr/foo/src/index.test.ts",
        `import { testOnly } from "@openclinxr/foo";\nimport { helper } from "./helper.js";\nexport const seen = [testOnly, helper];\n`,
      );
      write(
        "packages/openclinxr/bar/package.json",
        JSON.stringify({
          name: "@openclinxr/bar",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/bar/src/index.ts",
        `import { helper, usedOutside } from "@openclinxr/foo";\nexport const barValue = usedOutside + helper;\n`,
      );

      const scan = scanPublicInterfaces(root);
      expect(scan.extractedPackages).toEqual([]);
      expect(scan.existingPackages).toEqual(["@openclinxr/bar"]);
      expect(scan.strictPackages).toEqual(["@openclinxr/foo"]);
      expect(
        scan.extractedViolations.map(
          (v) => `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`} [${v.reason}]`,
        ),
      ).toEqual([
        "@openclinxr/foo | testOnly [no-external-production-consumer]",
        "@openclinxr/foo [test-imports-internal-file]",
      ]);
      expect(scan.extractedViolations[0]?.detail).toContain("only test consumers");
      expect(scan.extractedViolations[1]?.file).toBe("packages/openclinxr/foo/src/index.test.ts");
      expect(scan.extractedViolations[1]?.specifier).toBe("./helper.js");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("fails a new package with no production consumer from another package (strict clauses (b) and (c))", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-auto-new-lonely-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-existing-packages.json",
        JSON.stringify({ existingPackages: ["@openclinxr/bar"], packageCountCeiling: 1 }),
      );
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write("packages/openclinxr/foo/src/index.ts", `export const lonely = 1;\n`);
      write(
        "packages/openclinxr/foo/src/index.test.ts",
        `import { lonely } from "@openclinxr/foo";\nexport const seen = lonely;\n`,
      );
      write(
        "packages/openclinxr/bar/package.json",
        JSON.stringify({
          name: "@openclinxr/bar",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write("packages/openclinxr/bar/src/index.ts", `export const barValue = 1;\n`);
      write(
        "packages/openclinxr/bar/src/bar.test.ts",
        `import { lonely } from "@openclinxr/foo";\nexport const seen = lonely;\n`,
      );

      const scan = scanPublicInterfaces(root);
      expect(scan.strictPackages).toEqual(["@openclinxr/foo"]);
      expect(
        scan.extractedViolations.map(
          (v) => `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`} [${v.reason}]`,
        ),
      ).toEqual([
        "@openclinxr/foo [declared-package-not-consumed-by-production]",
        "@openclinxr/foo | lonely [no-external-production-consumer]",
      ]);
      expect(scan.extractedViolations[0]?.detail).toContain("no production consumer");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("fails when a package is added to the existing-packages manifest (shrink-only)", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-existing-grew-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      // Two names above a ceiling of 1: `foo` was added to grandfather it.
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-existing-packages.json",
        JSON.stringify({
          existingPackages: ["@openclinxr/bar", "@openclinxr/foo"],
          packageCountCeiling: 1,
        }),
      );
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write("packages/openclinxr/foo/src/index.ts", `export const usedOutside = 1;\n`);
      write(
        "packages/openclinxr/bar/package.json",
        JSON.stringify({
          name: "@openclinxr/bar",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/bar/src/index.ts",
        `import { usedOutside } from "@openclinxr/foo";\nexport const barValue = usedOutside;\n`,
      );

      const scan = scanPublicInterfaces(root);
      expect(scan.existingPackages).toEqual(["@openclinxr/bar", "@openclinxr/foo"]);
      expect(scan.existingPackageCountCeiling).toBe(1);
      // Grandfathering would hide foo from the strict set — which is why growth fails.
      expect(scan.strictPackages).toEqual([]);
      expect(
        scan.extractedViolations.map(
          (v) => `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`} [${v.reason}]`,
        ),
      ).toEqual(["(existing-packages-manifest) [existing-packages-manifest-grew]"]);
      expect(scan.extractedViolations[0]?.detail).toContain("above its shrink-only ceiling of 1");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("clause D: scans test files and reports cross-package reads (temp fixture)", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-clause-d-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({ name: "@openclinxr/foo", exports: { ".": { "openclinxr-source": "./src/index.ts" } } }),
      );
      write("packages/openclinxr/foo/src/index.ts", `export const foo = 1;\n`);
      write(
        "packages/openclinxr/foo/src/foo.test.ts",
        [
          `import { readFileSync } from "node:fs";`,
          `readFileSync("packages/openclinxr/bar/src/index.ts", "utf8");`,
          `readFileSync("apps/ui-xr/public/xr-assets/a.glb");`,
          ``,
        ].join("\n"),
      );
      write(
        "packages/openclinxr/bar/package.json",
        JSON.stringify({ name: "@openclinxr/bar", exports: { ".": { "openclinxr-source": "./src/index.ts" } } }),
      );
      write("packages/openclinxr/bar/src/index.ts", `export const bar = 2;\n`);
      // RI11: asserted through the published scanPublicInterfaces (which
      // calls the unpublished crossPackageFsReadsInTests internally).
      const violations = scanPublicInterfaces(root).crossPackageFsReadViolations;
      expect(violations.map((v) => `${v.file} -> ${v.targetPath}`)).toEqual([
        "packages/openclinxr/foo/src/foo.test.ts -> packages/openclinxr/bar/src/index.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("clause C1: the scan lists reaching-inside tests, so a new one drifts from the baseline and a stale row is reported (temp fixture)", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-c1-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/foo/src/index.ts",
        [`export const usedOutside = 1;`, `export { helper } from "./helper.js";`, ``].join("\n"),
      );
      write("packages/openclinxr/foo/src/helper.ts", `export const helper = 4;\n`);
      write("packages/openclinxr/foo/src/support.test-support.ts", `export const supportVal = 5;\n`);
      // Listed in the fixture baseline below: reaches inside, so no `added` drift for it.
      write(
        "packages/openclinxr/foo/src/foo.test.ts",
        `import { helper } from "./helper.js";\nexport const seen = helper;\n`,
      );
      // New violation: reaches inside and is not listed. Its test-support import is allowed.
      write(
        "packages/openclinxr/foo/src/bar.test.ts",
        `import { helper } from "./helper.js";\nimport { supportVal } from "./support.test-support.js";\nexport const seen = [helper, supportVal];\n`,
      );
      // Allowed only: package-name import, a test-support import and another test file.
      write(
        "packages/openclinxr/foo/src/baz.test.ts",
        [
          `import { usedOutside } from "@openclinxr/foo";`,
          `import { supportVal } from "./support.test-support.js";`,
          `import { seen } from "./foo.test.js";`,
          `export const seenBaz = [usedOutside, supportVal, seen];`,
          ``,
        ].join("\n"),
      );

      const scan = scanPublicInterfaces(root);
      expect(scan.testsReachingInsideOwnPackage).toEqual([
        "packages/openclinxr/foo/src/bar.test.ts",
        "packages/openclinxr/foo/src/foo.test.ts",
      ]);
      // Fixture baseline: the listed foo.test.ts plus a stale row for a file that is gone.
      const baseline = parseBaselineRows(
        "packages/openclinxr/foo/src/foo.test.ts\npackages/openclinxr/foo/src/gone.test.ts\n",
      );
      expect(baselineDrift(scan.testsReachingInsideOwnPackage, baseline)).toEqual({
        added: ["packages/openclinxr/foo/src/bar.test.ts"],
        stale: ["packages/openclinxr/foo/src/gone.test.ts"],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("clause A reads HTML module scripts, and the re-export advisory lists (temp fixtures)", () => {
  it("credits an HTML module-script import, ignores comments/templates/non-module scripts, and follows re-exports only in the advisory lists", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-html-reexport-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-extracted-packages.json",
        JSON.stringify({ extractedPackages: ["@openclinxr/foo"] }),
      );
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/foo/src/index.ts",
        [
          `export const htmlUsed = 1;`,
          `export const commentOnly = 2;`,
          `export const phantom = 3;`,
          `export const scriptless = 4;`,
          `export const testOnlySym = 5;`,
          `export const reExportOnly = 6;`,
          `export const downstreamUsed = 7;`,
          `export const localOnly = 8;`,
          `export const localUsed = 9;`,
          `export const realUsed = 10;`,
          `export const neverUsed = 11;`,
          ``,
        ].join("\n"),
      );
      write(
        "packages/openclinxr/foo/src/index.test.ts",
        `import { commentOnly, localOnly, phantom, reExportOnly, scriptless, testOnlySym } from "@openclinxr/foo";\nexport const seen = [commentOnly, localOnly, phantom, reExportOnly, scriptless, testOnlySym];\n`,
      );
      write(
        "apps/ui-xr/index.html",
        [
          `<!doctype html>`,
          `<script type="module">`,
          `import { htmlUsed } from "@openclinxr/foo";`,
          `// import { commentOnly } from "@openclinxr/foo";`,
          "const text = `import { phantom } from \"@openclinxr/foo\";`;",
          `export const seenHtml = [htmlUsed, text];`,
          `</script>`,
          `<script>import { scriptless } from "@openclinxr/foo";</script>`,
          ``,
        ].join("\n"),
      );
      write(
        "packages/openclinxr/bar/package.json",
        JSON.stringify({
          name: "@openclinxr/bar",
          dependencies: { "@openclinxr/foo": "workspace:*" },
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/bar/src/index.ts",
        `export { downstreamUsed, reExportOnly } from "./shim.js";\nexport const barValue = 1;\n`,
      );
      write(
        "packages/openclinxr/bar/src/shim.ts",
        `export { downstreamUsed, reExportOnly } from "@openclinxr/foo";\n`,
      );
      write(
        "packages/openclinxr/bar/src/local-shim.ts",
        `import { localOnly } from "@openclinxr/foo";\nexport { localOnly };\n`,
      );
      write(
        "packages/openclinxr/bar/src/local-used.ts",
        `import { localUsed } from "@openclinxr/foo";\nexport { localUsed };\nexport const localUsedPlus = localUsed + 1;\n`,
      );
      write(
        "packages/openclinxr/bar/src/real.ts",
        `import { realUsed } from "@openclinxr/foo";\nexport const realValue = realUsed + 1;\n`,
      );
      write(
        "packages/openclinxr/baz/package.json",
        JSON.stringify({
          name: "@openclinxr/baz",
          dependencies: { "@openclinxr/bar": "workspace:*" },
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/baz/src/index.ts",
        `import { downstreamUsed } from "@openclinxr/bar";\nexport const bazValue = downstreamUsed + 1;\n`,
      );

      const scan = scanPublicInterfaces(root);
      const row = (r: { packageName: string; symbol: string }): string =>
        formatBaselineRow(r.packageName, r.symbol);
      // Gated lists: the HTML import is a real consumer; the comment, the
      // template literal and the non-module script are not; re-exports count.
      expect(scan.testOnly.map(row)).toEqual([
        "@openclinxr/foo | commentOnly",
        "@openclinxr/foo | phantom",
        "@openclinxr/foo | scriptless",
        "@openclinxr/foo | testOnlySym",
      ]);
      expect(scan.unused.map(row)).toEqual([
        "@openclinxr/bar | barValue",
        "@openclinxr/baz | bazValue",
        "@openclinxr/foo | neverUsed",
      ]);
      // Advisory lists: a re-export is not a use, so the shim-only and
      // import-then-re-export-only names join the planted list, while the
      // downstream import through the shim and the referenced local
      // re-export stay consumed.
      expect(scan.testOnlyFollowingReExports.map(row)).toEqual([
        "@openclinxr/bar | reExportOnly",
        "@openclinxr/foo | commentOnly",
        "@openclinxr/foo | localOnly",
        "@openclinxr/foo | phantom",
        "@openclinxr/foo | reExportOnly",
        "@openclinxr/foo | scriptless",
        "@openclinxr/foo | testOnlySym",
      ]);
      expect(scan.unusedFollowingReExports.map(row)).toEqual([
        "@openclinxr/bar | barValue",
        "@openclinxr/baz | bazValue",
        "@openclinxr/foo | neverUsed",
      ]);
      const strictRow = (v: { packageName: string; symbol: string | null; reason: string }): string =>
        `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`} [${v.reason}]`;
      expect(scan.extractedViolations.map(strictRow)).toEqual([
        "@openclinxr/foo | commentOnly [no-external-production-consumer]",
        "@openclinxr/foo | neverUsed [no-external-production-consumer]",
        "@openclinxr/foo | phantom [no-external-production-consumer]",
        "@openclinxr/foo | scriptless [no-external-production-consumer]",
        "@openclinxr/foo | testOnlySym [no-external-production-consumer]",
      ]);
      expect(scan.strictViolationsFollowingReExports.map(strictRow)).toEqual([
        "@openclinxr/foo | commentOnly [no-external-production-consumer]",
        "@openclinxr/foo | localOnly [no-external-production-consumer]",
        "@openclinxr/foo | neverUsed [no-external-production-consumer]",
        "@openclinxr/foo | phantom [no-external-production-consumer]",
        "@openclinxr/foo | reExportOnly [no-external-production-consumer]",
        "@openclinxr/foo | scriptless [no-external-production-consumer]",
        "@openclinxr/foo | testOnlySym [no-external-production-consumer]",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("published signatures credit the types they name (RI25 temp fixture)", () => {
  it("credits parameter, return and field types of published declarations transitively, but not body-only or internal-only types", () => {
    const root = mkdtempSync(join(tmpdir(), `public-interfaces-signature-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-extracted-packages.json",
        JSON.stringify({ extractedPackages: ["@openclinxr/foo"] }),
      );
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/foo/src/index.ts",
        [
          `export type SigReturn = { v: number };`,
          `export type SigParam = { v: number };`,
          `export type BodyOnly = { v: number };`,
          `export type InternalSigOnly = { v: number };`,
          `export type FieldType = { v: number };`,
          `export type OuterType = { f: FieldType };`,
          `export type SelfRef = { child?: SelfRef };`,
          `export function pubFn(input: SigParam): SigReturn {`,
          `  const local: BodyOnly = { v: input.v };`,
          `  return { v: local.v };`,
          `}`,
          `function internalFn(input: InternalSigOnly): number { return input.v; }`,
          `export const internalResult = internalFn({ v: 1 });`,
          `export const neverUsedConst = 1;`,
          `import type { ExternalParam } from "./external.js";`,
          `import defValue from "./def.js";`,
          `export function pubUsesImport(input: ExternalParam): SigReturn { return { v: input.v }; }`,
          `export function pubUsesDef(input: typeof defValue): SigReturn { return { v: input.v }; }`,
          ``,
        ].join("\n"),
      );
      write(
        "packages/openclinxr/foo/src/index.test.ts",
        `import type { BodyOnly, InternalSigOnly, SigReturn } from "@openclinxr/foo";\nexport const seen: SigReturn[] = [];\nexport const seenInternal: InternalSigOnly[] = [];\nexport const seenBody: BodyOnly[] = [];\n`,
      );
      write(
        "packages/openclinxr/bar/package.json",
        JSON.stringify({
          name: "@openclinxr/bar",
          dependencies: { "@openclinxr/foo": "workspace:*" },
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr/bar/src/index.ts",
        `import { pubFn } from "@openclinxr/foo";\nexport const barValue = pubFn({ v: 1 }).v;\n`,
      );

      const scan = scanPublicInterfaces(root);
      const row = (r: { packageName: string; symbol: string }): string =>
        formatBaselineRow(r.packageName, r.symbol);
      // Gated lists are unchanged by the credit: SigReturn still has only a
      // test consumer there, and SigParam has none at all.
      expect(scan.testOnly.map(row)).toContain("@openclinxr/foo | SigReturn");
      expect(scan.unused.map(row)).toContain("@openclinxr/foo | SigParam");
      // Following lists: pubFn's parameter and return types and OuterType's
      // field type are used by their published signatures; the body-only
      // type and the internal function's parameter type are not.
      expect(scan.testOnlyFollowingReExports.map(row)).toEqual([
        "@openclinxr/foo | BodyOnly",
        "@openclinxr/foo | InternalSigOnly",
      ]);
      expect(scan.unusedFollowingReExports.map(row)).toEqual([
        "@openclinxr/bar | barValue",
        "@openclinxr/foo | internalResult",
        "@openclinxr/foo | neverUsedConst",
        "@openclinxr/foo | OuterType",
        "@openclinxr/foo | pubUsesDef",
        "@openclinxr/foo | pubUsesImport",
        "@openclinxr/foo | SelfRef",
      ]);
      const strictRow = (v: { packageName: string; symbol: string | null; reason: string }): string =>
        `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`} [${v.reason}]`;
      expect(scan.strictViolationsFollowingReExports.map(strictRow)).toEqual([
        "@openclinxr/foo | BodyOnly [no-external-production-consumer]",
        "@openclinxr/foo | internalResult [no-external-production-consumer]",
        "@openclinxr/foo | InternalSigOnly [no-external-production-consumer]",
        "@openclinxr/foo | neverUsedConst [no-external-production-consumer]",
        "@openclinxr/foo | OuterType [no-external-production-consumer]",
        "@openclinxr/foo | pubUsesDef [no-external-production-consumer]",
        "@openclinxr/foo | pubUsesImport [no-external-production-consumer]",
        "@openclinxr/foo | SelfRef [no-external-production-consumer]",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("architecture-rules archunit-tests as consumers (RI11 step 6)", () => {
  it("archunit-tests files count as consumers of @architecture-rules-lib/* names", () => {
    const root = mkdtempSync(join(tmpdir(), `ri11-step6-lib-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-extracted-packages.json",
        JSON.stringify({ extractedPackages: ["@architecture-rules-lib/part"] }),
      );
      write(
        "packages/openclinxr-verification/architecture-rules/package.json",
        JSON.stringify({ name: "@openclinxr/architecture-rules" }),
      );
      write(
        "packages/openclinxr-verification/architecture-rules-lib/part/package.json",
        JSON.stringify({
          name: "@architecture-rules-lib/part",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write(
        "packages/openclinxr-verification/architecture-rules-lib/part/src/index.ts",
        `export const partValue = 1;\n`,
      );
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/rule.test.ts",
        `import { partValue } from "@architecture-rules-lib/part";\nexport const seen = partValue;\n`,
      );
      const scan = scanPublicInterfaces(root);
      expect(
        scan.extractedViolations.filter((v) => v.packageName === "@architecture-rules-lib/part"),
      ).toEqual([]);
      expect(scan.testOnly.map((r) => `${r.packageName} | ${r.symbol}`)).not.toContain(
        "@architecture-rules-lib/part | partValue",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("archunit-tests files stay tests for every other package", () => {
    const root = mkdtempSync(join(tmpdir(), `ri11-step6-other-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-extracted-packages.json",
        JSON.stringify({ extractedPackages: ["@openclinxr/foo"] }),
      );
      write(
        "packages/openclinxr-verification/architecture-rules/package.json",
        JSON.stringify({ name: "@openclinxr/architecture-rules" }),
      );
      write(
        "packages/openclinxr/foo/package.json",
        JSON.stringify({
          name: "@openclinxr/foo",
          exports: { ".": { "openclinxr-source": "./src/index.ts" } },
        }),
      );
      write("packages/openclinxr/foo/src/index.ts", `export const fooValue = 1;\n`);
      write(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/rule.test.ts",
        `import { fooValue } from "@openclinxr/foo";\nexport const seen = fooValue;\n`,
      );
      const scan = scanPublicInterfaces(root);
      const rows = scan.extractedViolations.map(
        (v) => `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`} [${v.reason}]`,
      );
      expect(rows).toContain("@openclinxr/foo | fooValue [no-external-production-consumer]");
      expect(rows).toContain("@openclinxr/foo [declared-package-not-consumed-by-production]");
      expect(scan.testOnly.map((r) => `${r.packageName} | ${r.symbol}`)).toContain(
        "@openclinxr/foo | fooValue",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
