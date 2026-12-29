import { describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  duplicateExportedNames,
  exportSurfaceViolations,
  formatDuplicateExportedNames,
  loadExportCeilings,
  packageExportSurface,
} from "@architecture-rules-lib/checks";

/**
 * No workspace package may publish more exported names than its ceiling, and every
 * workspace package must have a ceiling. See `package-export-surface.ts` for what is
 * counted and why.
 *
 * MEASURED 2026-12-17/18 (surface S3). Before the unused-export removal the same checker
 * count was 2,000 across these 76 packages (1,988 across the 68 `packages/` roots the
 * surface script enumerated, plus 12 in the two apps with an `exports` map); about 420
 * distinct package names had no importer outside their own package. 321 counted names
 * were removed (315 distinct; 13 root definitions in `@openclinxr/asset-registry`,
 * `@openclinxr/ui-route-admin` and `@openclinxr/xr-sync-client` stayed published because
 * their own tests import them from the defining entry file), leaving 1,679. The ceilings
 * in each package's `export-ceiling.json` are those measured counts: raising one is the
 * deliberate act this test exists to force, and lowering one when a removal lands keeps
 * the ratchet tight.
 * `@openclinxr/xr-scene` keeps today's count (44) untouched: that package belongs to
 * another lane (FORBID in the S3 brief), so no name was removed from it here.
 * Hair landing (2026-12-18) raised xr-scene 44 → 45 for `caseHairPigmentForActor` on
 * `./strand-hair`, imported by `@openclinxr/xr-asset-loading` (generated-loaders.ts) to pass
 * the case's hair pigment to the strand loader.
 * S1 hair station (2026-12-19) raised factory-stations 42 → 44 for `planHairGenerate` +
 * `runHairGenerate`, imported by `tools/openclinxr/asset-pipeline/hair/hair-station-cli.ts`
 * (outside the package) as the one-command hair_generate CLI.
 * Surface S4 (2026-12-18) then split rest's scenario-promotion harness (12 names, 756 src
 * lines) into the new `@openclinxr/rest-promotion-harness` side-car: rest 99 → 87, harness
 * ceiling 12. Surface S6 (2026-12-18) split xr-humanoid-animation's evidence writers
 * (3 names) into `@openclinxr/xr-humanoid-animation-evidence` (ceiling 4) and lowered
 * xr-humanoid-animation 40 → 38 (the `HumanoidAnimationObserver` port type replaces them).
 * Surface S8 (2026-12-18) then removed every name published by more than one entry
 * (61 checker-measured duplicates; the one-entry-per-name test below was RED on that
 * tree listing all 61). Ceilings lowered by exactly the removed duplicate
 * publications: config-vitest 9 → 4, domain 26 → 25, factory-station-core 43 → 39,
 * factory-stations 45 → 42, png-measure 3 → 2, rest 87 → 83, scenario-fixtures
 * 38 → 30, ui-route-shared 12 → 11, ui-shared 45 → 42, xr-dialogue 110 → 76,
 * xr-pose 31 → 30, xr-sync-client 23 → 19.
 *
 * Feature-owned ceilings: each package's ceiling now lives in the `export-ceiling.json`
 * beside its `package.json` (`{ "ceiling": <number>, "notes": "<rationale>" }`, loaded by
 * `loadExportCeilings`), with the per-package rationale that used to sit beside the entry
 * in a centralized map preserved in `notes`. Raising a ceiling means editing only that
 * package's own file, so parallel lanes adding exports to different packages no longer
 * collide in this test. A missing or invalid `export-ceiling.json` fails this test.
 *
 * PROBED 2026-12-18. Appended `export const s3ProbeDummyExport = 1;` to
 * `packages/openclinxr/telemetry/src/index.ts`: this test failed with
 * `@openclinxr/telemetry: 12 exported name(s) exceeds its ceiling of 11`. Reverted
 * (file restored byte-for-byte): green again, 3/3.
 *
 * PROBED 2026-12-18 (S8). Re-added `export { decodePng } from "./decode-png.js";` to
 * `packages/openclinxr/png-measure/src/evidence-png.ts` (a second entry): the
 * one-entry-per-name test failed listing
 * `@openclinxr/png-measure: "decodePng" is published by ".", "./evidence-png"`.
 * Reverted: green again, 5/5.
 *
 * NOT TESTED: whether a published name has a consumer (the ceiling only refuses growth;
 * S3's removal pass is what tied the counts to actual external use), names reached only
 * through inference, and runtime string references to export names.
 */

describe("package export surface stays within its ceiling", () => {
  it("every workspace package is at or under its ceiling, and present in the map", () => {
    const { ceilings, errors } = loadExportCeilings(REPO_ROOT);
    expect(
      errors,
      `Every workspace package must have a valid export-ceiling.json beside its package.json.\n` +
        `Add or fix the file named below: { "ceiling": <non-negative integer>, "notes": "<rationale>" }.\n  ${errors.join("\n  ")}`,
    ).toEqual([]);
    const violations = exportSurfaceViolations(packageExportSurface(REPO_ROOT), ceilings);
    expect(
      violations,
      `A package published more exported names than its ceiling, or is missing its ceiling.\n` +
        `Remove the unused export (tests must go through a public interface, never an internal\n` +
        `file), extract genuinely consumed functionality into a strict new package with its own\n` +
        `public interface consumed in production, or raise the ceiling deliberately in that\n` +
        `package's export-ceiling.json with a consumer outside the package.\n  ${violations.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every workspace package publishes each name from exactly one entry (S8, 2026-12-18)", () => {
    const duplicates = duplicateExportedNames(REPO_ROOT);
    const lines = formatDuplicateExportedNames(duplicates);
    expect(
      lines,
      `A name is published by more than one entry of its package; pick the canonical entry\n` +
        `(the subpath whose module family it belongs to, else root), remove it from the others,\n` +
        `and repoint importers to the canonical entry.\n  ${lines.join("\n  ")}`,
    ).toEqual([]);
  });


});
