import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  duplicateExportedNames,
  exportSurfaceViolations,
  formatDuplicateExportedNames,
  loadExportCeilings,
} from "@architecture-rules-lib/checks";

/**
 * RI11: synthetic tests moved from architecture-rules
 * `package-export-surface-stays-within-its-ceiling.test.ts` into the owning
 * checks part. Same inputs and expected values, except parseExportCeiling
 * and findDuplicateExportedNames, which stay unpublished and are asserted
 * through the published loadExportCeilings / duplicateExportedNames.
 */
function ceilingsForFixture(exportCeilingJson: string | undefined) {
  const root = mkdtempSync(join(tmpdir(), `export-ceiling-${process.pid}-`));
  try {
    const dir = join(root, "packages/openclinxr/telemetry");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@openclinxr/telemetry" }));
    if (exportCeilingJson !== undefined) {
      writeFileSync(join(dir, "export-ceiling.json"), exportCeilingJson);
    }
    return loadExportCeilings(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("package export surface (synthetic fixtures)", () => {
  it("reports a planted fixture that exceeds a ceiling", () => {
    const violations = exportSurfaceViolations(new Map([["@openclinxr/telemetry", 12]]), {
      "@openclinxr/telemetry": 11,
    });
    expect(violations).toEqual([
      "@openclinxr/telemetry: 12 exported name(s) exceeds its ceiling of 11",
    ]);
  });

  it("finds a planted name published by two entries, and honours the exemption", () => {
    // RI11: asserted through the published duplicateExportedNames (which
    // calls the unpublished findDuplicateExportedNames) on a temp fixture
    // workspace; same package names, entries and expected line.
    const root = mkdtempSync(join(tmpdir(), `export-duplicates-${process.pid}-`));
    try {
      const write = (rel: string, content: string): void => {
        const abs = join(root, rel);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      };
      write(
        "packages/openclinxr/telemetry/package.json",
        JSON.stringify({
          name: "@openclinxr/telemetry",
          exports: {
            ".": { "openclinxr-source": "./src/index.ts" },
            "./span": { "openclinxr-source": "./src/span.ts" },
          },
        }),
      );
      write("packages/openclinxr/telemetry/src/index.ts", "export const log = 1;\nexport const span = 2;\n");
      write("packages/openclinxr/telemetry/src/span.ts", "export const span = 2;\n");
      write(
        "packages/openclinxr/xr-scene/package.json",
        JSON.stringify({
          name: "@openclinxr/xr-scene",
          exports: {
            ".": { "openclinxr-source": "./src/index.ts" },
            "./lod": { "openclinxr-source": "./src/lod.ts" },
          },
        }),
      );
      write("packages/openclinxr/xr-scene/src/index.ts", "export const mesh = 1;\n");
      write("packages/openclinxr/xr-scene/src/lod.ts", "export const mesh = 1;\n");
      const duplicates = duplicateExportedNames(root);
      expect(formatDuplicateExportedNames(duplicates)).toEqual([
        '@openclinxr/telemetry: "span" is published by ".", "./span"',
      ]);
      // The built-in xr-scene exemption: its duplicate never appears.
      expect(duplicates.map((d) => d.packageName)).toEqual(["@openclinxr/telemetry"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports a package missing from the ceiling map", () => {
    const violations = exportSurfaceViolations(new Map([["@openclinxr/new-package", 3]]), {});
    expect(violations).toEqual([
      "@openclinxr/new-package: 3 exported name(s) but no ceiling in export-ceiling.json — add one deliberately",
    ]);
  });

  it("reports a malformed or negative export-ceiling.json", () => {
    // RI11: asserted through the published loadExportCeilings (which calls
    // the unpublished parseExportCeiling); same JSON inputs, errors carry
    // the file path loadExportCeilings prefixes().
    expect(ceilingsForFixture("{not json").errors).toEqual([
      '@openclinxr/telemetry (packages/openclinxr/telemetry/export-ceiling.json): export-ceiling.json is malformed JSON — fix it to { "ceiling": <non-negative integer>, "notes": "<rationale>" }',
    ]);
    expect(
      ceilingsForFixture(JSON.stringify({ ceiling: -1, notes: "planted" })).errors,
    ).toEqual([
      '@openclinxr/telemetry (packages/openclinxr/telemetry/export-ceiling.json): export-ceiling.json "ceiling" must be a non-negative integer — got -1',
    ]);
    expect(
      ceilingsForFixture(JSON.stringify({ ceiling: 2.5, notes: "planted" })).errors,
    ).toEqual([
      '@openclinxr/telemetry (packages/openclinxr/telemetry/export-ceiling.json): export-ceiling.json "ceiling" must be a non-negative integer — got 2.5',
    ]);
    expect(ceilingsForFixture(JSON.stringify({ ceiling: 11, notes: "measured" }))).toEqual({
      ceilings: { "@openclinxr/telemetry": 11 },
      errors: [],
    });
  });

  it("reports a missing or malformed export-ceiling.json on disk", () => {
    expect(ceilingsForFixture(undefined)).toEqual({
      ceilings: {},
      errors: [expect.stringContaining("@openclinxr/telemetry: missing export-ceiling.json")],
    });
    expect(ceilingsForFixture("{not json").errors).toEqual([
      expect.stringContaining("export-ceiling.json is malformed JSON"),
    ]);
    expect(ceilingsForFixture(JSON.stringify({ ceiling: -1, notes: "planted" })).errors).toEqual([
      expect.stringContaining('"ceiling" must be a non-negative integer — got -1'),
    ]);
    expect(ceilingsForFixture(JSON.stringify({ ceiling: 11, notes: "measured" }))).toEqual({
      ceilings: { "@openclinxr/telemetry": 11 },
      errors: [],
    });
  });
});
