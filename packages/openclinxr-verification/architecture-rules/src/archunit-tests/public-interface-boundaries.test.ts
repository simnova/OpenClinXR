import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../checks/entrypoint-imports-resolve.js";
import { ownerLibViolations, withLibRoots } from "../checks/owner-lib-packages.js";
import { workspacePackages } from "../checks/package-export-surface.js";
import { packageInternalsImports } from "../checks/package-internals-imports.js";
import {
  baselineDrift,
  crossPackageFsReadsInTests,
  existingPackagesGrowth,
  fileCycleKey,
  findCrossPackageFsReadsInSource,
  formatBaselineRow,
  isTestFilePath,
  parseBaselineRows,
  parseExistingPackages,
  parseExtractedPackages,
  parseModuleStatements,
  scanPublicInterfaces,
  stronglyConnectedComponents,
  testReachesInsideOwnPackageInSource,
} from "../checks/public-interfaces.js";

/**
 * Published symbols are a public interface, not a test pantry: a symbol only tests
 * import must not be published (clause A), another package (or `tools/`) may only reach
 * a workspace package through its name and `exports` map (clause B), and neither
 * packages nor files may form import cycles beyond the baselined ones (clause C2). See
 * `public-interfaces.ts` for the precise counting rules. This test is picked up by spine
 * unit (every `packages/` test file) and by `pnpm architecture` (archunit-tests glob),
 * so neither spine nor workflow files needed touching.
 *
 * MEASURED 2026-12-27 (IS85 landing; AST/checker scan in `public-interfaces.ts`, cross-
 * checked against the read-only regex analysis in logs-is85; counts updated 2026-12-27
 * after the final pilot correction below). Checker-published rows:
 * 1,703 before the pilots, 1,696 after them, 1,700 after the extracted-package split
 * pilot below (+5 published by the new package, -1 interval row leaving
 * `@openclinxr/xr-humanoid-animation`), 1,699 after the review fix below (-1
 * `humanoidBlinkIntervalMs` row leaving the new package's publication too), 1,706 after
 * an intermediate restoration (+7 rows restored to the two pilot packages' public
 * entries), and 1,699 again after the final pilot correction below (the 7 unpublished
 * again; 3,190 files scanned). Clause A test-only: 144 before the pilots, 137 after
 * them, 136 after the split and review fix (the `humanoidBlinkIntervalMs` row left with
 * the extracted module and never returned; the augmented `sampleHumanoidBlinkSchedule`
 * row stays, see below), 143 after the intermediate restoration, and 136 after the final
 * correction (the 7 pilot rows removed from the baseline with the symbols unpublished);
 * clause A unused: 8; clause B bare deep/unpublished: 0; clause C2 package cycles: 0
 * in both graphs; clause C2 file cycles: 31 SCCs / 139 files, set-identical to the
 * analysis scanner's production-graph list; strict-package violations: 0; strict
 * packages detected automatically: `@xr-humanoid-animation-lib/eye-schedule` only (the
 * one workspace package under `packages/` absent from the 78-name existing manifest).

 * The 144/8 differ from the regex analysis (139 test-only / 10 unused) for identified
 * reasons, each spot-checked against the tree: the AST parser sees a production import
 * in `apps/ui-xr/src/main.ts` (a comment inside the import clause) that the regex
 * scanner missed, un-flagging its 14 `@openclinxr/xr-station` symbols; it also follows
 * re-exports to origin, so 20 symbols the regex credited to a publishing barrel
 * (`@openclinxr/shared-schemas`, `@openclinxr/scenario-fixtures`,
 * `@openclinxr/xr-dialogue` lip tables, `@openclinxr/xr-runtime-state`) are test-only
 * here — none has a non-test import consumer, only origin-internal use and test imports;
 * and 2 "unused" analysis rows (`runReplayChain`, `AdminAssembledExamReplayProjection`)
 * have production import consumers the regex missed. The checker counts 1,703 published
 * names where the regex counted 1,701 (the known delta in `@openclinxr/asset-registry`
 * and `@openclinxr/graphql`).

 * PILOTS, FINAL CORRECTION 2026-12-27 (reviews of PR #815): the first pilots unpublished
 * 7 symbols and pointed the packages' own tests at internal files
 * (`@openclinxr/session-state`'s 6 persistence-spike symbols via `./session-core.js`;
 * `@cellix/provider-contracts`' audit validator via `./provider-audit-validation.js`).
 * An intermediate correction then republished all 7 and pointed the tests at the public
 * entries again. Both shapes were rejected: tests may not depend on internals that exist
 * only for testing, artificial production consumers must not be invented to justify
 * test-only exports, and republishing test-only symbols merely restores the clause-A
 * rows the pilots removed. Investigation found no production use of any of the 7 inside
 * its own package or elsewhere (the same-named functions in
 * `@openclinxr/multi-actor-state-spike` and `@openclinxr/shared-schemas` are distinct
 * origins, themselves test-only/baselined; no non-test file in `apps/`/`packages/`/
 * `tools/` imports the 7 from these two packages), so neither set qualifies for a
 * consumed-in-production split. FINAL OUTCOME: the 7 stay INTERNAL and unpublished —
 * session-state's 6 remain implemented in `session-core.ts` but are no longer re-exported
 * from its entrypoint (`public-api.json` and `consumes.json` updated to match, ceiling
 * 34 -> 28), and provider-contracts' audit validator remains implemented in the internal
 * `provider-audit-validation.ts` module, not published from its entrypoint (ceiling
 * 11 -> 10; the pilot's deletions of the unexported, uncalled audit wrappers and their
 * unused type aliases stay deleted). Neither pilot test imports any of the 7 from any
 * module: session-state's clinical-event validation, provenance and private-payload
 * redaction are now covered through the public `projectDurableClinicalEventForReview`
 * (production-consumed by `@openclinxr/data-mongodb`) by constructing records directly,
 * and provider-contracts' audit structural constraints through the public
 * `ProviderAuditRecordSchema`. Assertions that only exercised behaviour unreachable
 * through production public behaviour (the in-memory spike store's idempotency,
 * ordering and cloning, actor-turn/emotional-state store validation, the persistence
 * spike/strategy/spatial updates, and the audit validator's semantic nonblank rule) were
 * removed — itemised in `logs-is85/pilot-internal-report.md`. The 7 clause-A baseline
 * rows are removed with the symbols. The shrink-only baseline still shrinks whenever a
 * row is genuinely fixed by consuming the symbol in production, extracting consumed
 * functionality into a strict new package with its own public interface, or unpublishing
 * a symbol nothing uses (tests must then go through a public interface, never an
 * internal file).
 *
 * SPLIT PILOT (functional decomposition, 2026-12-27): the conversational eye schedule
 * moved out of `@openclinxr/xr-humanoid-animation` into the new secondary package
 * `@xr-humanoid-animation-lib/eye-schedule` (declared in
 * `public-interface-extracted-packages.json`, and — since the correction below —
 * detected as new automatically because it is absent from the existing-packages
 * manifest; no declaration would be needed today). Its entry publishes exactly the four
 * symbols production consumes: `HumanoidConversationEyeState`,
 * `humanoidEyeSchedulePhaseMs`, `sampleHumanoidBlinkSchedule` and
 * `sampleHumanoidGazeBout` (all consumed by xr-humanoid-animation production code).
 * `humanoidBlinkIntervalMs` is deliberately NOT published: it has no consumer outside
 * the implementation module (called there by `humanoidEyeSchedulePhaseMs` and
 * `sampleHumanoidBlinkSchedule`), so publishing it would fail clause E(b) — an earlier
 * draft manufactured a face-rig runtime-cue consumer for it, which the review fix
 * removed (the cue is identical to origin/main; only face-rig's import path changed).
 * Blink constants, the raw rate, the raw blink-interval and raw bout-duration
 * derivations and the sample types stay unpublished in the implementation module; the
 * moved test derives bout durations and blink end times from the public
 * `sampleHumanoidGazeBout`/`sampleHumanoidBlinkSchedule` outputs (walking `durationMs` /
 * binary-searching the sampled `blinkIndex` transition) instead of the raw derivations,
 * and the ui-xr isolated-eye test derives its blink peaks and ends the same way from the
 * augmented sampler it already imports from xr-humanoid-animation, so apps/ui-xr no
 * longer depends on the new package at all. xr-humanoid-animation stopped publishing
 * `humanoidBlinkIntervalMs` (ceiling 40 -> 39) but keeps publishing the augmented
 * `sampleHumanoidBlinkSchedule` from `isolated-eye-motion-entry.ts` (its clause-A row
 * stays baselined: the isolated-subject lab in apps/ui-xr reaches it through the
 * augmented properties, and the HTML lab page is outside this AST scan).
 * New-package ceiling 4 (was 5 in the earlier draft, with the interval published).

 * CLAUSE C1 (tests reaching inside their own package), MEASURED 2026-12-28 (TI1).
 * A test file of any package under `packages/` may import that package's non-test
 * source files by relative path only if it is listed in the shrink-only baseline
 * `public-interface-tests-reaching-inside.baseline.txt` (one repo-relative path per
 * line, sorted; `parseBaselineRows` / `baselineDrift`): a new reaching-inside test
 * fails with "import by package name, or move the logic into a smaller package", and
 * a listed file that no longer reaches inside (or no longer exists) fails as stale,
 * so the baseline only shrinks. Importing another test file, a `*.test-support.ts`
 * file or a fixture (fixture in the target path) by relative path is not a
 * violation. The tests whose own-package imports are all published symbols were
 * converted in the same change, so they read the built package. What stays listed
 * needs an unpublished name, mocks (`vi.mock`) or fixtures its own source, uses
 * namespace/default/dynamic access the public names do not cover, or belongs to
 * telemetry (the workspace-architecture telemetry rule forbids any `@openclinxr/`
 * string under that package). Clause A above is unchanged and
 * still applies however a test reaches a symbol: a symbol only tests consume must
 * not be published, and a fix must never point a test at an internal file to unpublish
 * a symbol (the pilots above). For NEW/strict packages there is no baseline room:
 * clause E(a) below bans internal-file test imports outright.

 * FUNCTIONAL DECOMPOSITION + AUTOMATIC STRICT RULE FOR NEW PACKAGES (Patrick,
 * 2026-12-27; automatic rule added in the PR #815 correction). When tests need real
 * functionality inside a package, the preferred remediation is extracting that
 * functionality into a separate (secondary) package with its own public interface:
 * the original package imports and consumes the new package in production, and tests
 * may remain against the new package's public interface. Secondary subpath exports
 * on the existing package are NOT the preferred mechanism and exempt nothing. Every
 * newly created package is held to the strict rules automatically — no declaration
 * needed: a workspace package under `packages/` whose name is absent from
 * `public-interface-existing-packages.json` (the 78 workspace packages generated from
 * 4ea1071b5, origin/main before this PR) is NEW and strict. The manifest is
 * shrink-only: its `packageCountCeiling` is pinned to 76 here as well as in the file,
 * so adding a name to grandfather a package fails (`existing-packages-manifest-grew`,
 * or the pinned-ceiling cross-check); removing a name is allowed only when its
 * package is deleted. The manual declaration in
 * `public-interface-extracted-packages.json` is kept (declared packages are strict
 * too) but is not required. Strict clauses (E(a)-(c) below), zero tolerance, no
 * baseline: (a) its own tests and any other package's tests import it only through
 * its public interface, never internal files by relative path (the scan resolves a
 * relative specifier to its owner package by path, so relative-path imports cannot
 * dodge the rule) and never through a deep/unpublished bare specifier; (b) every
 * published symbol is consumed by non-test code of another package/app/`tools/` —
 * test-only, self-only or no consumption fails and cannot be baselined; (c) a strict
 * package must be imported by non-test code of another workspace package/app — a
 * new package with no production consumer from another package/app fails, and a
 * declared package must also exist. Splitting must not become a way to expose
 * test-only internals; do not add artificial production consumers to justify
 * test-only exports. Arbitrary internal-file imports across packages and exports
 * that exist only for testing remain prohibited.

 * LOOPHOLE GUARD. Re-exporting internals as new public subpaths does not satisfy this
 * test: baseline rows are keyed by package + symbol (never subpath), so re-publishing a
 * baselined symbol under a new subpath changes nothing, and a new symbol consumed only
 * by tests is a new clause-A row that fails until it is unpublished or earns a real
 * non-test consumer. The per-package export ceiling is the second lock: the new subpath
 * raises the checker's count for that package and needs a deliberate ceiling edit in
 * that package's own `export-ceiling.json` before this test is even reached.

 * SHRINKING A BASELINE. Fix the violation properly — give the symbol a real non-test
 * consumer, extract genuinely consumed functionality into a separate package with its
 * own public interface consumed in production (strict rules above), unpublish a symbol
 * nothing uses, remove the deep import, or break the cycle — then delete its baseline
 * row in the same change. Never "fix" a row by pointing tests at an internal file.
 * A stale row fails exactly like a new violation, so the baselines only move down.

 * PROBED 2026-12-27. (1) Added `export const is85ProbeOnlyForTests` to
 * `@openclinxr/telemetry`'s entry and imported it only in `telemetry.test.ts`: clause A
 * failed naming `@openclinxr/telemetry | is85ProbeOnlyForTests (tests:
 * packages/openclinxr/telemetry/src/telemetry.test.ts)`. Reverted byte-for-byte from a
 * backup: green again. (2) Added a temporary `tools/is85-probe-deep.ts` importing
 * `@openclinxr/domain/src/station-state.js`: clause B-bare failed naming the file, the
 * specifier, `@openclinxr/domain` and `deep-src-or-dist`. Deleted: green again.
 * (3) Extracted-package probes on `@xr-humanoid-animation-lib/eye-schedule` (follow-up,
 * 2026-12-27): adding `is85ProbeOnlyForTests` to its entry, imported only by its own
 * test, failed clause A and clause E(b) naming
 * `@xr-humanoid-animation-lib/eye-schedule | is85ProbeOnlyForTests
 * [no-external-production-consumer]`; separately, importing
 * `humanoidGazeBoutDurationMs` from `./conversational-eye-schedule.js` in its test
 * failed clause E(a) naming the test file, the relative specifier and
 * `test-imports-internal-file`. Both reverted byte-for-byte from backups
 * (sha256-verified): green again.
 * (4) Automatic-new-package probes (correction, 2026-12-27): created a temporary
 * `@openclinxr/is85-probe-new-package` (absent from both manifests, no declaration)
 * publishing `is85ProbeOnlyForTests`/`is85ProbeUsedInternally`, with its test importing
 * the former by package name and `is85ProbeInternal` from `./internal.js`: clause A
 * failed on both rows and clause E failed with all four strict violations
 * (`declared-package-not-consumed-by-production`, both symbols
 * `[no-external-production-consumer]`, `[test-imports-internal-file]` naming
 * `./internal.js`). Then added its name to the existing-packages manifest (79 names
 * over the ceiling of 78): clause E failed `expected 79 to be less than or equal to 78`
 * (and the scan emits `existing-packages-manifest-grew`, fixture-proven below).
 * Probe directory deleted and manifest restored byte-for-byte (sha256-verified):
 * green again. Stale-baseline failure is covered directly by the `baselineDrift` unit
 * tests below and by the temp-fixture scan. Runtime (heavy slot, machine load varying):
 * this file alone 3.87s vitest Duration in the final-correction run (3,190 files scanned,
 * 1,699 published rows); earlier correction-run and landing measurements were 3.58s,
 * 3.79s/3.86s, then 3.42s/3.17s standalone — see logs-is85 reports for tables.
 * (5) Clause-C1 probe (TI1, 2026-12-28): changed the converted
 * `packages/openclinxr/xr-sync-client/src/client-connect.test.ts` import back from
 * `@openclinxr/xr-sync-client` to `./client-connect.js`: this file failed only the
 * clause-C1 test, exit 1, naming that one added file. Restored byte-for-byte from
 * HEAD (`git checkout`): green again (26 tests).

 * NOT TESTED: symbols reached only through inference; runtime string references and
 * runtime-built specifiers (clause C1 likewise counts only literal relative
 * specifiers in imports, dynamic imports and `vi.mock`/`vi.doMock` calls);
 * `require()`; import-type queries; packages with no
 * `exports` map (they publish nothing to clause A); wildcard `exports` entries for
 * clause A (none exist today); and the relative half of clause B beyond the production
 * clause below (its shrink-only total ceiling stays in
 * `package-internals-stay-behind-the-exports-map.test.ts`); and non-TypeScript
 * consumers such as HTML pages (the isolated-subject lab reaches the augmented
 * blink sampler from HTML, which this AST scan does not read).
 */

