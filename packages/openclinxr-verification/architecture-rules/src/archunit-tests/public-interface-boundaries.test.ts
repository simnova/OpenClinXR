import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  baselineDrift,
  fileCycleKey,
  formatBaselineRow,
  isTestFilePath,
  parseBaselineRows,
} from "@architecture-rules-lib/source-scan";
import {
  REPO_ROOT,
  existingPackagesGrowth,
  ownerLibViolations,
  packageInternalsImports,
  parseExistingPackages,
  parseExtractedPackages,
  scanPublicInterfaces,
  withLibRoots,
  workspacePackages,
} from "@architecture-rules-lib/checks";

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
 * `sampleHumanoidBlinkSchedule` from `isolated-eye-motion-entry.ts`; its clause-A row
 * left the baseline in RI24, when this scan began reading the inline module scripts
 * of HTML files under `apps/` and `packages/` (the isolated-subject lab is a real
 * consumer there), so the row went honestly rather than by exemption.
 * New-package ceiling 4 (was 5 in the earlier draft, with the interval published).
 *
 * RI25 RE-EXPORT READING (enforced for clause A). Clause A's two its below
 * now read the following-re-exports lists (`testOnlyFollowingReExports`,
 * `unusedFollowingReExports`): export-from never counts there, and
 * import-then-re-export counts only when the local binding is referenced
 * elsewhere, while a downstream import through a re-export still resolves
 * to the origin. RI24 measured 65 test-only and 47 unused under that
 * reading; RI25 resolved every name that was not a feature without a user
 * (signature-named types are credited by the scan itself, proven on temp
 * fixtures in the checks part), leaving exactly the baselined rows in
 * `public-interface-test-only-exports.baseline.txt` and
 * `public-interface-unused-exports.baseline.txt`, each waiting for a real
 * production use. The strict-(b)/(c) following lists stay advisory: they
 * also flag symbols with internal production use inside their strict
 * package, which clause A does not refuse; the strict clause below keeps
 * the gated reading with zero tolerance, and the baseline guard in it
 * requires every baselined strict-package row to also appear in the
 * advisory strict list.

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
 * `package-internals-stay-behind-the-exports-map.test.ts`); and HTML scripts with
 * a `src` attribute or a non-module `type` (inline module scripts are read).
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
    const current = scan.testOnlyFollowingReExports.map((row) => formatBaselineRow(row.packageName, row.symbol));
    const baseline = parseBaselineRows(baselineText(TEST_ONLY_BASELINE));
    const { added, stale } = baselineDrift(current, baseline);
    const show = (rows: string[]) =>
      rows
        .map((row) => {
          const hit = scan.testOnlyFollowingReExports.find((r) => formatBaselineRow(r.packageName, r.symbol) === row);
          return hit === undefined ? row : `${row} (tests: ${hit.testConsumers.join(", ")})`;
        })
        .join("\n  ");
    expect(
      added,
      `New test-only published symbols (imported by tests, by no non-test file, following re-exports). Test through\n` +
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
    const current = scan.unusedFollowingReExports.map((row) => formatBaselineRow(row.packageName, row.symbol));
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
    expect(
      existingPackagesGrowth(existing.existingPackages.length, existing.packageCountCeiling),
      "the existing-packages manifest must not have grown",
    ).toBeNull();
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
    // RI25: a clause-A baseline row may name a strict package only when the
    // advisory strict list also flags that symbol with no external
    // production consumer following re-exports — i.e. a feature without a
    // user waiting for a real use, recorded in the baseline header. A
    // strict symbol that gains an external production consumer leaves the
    // following lists and its baseline row fails as stale in clause A.
    const strictSet = new Set(scan.strictPackages);
    const advisoryStrictRows = new Set(
      scan.strictViolationsFollowingReExports
        .filter((v) => v.symbol !== null)
        .map((v) => formatBaselineRow(v.packageName, v.symbol ?? "")),
    );
    const baselined = [
      ...parseBaselineRows(baselineText(TEST_ONLY_BASELINE)),
      ...parseBaselineRows(baselineText(UNUSED_BASELINE)),
    ].filter((row) => strictSet.has(row.split(" | ")[0] ?? "") && !advisoryStrictRows.has(row));
    expect(
      baselined,
      `Baselined strict-package rows that the advisory strict list does not flag\n` +
        `with no external production consumer following re-exports. Rows:\n  ${baselined.join("\n  ")}`,
    ).toEqual([]);
  });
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


});
