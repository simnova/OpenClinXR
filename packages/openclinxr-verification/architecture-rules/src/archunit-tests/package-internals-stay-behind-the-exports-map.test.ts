import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../checks/entrypoint-imports-resolve.js";
import { packageInternalsImports } from "../checks/package-internals-imports.js";

/**
 * A workspace package is consumed through its name and `exports` map, never by a relative path
 * into its files. See `package-internals-imports.ts` for what is counted and why.
 *
 * MEASURED 2026-12-17 (surface S1: 142 bypass rows converted by name, plus the factory-table
 * `rest/dist` dynamic import): 98 relative imports cross into another package. 90 are in
 * `tools/`, which has no package.json of its own. The other 8 are in package and app tests
 * (`*.test.*`, `tests/`). Package and app source outside tests has 0. It
 * had 3 before this change, all in `motion-compiler`: two imports of `asset-registry`'s
 * `pose-bone-resolver.ts`, which the package already exported from its root, and one of
 * `scenario-fixtures`' `touch-response-clip.ts`, which the package did not export, from a package
 * `motion-compiler` did not declare as a dependency.
 *
 * Clause 1 is a zero: production code in one package cannot bind to another package's private
 * files. Clause 2 is a shrink-only ratchet on the total (tests and tools), because the
 * remaining sites cannot move in one change. Lower the ceiling when a change removes some.
 *
 * PROBED 2026-12-18 (surface S3 re-probe; the 2026-12-17 probe's 242 > 241 numbers predated
 * the S1/S2 conversions that brought the count to the current ceiling). Planted
 * `import { resolvePoseBone } from "../../../asset-registry/src/pose-bone-resolver.js";` back
 * into `packages/openclinxr/motion-compiler/src/regions/region-anchors.ts`: clause 1 failed and
 * named the file, the specifier and `packages/openclinxr/asset-registry`, and clause 2 failed at
 * 33 > 32 (the planted row over the `CEILING` below). Reverted: both green.
 *
 * PROBED 2026-12-18 (surface S9). Same plant back into `region-anchors.ts`: clause 1 failed
 * naming the file, the specifier and `packages/openclinxr/asset-registry`, and clause 2 failed
 * at 21 > 20 (the planted row over the `CEILING` below). Reverted: both green.
 *
 * NOT TESTED: imports through a `paths` alias or a bare specifier (TypeScript and Node enforce
 * the exports map there), a specifier built at runtime, a `require()` call, and files outside
 * `apps/`, `packages/` and `tools/`.
 */

/** Measured 2026-12-18 (surface S9: 12 of the 15 non-hair rows resolved — 7 BYPASS, 2 PROMOTE rows on one promotion, 3 RELOCATE rows on one test move; 3 KEEP rows remain with reasons in the S9 RESULT): 20. SHRINK ONLY. */
const CEILING = 20;

const isTestFile = (file: string): boolean => /\.(?:test|spec)\.[cm]?tsx?$/u.test(file) || /(?:^|\/)tests?\//u.test(file);

describe("package internals stay behind the exports map", () => {
  const rows = packageInternalsImports(REPO_ROOT);
  const show = (list: typeof rows) => list.map((r) => `${r.file} -> ${r.specifier} (${r.targetPackage})`).join("\n  ");

  it("package and app source outside tests imports no other package's files by relative path", () => {
    const production = rows.filter((r) => !r.file.startsWith("tools/") && !isTestFile(r.file));
    expect(
      production,
      `Import these through the package name; add the module to that package's index or exports map\n` +
        `and declare the dependency in package.json and tsconfig references.\n  ${show(production)}`,
    ).toEqual([]);
  });

  it("does not grow the number of relative imports across package boundaries", () => {
    expect(
      rows.length,
      `Relative imports into another package rose above the ${CEILING} recorded on 2026-12-18.\n` +
        `Use the package name and its exports map.\n  ${show(rows.slice(0, 40))}`,
    ).toBeLessThanOrEqual(CEILING);
  });
});