const ARCH_TESTS_DIR = join(
  REPO_ROOT,
  "packages/openclinxr-verification/architecture-rules/src/archunit-tests",
);
const TEST_ONLY_BASELINE = join(ARCH_TESTS_DIR, "public-interface-test-only-exports.baseline.txt");
const UNUSED_BASELINE = join(ARCH_TESTS_DIR, "public-interface-unused-exports.baseline.txt");
const FILE_CYCLES_BASELINE = join(ARCH_TESTS_DIR, "public-interface-file-cycles.baseline.json");
const TESTS_REACHING_INSIDE_BASELINE = join(
  ARCH_TESTS_DIR,
  "public-interface-tests-reaching-inside.baseline.txt",
);
const EXTRACTED_PACKAGES_DECLARATION = join(ARCH_TESTS_DIR, "public-interface-extracted-packages.json");
const EXISTING_PACKAGES_MANIFEST = join(ARCH_TESTS_DIR, "public-interface-existing-packages.json");
/** Baseline count pinned in `public-interface-existing-packages.json` (4ea1071b5). */
const EXISTING_PACKAGES_COUNT_CEILING = 76;

function baselineText(path: string): string {
  return readFileSync(path, "utf8");
}

describe("public interfaces (clauses A / B-bare / C1 / C2 / D / E-strict-new-packages)", () => {
  const scan = scanPublicInterfaces(REPO_ROOT);

  it("clause A: no published symbol is consumed only by tests, beyond the shrink-only baseline", () => {
    const current = scan.testOnly.map((row) => formatBaselineRow(row.packageName, row.symbol));
    const baseline = parseBaselineRows(baselineText(TEST_ONLY_BASELINE));
    const { added, stale } = baselineDrift(current, baseline);
    const show = (rows: string[]) =>
      rows
        .map((row) => {
          const hit = scan.testOnly.find((r) => formatBaselineRow(r.packageName, r.symbol) === row);
          return hit === undefined ? row : `${row} (tests: ${hit.testConsumers.join(", ")})`;
        })
        .join("\n  ");
    expect(
      added,
      `New test-only published symbols (imported by tests, by no non-test file). Test through\n` +
        `the public interface: give the symbol a real non-test consumer, extract genuinely\n` +
        `consumed functionality into a separate package with its own public interface consumed\n` +
        `in production, or unpublish a symbol nothing uses — never point tests at an internal\n` +
        `file. Do not just add a baseline row without a dated reason.\n  ${show(added)}`,
    ).toEqual([]);
    expect(
      stale,
      `Baseline rows that no longer violate — delete them in this change so the baseline\n` +
        `only shrinks.\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("clause A: no published symbol is unused, beyond its own shrink-only baseline", () => {
    const current = scan.unused.map((row) => formatBaselineRow(row.packageName, row.symbol));
    const baseline = parseBaselineRows(baselineText(UNUSED_BASELINE));
    const { added, stale } = baselineDrift(current, baseline);
    expect(
      added,
      `New published symbols with no consumer at all. Unpublish them (tests must go through\n` +
        `a public interface, never an internal file) or consume them in production.\n  ${added.join("\n  ")}`,
    ).toEqual([]);
    expect(
      stale,
      `Unused baseline rows that no longer hold — delete them in this change.\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("clause B (bare): no bare specifier reaches another workspace package's src/dist or an unpublished subpath", () => {
    const lines = scan.bareViolations.map(
      (v) => `${v.file} -> ${v.specifier} (${v.targetPackage}, ${v.reason})`,
    );
    expect(
      lines,
      `Reach the package through its name and exports map: publish the subpath in the\n` +
        `target package.json (with a deliberate export-ceiling edit) or import the\n` +
        `published entry instead.\n  ${lines.join("\n  ")}`,
    ).toEqual([]);
  });

  it("clause B (declared): a package lists every workspace package it imports, in code and in tests", () => {
    // The root package.json links every package, so an undeclared import still resolves. Turborepo
    // cannot see it, though: it may build in the wrong order or reuse a stale pass.
    expect(scan.undeclaredDependencies, "add the package to dependencies or devDependencies").toEqual([]);
  });

  it("clause B (relative half, reused): production code imports no other package's files by relative path", () => {
    const rows = packageInternalsImports(REPO_ROOT);
    const production = rows.filter((r) => !r.file.startsWith("tools/") && !isTestFilePath(r.file));
    const show = production.map((r) => `${r.file} -> ${r.specifier} (${r.targetPackage})`).join("\n  ");
    expect(
      production,
      `Import these through the package name and its exports map (the full shrink-only\n` +
        `relative ceiling stays in package-internals-stay-behind-the-exports-map.test.ts).\n  ${show}`,
    ).toEqual([]);
  });

  it("clause C2: package-level import cycles are zero in the import graph and in package.json dependencies", () => {
    expect(
      scan.packageImportCycles,
      `Workspace import graph has package cycles; break the back-edge by moving the\n` +
        `shared contract down a tier.\n  ${scan.packageImportCycles.map((c) => c.join(" <-> ")).join("\n  ")}`,
    ).toEqual([]);
    expect(
      scan.packageJsonCycles,
      `package.json dependency graph has cycles; align the manifests with the import\n` +
        `graph above.\n  ${scan.packageJsonCycles.map((c) => c.join(" <-> ")).join("\n  ")}`,
    ).toEqual([]);
  });

  it("clause C2: file-level cycles match the shrink-only SCC baseline exactly", () => {
    const current = scan.fileCycles.map(fileCycleKey);
    const baseline = (JSON.parse(baselineText(FILE_CYCLES_BASELINE)) as string[][]).map(fileCycleKey);
    const { added, stale } = baselineDrift(current, baseline);
    expect(
      added,
      `New or grown file import cycles (SCCs) in the production graph. Break the cycle,\n` +
        `or — only with a dated reason — add the exact new SCC below to the baseline.\n  ${added.join("\n  ")}`,
    ).toEqual([]);
    expect(
      stale,
      `Baseline SCCs that disappeared or shrank — update the baseline in this change so\n` +
        `it only shrinks.\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("clause D: tests do not read another workspace package's or app's source/manifest files by filesystem path (zero tolerance)", () => {
    const lines = scan.crossPackageFsReadViolations.map(
      (v) => `${v.file} -> ${v.fsFunction}(${v.targetPath}) [${v.targetPackage ?? "unknown"}]`,
    );
    expect(
      lines,
      `Cross-package filesystem source reads in tests bypass the public interface and\n` +
        `invalidate Turbo per-package caching. Assert through the dependency's public\n` +
        `interface, move the source-text check into the owning package, or move a\n` +
        `genuinely repo-wide invariant into architecture-rules.\n  ${lines.join("\n  ")}`,
    ).toEqual([]);
  });

  it("clause C1: tests import their own package's non-test source by relative path only from the shrink-only baseline", () => {
    const { added, stale } = baselineDrift(
      scan.testsReachingInsideOwnPackage,
      parseBaselineRows(baselineText(TESTS_REACHING_INSIDE_BASELINE)),
    );
    expect(
      added,
      `Tests reaching inside their own package by relative path are not in the shrink-only\n` +
        `baseline. Import by package name (or a published exports subpath) instead — tests\n` +
        `read the built package — or move the logic into a smaller package with its own\n` +
        `public interface. (Importing another test file, a *.test-support.ts file or a\n` +
        `fixture by relative path is allowed and does not count.)\n  ${added.join("\n  ")}`,
    ).toEqual([]);
    expect(
      stale,
      `Baseline rows whose test no longer reaches inside its own package, or no longer\n` +
        `exists — delete them in this change so the baseline only shrinks.\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("clauses E(a)-(c): strict packages (declared extracted + every new package automatically) obey the public-interface rules recursively, with no baseline", () => {
    // The scan reads the declaration and the existing-packages manifest itself;
    // cross-check both against the files on disk so a missing/malformed file or a
    // grown manifest cannot silently disable this clause.
    const declared = parseExtractedPackages(baselineText(EXTRACTED_PACKAGES_DECLARATION));
    expect(scan.extractedPackages).toEqual(declared);
    const existing = parseExistingPackages(baselineText(EXISTING_PACKAGES_MANIFEST));
    expect(scan.existingPackages).toEqual(existing.existingPackages);
    expect(scan.existingPackageCountCeiling).toBe(existing.packageCountCeiling);
    expect(
      existing.packageCountCeiling,
      `The existing-packages manifest is shrink-only: its ceiling is pinned to the 4ea1071b5 ` +
        `baseline count (${EXISTING_PACKAGES_COUNT_CEILING}). Raising it grandfathers a new package.\n  ${existing.packageCountCeiling}`,
    ).toBe(EXISTING_PACKAGES_COUNT_CEILING);
    expect(existing.existingPackages.length).toBeLessThanOrEqual(existing.packageCountCeiling);
    // The split pilot's package is new (absent from the manifest) and must be
    // detected automatically, with no declaration needed; pre-existing packages
    // (including the two pilots, whose test-only symbols are now unpublished) stay non-strict.
    expect(scan.strictPackages).toContain("@xr-humanoid-animation-lib/eye-schedule");
    expect(scan.strictPackages).not.toContain("@openclinxr/session-state");
    expect(scan.strictPackages).not.toContain("@cellix/provider-contracts");
    for (const name of declared) expect(scan.strictPackages).toContain(name);
    const lines = scan.extractedViolations.map(
      (v) =>
        `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`}${v.file === null ? "" : ` (${v.file} -> ${v.specifier ?? ""})`} [${v.reason}] ${v.detail}`,
    );
    expect(
      lines,
      `Strict packages must obey the public-interface rules recursively (Patrick 2026-12-27):\n` +
        `(a) tests import them only by package name / published subpath, never internal files\n` +
        `    (relative internal imports included — tests go through the public interface);\n` +
        `(b) every published symbol has a non-test consumer in another package/app/tools;\n` +
        `(c) every strict package is imported by non-test code of another package/app, and a\n` +
        `    declared package exists. New packages are strict automatically (absent from the\n` +
        `existing-packages manifest); that manifest is shrink-only and must not grow.\n` +
        `There is no baseline for strict packages — unpublish the symbol, consume it in\n` +
        `production, extract consumed functionality into a strict package, or stop declaring\n` +
        `the package. Never point tests at an internal file. Violations:\n  ${lines.join("\n  ")}`,
    ).toEqual([]);
    // Zero tolerance made explicit: no clause-A baseline row may name a strict package.
    const strictSet = new Set(scan.strictPackages);
    const baselined = [
      ...parseBaselineRows(baselineText(TEST_ONLY_BASELINE)),
      ...parseBaselineRows(baselineText(UNUSED_BASELINE)),
    ].filter((row) => strictSet.has(row.split(" | ")[0] ?? ""));
    expect(
      baselined,
      `Strict (new/declared) packages cannot be grandfathered into the shrink-only baselines. Rows:\n  ${baselined.join("\n  ")}`,
    ).toEqual([]);
  });
});

describe("public-interface checker logic (temp fixtures)", () => {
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
    const statements = parseModuleStatements(text, "fixture.ts");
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

  it("diffs baselines exactly: new rows and stale rows are both reported", () => {
    expect(baselineDrift(["a | x", "b | y"], ["b | y", "c | z"])).toEqual({
      added: ["a | x"],
      stale: ["c | z"],
    });
    expect(baselineDrift(["a | x"], ["a | x"])).toEqual({ added: [], stale: [] });
    expect(parseBaselineRows("# comment\n\nb | y\na | x\nb | y\n")).toEqual(["a | x", "b | y"]);
  });

  it("finds cycles with stronglyConnectedComponents and leaves acyclic graphs alone", () => {
    expect(
      stronglyConnectedComponents(
        new Map([
          ["a", ["b"]],
          ["b", ["a"]],
          ["c", ["a"]],
        ]),
      ),
    ).toEqual([["a", "b"]]);
    expect(stronglyConnectedComponents(new Map([["x", ["x"]]]))).toEqual([["x"]]);
    expect(
      stronglyConnectedComponents(
        new Map([
          ["a", ["b"]],
          ["b", ["c"]],
        ]),
      ),
    ).toEqual([]);
  });

  it("classifies test paths in apps, packages and tools", () => {
    expect(isTestFilePath("packages/openclinxr/foo/src/foo.test.ts")).toBe(true);
    expect(isTestFilePath("packages/openclinxr/foo/src/__tests__/foo.ts")).toBe(true);
    expect(isTestFilePath("tools/openclinxr/tool.test.ts")).toBe(true);
    expect(isTestFilePath("tools/openclinxr/tool.ts")).toBe(false);
    expect(isTestFilePath("apps/ui-xr/src/main.ts")).toBe(false);
  });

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
      write(
        "packages/openclinxr/foo/src/index.test.ts",
        `import { testOnly, usedOutside } from "./index.js";\nexport const seen = [testOnly, usedOutside];\n`,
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
        `import { internalOnly } from "./index.js";\nexport const internalSeen = internalOnly + 1;\n`,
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

  it("clause D: finds cross-package fs reads in a test but ignores own-package, temp, and ui-xr/public reads", () => {
    const dirs = [
      { dirRel: "apps/ui-xr", name: "@openclinxr/ui-xr" },
      { dirRel: "packages/openclinxr/foo", name: "@openclinxr/foo" },
      { dirRel: "packages/openclinxr/bar", name: "@openclinxr/bar" },
    ];
    const src = [
      `import { readFileSync, existsSync } from "node:fs";`,
      `import { join } from "node:path";`,
      `const own = readFileSync(join(__dirname, "./local-fixture.json"), "utf8");`,
      `const other = readFileSync(join(process.cwd(), "packages/openclinxr/bar/src/thing.ts"), "utf8");`,
      `const pub = existsSync("apps/ui-xr/public/xr-assets/room.glb");`,
      `const tmp = readFileSync("/tmp/scratch.txt", "utf8");`,
      `void own; void other; void pub; void tmp;`,
    ].join("\n");
    const hits = findCrossPackageFsReadsInSource(
      "packages/openclinxr/foo/src/foo.test.ts",
      src,
      "packages/openclinxr/foo",
      dirs,
    );
    expect(hits.map((h) => `${h.fsFunction}:${h.targetPath}:${h.targetPackage}`)).toEqual([
      "readFileSync:packages/openclinxr/bar/src/thing.ts:@openclinxr/bar",
    ]);
  });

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
      const dirs = [
        { dirRel: "packages/openclinxr/foo", name: "@openclinxr/foo" },
        { dirRel: "packages/openclinxr/bar", name: "@openclinxr/bar" },
      ];
      const violations = crossPackageFsReadsInTests(root, dirs);
      expect(violations.map((v) => `${v.file} -> ${v.targetPath}`)).toEqual([
        "packages/openclinxr/foo/src/foo.test.ts -> packages/openclinxr/bar/src/index.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("clause C1 helper: relative own-source imports count; package-name, test, test-support, fixture and asset imports do not", () => {
    const owner = "packages/openclinxr/foo";
    const file = "packages/openclinxr/foo/src/foo.test.ts";
    const reaches = (text: string) => testReachesInsideOwnPackageInSource(file, text, owner);
    expect(reaches(`import { helper } from "./helper.js";\n`)).toBe(true);
    expect(reaches(`import { helper } from "../helper.js";\n`)).toBe(true);
    expect(reaches(`import "./side-effect.js";\n`)).toBe(true);
    expect(reaches(`const loaded = import("./dyn.js");\nvoid loaded;\n`)).toBe(true);
    expect(reaches(`vi.mock("./helper.js", () => ({ helper: 1 }));\n`)).toBe(true);
    expect(reaches(`import { helper } from "@openclinxr/foo";\n`)).toBe(false);
    expect(reaches(`import { support } from "./foo.test-support.js";\n`)).toBe(false);
    expect(reaches(`import { fixture } from "./__fixtures__/data.js";\n`)).toBe(false);
    expect(reaches(`import { other } from "./other.test.js";\n`)).toBe(false);
    expect(reaches(`import { bar } from "../../bar/src/index.js";\n`)).toBe(false);
    expect(reaches(`import manifest from "../package.json" with { type: "json" };\nvoid manifest;\n`)).toBe(false);
    // Not a test file, or owner unknown: never a clause-C1 reach.
    expect(testReachesInsideOwnPackageInSource("packages/openclinxr/foo/src/helper.test-support.ts", `import { x } from "./index.js";\n`, owner)).toBe(false);
    expect(testReachesInsideOwnPackageInSource(file, `import { helper } from "./helper.js";\n`, null)).toBe(false);
  });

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

const libTemps: string[] = [];

function libRepo(changes: Record<string, unknown> = {}): { root: string; files: string[] } {
  const root = mkdtempSync(join(tmpdir(), "owner-lib-"));
  libTemps.push(root);
  const all: Record<string, unknown> = {
    "packages/openclinxr/rooms/package.json": { name: "@openclinxr/rooms", dependencies: { "@rooms-lib/cache": "workspace:*" } },
    "packages/openclinxr/rooms/src/index.ts": 'import { read } from "@rooms-lib/cache";\n',
    "packages/openclinxr/rooms-lib/cache/package.json": { name: "@rooms-lib/cache", private: true, dependencies: { "@rooms-lib/keys": "workspace:*" } },
    "packages/openclinxr/rooms-lib/cache/src/index.ts": 'export * from "@rooms-lib/keys";\n',
    "packages/openclinxr/rooms-lib/keys/package.json": { name: "@rooms-lib/keys", private: true },
    "packages/openclinxr/other/package.json": { name: "@openclinxr/other" },
    ...changes,
  };
  const files = Object.keys(all).filter((file) => all[file] !== undefined);
  for (const file of files) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    const value = all[file];
    writeFileSync(join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  }
  return { root, files };
}
const libCheck = (changes?: Record<string, unknown>): string[] => {
  const { root, files } = libRepo(changes);
  return ownerLibViolations(root, files);
};

afterEach(() => {
  for (const dir of libTemps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("only the owner uses a -lib package", () => {
  it("holds in this repo, where at least one owner has parts", () => {
    expect(ownerLibViolations(REPO_ROOT)).toEqual([]);
    expect(withLibRoots(REPO_ROOT, ["packages/openclinxr"]).length).toBeGreaterThan(1);
  });

  it("the other package checks see every part", () => {
    const names = workspacePackages(REPO_ROOT).map((pkg) => pkg.name);
    expect(names).toContain("@room-building-lib/stage-cache");
    expect(names).toContain("@station-mouth-registry-lib/executor");
  });

  it("lets the owner and its other parts use a part", () => {
    expect(libCheck()).toEqual([]);
  });

  it("refuses another package that declares or imports a part", () => {
    expect(libCheck({ "packages/openclinxr/other/package.json": { name: "@openclinxr/other", devDependencies: { "@rooms-lib/cache": "workspace:*" } } }))
      .toEqual(["packages/openclinxr/other/package.json: uses @rooms-lib/cache, which belongs to @openclinxr/rooms"]);
    expect(libCheck({ "packages/openclinxr/other/src/a.test.ts": 'const x = await import("@rooms-lib/keys");\n' }))
      .toEqual(["packages/openclinxr/other/src/a.test.ts: uses @rooms-lib/keys, which belongs to @openclinxr/rooms"]);
  });

  it("refuses a tool or app that imports a part", () => {
    expect(libCheck({ "tools/run.mjs": "import { read } from '@rooms-lib/cache';\n", "apps/web/package.json": { name: "@openclinxr/web", dependencies: { "@rooms-lib/keys": "workspace:*" } } }))
      .toEqual([
        "apps/web/package.json: uses @rooms-lib/keys, which belongs to @openclinxr/rooms",
        "tools/run.mjs: uses @rooms-lib/cache, which belongs to @openclinxr/rooms",
      ]);
  });

  it("refuses a multi-line import of a part", () => {
    expect(libCheck({ "tools/run.ts": 'import {\n  read,\n} from "@rooms-lib/cache";\n' })).toHaveLength(1);
  });

  it("refuses a part with no owner, the wrong name, or that is not private", () => {
    expect(libCheck({ "packages/openclinxr/lost-lib/a/package.json": { name: "@lost-lib/a", private: true } })).toEqual(["@lost-lib/a: no owner package at packages/openclinxr/lost"]);
    expect(libCheck({ "packages/openclinxr/rooms-lib/extra/package.json": { name: "@openclinxr/extra", private: true } }))
      .toEqual(["packages/openclinxr/rooms-lib/extra: named @openclinxr/extra, expected @rooms-lib/extra"]);
    expect(libCheck({ "packages/openclinxr/rooms-lib/keys/package.json": { name: "@rooms-lib/keys" } })).toEqual(["@rooms-lib/keys: must be private"]);
  });

  it("refuses a -lib folder that is itself a package", () => {
    expect(libCheck({ "packages/openclinxr/rooms-lib/package.json": { name: "@openclinxr/rooms-lib" } }))
      .toEqual(["packages/openclinxr/rooms-lib: a -lib folder only groups parts and must not be a package itself"]);
  });
});
