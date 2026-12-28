import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../checks/entrypoint-imports-resolve.js";
import { packageInternalsImports } from "../checks/package-internals-imports.js";
import {
  baselineDrift,
  fileCycleKey,
  formatBaselineRow,
  isTestFilePath,
  parseBaselineRows,
  parseExtractedPackages,
  parseModuleStatements,
  scanPublicInterfaces,
  stronglyConnectedComponents,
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
 * checked against the read-only regex analysis in logs-is85). Checker-published rows:
 * 1,703 before the pilots, 1,696 after them, 1,700 after the extracted-package split
 * pilot below (+5 published by the new package, -1 interval row leaving
 * `@openclinxr/xr-humanoid-animation`), 1,699 after the review fix below (-1
 * `humanoidBlinkIntervalMs` row leaving the new package's publication too). Clause A
 * test-only: 144 before the pilots, 137 after them, 136 after the split and still 136
 * after the review fix (the `humanoidBlinkIntervalMs` row left with the extracted
 * module and never returned; the augmented `sampleHumanoidBlinkSchedule` row stays, see
 * below);
 * clause A unused: 8; clause B bare deep/unpublished: 0; clause C2 package cycles: 0
 * in both graphs; clause C2 file cycles: 31 SCCs / 139 files, set-identical to the
 * analysis scanner's production-graph list; extracted-package violations: 0.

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

 * PILOTS LANDED WITH THIS TEST (proof the ratchet can shrink): `@openclinxr/session-state`
 * stopped publishing its 6 persistence-spike symbols from `src/index.ts` (its own test
 * now imports them from `./session-core.js`; ceiling 34 -> 28, `public-api.json`
 * updated). `@cellix/provider-contracts` moved `validateProviderAuditRecord` out of its
 * entrypoint to the package-internal `./provider-audit-validation.js` (its own test
 * imports it there; the two unexported, uncalled audit wrappers were deleted; ceiling
 * 11 -> 10). Exactly those 7 rows left the clause-A baseline, and nothing else moved:
 * no other consumer (apps, packages, tools, dynamic imports) referenced either set.
 * Both pilot packages' tests and typechecks pass (see implementation report).
 *
 * SPLIT PILOT (functional decomposition, 2026-12-27): the conversational eye schedule
 * moved out of `@openclinxr/xr-humanoid-animation` into the new secondary package
 * `@openclinxr/xr-humanoid-eye-schedule` (declared in
 * `public-interface-extracted-packages.json`). Its entry publishes exactly the four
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

 * CLAUSE C1, ADAPTED. IntentMeans also says tests must not import internal files
 * (`tests/` -> `../src/`). OpenClinXR does not gate that shape: the colocated convention
 * (`foo.test.ts` -> `./foo.js`, measured 1,290 sites / 757 files in the analysis) is how
 * tests avoid forcing test-only public exports, so banning it would *cause* clause-A
 * violations. The intent is enforced through clause A instead: however a test reaches a
 * symbol, if only tests consume it, it must not be published.

 * FUNCTIONAL DECOMPOSITION (Patrick, 2026-12-27). When tests need real functionality
 * inside a package, the preferred remediation is extracting that functionality into a
 * separate (secondary) package with its own public interface: the original package
 * imports and consumes the new package in production, and tests may remain against
 * the new package's public interface. Secondary subpath exports on the existing
 * package are NOT the preferred mechanism and exempt nothing. The extracted package
 * is held to the same rules recursively, with no exception for new packages
 * (clauses E(a)-(c) in the test below, declaration in
 * `public-interface-extracted-packages.json`): (a) its own tests and any other
 * package's tests import it only through its public interface, never internal files
 * by relative path; (b) every published symbol is consumed by non-test code of
 * another package/app/`tools/` — test-only or self-only consumption fails with zero
 * tolerance and cannot be added to the shrink-only baselines; (c) a declared package
 * must exist and be imported by non-test code of another workspace package/app.
 * Splitting must not become a way to expose test-only internals; this encourages
 * utility packages and reuse. Arbitrary internal-file imports across packages and
 * exports that exist only for testing remain prohibited.

 * LOOPHOLE GUARD. Re-exporting internals as new public subpaths does not satisfy this
 * test: baseline rows are keyed by package + symbol (never subpath), so re-publishing a
 * baselined symbol under a new subpath changes nothing, and a new symbol consumed only
 * by tests is a new clause-A row that fails until it is unpublished or earns a real
 * non-test consumer. The per-package export ceiling is the second lock: the new subpath
 * raises the checker's count for that package and needs a deliberate ceiling edit in
 * that package's own `export-ceiling.json` before this test is even reached.

 * SHRINKING A BASELINE. Fix the violation (unpublish the symbol and point tests at the
 * origin module, remove the deep import, break the cycle), then delete its baseline row
 * in the same change. A stale row fails exactly like a new violation, so the baselines
 * only move down.

 * PROBED 2026-12-27. (1) Added `export const is85ProbeOnlyForTests` to
 * `@openclinxr/telemetry`'s entry and imported it only in `telemetry.test.ts`: clause A
 * failed naming `@openclinxr/telemetry | is85ProbeOnlyForTests (tests:
 * packages/openclinxr/telemetry/src/telemetry.test.ts)`. Reverted byte-for-byte from a
 * backup: green again. (2) Added a temporary `tools/is85-probe-deep.ts` importing
 * `@openclinxr/domain/src/station-state.js`: clause B-bare failed naming the file, the
 * specifier, `@openclinxr/domain` and `deep-src-or-dist`. Deleted: green again.
 * (3) Extracted-package probes on `@openclinxr/xr-humanoid-eye-schedule` (follow-up,
 * 2026-12-27): adding `is85ProbeOnlyForTests` to its entry, imported only by its own
 * test, failed clause A and clause E(b) naming
 * `@openclinxr/xr-humanoid-eye-schedule | is85ProbeOnlyForTests
 * [no-external-production-consumer]`; separately, importing
 * `humanoidGazeBoutDurationMs` from `./conversational-eye-schedule.js` in its test
 * failed clause E(a) naming the test file, the relative specifier and
 * `test-imports-internal-file`. Both reverted byte-for-byte from backups
 * (sha256-verified): green again.
 * Stale-baseline failure is covered directly by the `baselineDrift` unit tests below
 * and by the temp-fixture scan. Runtime (heavy slot, machine load varying 30–57):
 * this file alone 3.79s and 3.86s vitest Duration post-optimization (the internal scan
 * is ~3s of it); the canonical turbo architecture suite ran 39.31s then 23.55s
 * Duration with this check added — see the IS85 implementation report for the full
 * measurement table and its caveats. Follow-up measurement (with the extracted
 * clauses and two extra fixture scans): 3.42s and 3.17s Duration standalone, wall
 * 5.01s / 4.06s; 3.32s on the post-probe re-run.

 * NOT TESTED: symbols reached only through inference; runtime string references and
 * runtime-built specifiers; `require()`; import-type queries; packages with no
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
const EXTRACTED_PACKAGES_DECLARATION = join(ARCH_TESTS_DIR, "public-interface-extracted-packages.json");

function baselineText(path: string): string {
  return readFileSync(path, "utf8");
}

describe("public interfaces (clauses A / B-bare / C2 / E-extracted)", () => {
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
      `New test-only published symbols (imported by tests, by no non-test file). Unpublish\n` +
        `the symbol and point the test at its origin module, or give it a real non-test\n` +
        `consumer. Do not just add a baseline row without a dated reason.\n  ${show(added)}`,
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
      `New published symbols with no consumer at all. Unpublish them (own tests import\n` +
        `the origin module) or consume them.\n  ${added.join("\n  ")}`,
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

  it("clauses E(a)-(c): declared extracted packages obey the same public-interface rules recursively, with no baseline", () => {
    // The scan reads the declaration itself; cross-check it against the file on disk so
    // a missing/malformed declaration cannot silently disable this clause.
    const declared = parseExtractedPackages(baselineText(EXTRACTED_PACKAGES_DECLARATION));
    expect(scan.extractedPackages).toEqual(declared);
    const lines = scan.extractedViolations.map(
      (v) =>
        `${v.packageName}${v.symbol === null ? "" : ` | ${v.symbol}`}${v.file === null ? "" : ` (${v.file} -> ${v.specifier ?? ""})`} [${v.reason}] ${v.detail}`,
    );
    expect(
      lines,
      `Extracted packages must obey the public-interface rules recursively (Patrick 2026-12-27):\n` +
        `(a) tests import them only by package name / published subpath, never internal files;\n` +
        `(b) every published symbol has a non-test consumer in another package/app/tools;\n` +
        `(c) every declared package exists and is imported by non-test code of another package/app.\n` +
        `There is no baseline for extracted packages — unpublish the symbol, consume it, or\n` +
        `stop declaring the package. Violations:\n  ${lines.join("\n  ")}`,
    ).toEqual([]);
    // Zero tolerance made explicit: no clause-A baseline row may name an extracted package.
    const extractedSet = new Set(declared);
    const baselined = [
      ...parseBaselineRows(baselineText(TEST_ONLY_BASELINE)),
      ...parseBaselineRows(baselineText(UNUSED_BASELINE)),
    ].filter((row) => extractedSet.has(row.split(" | ")[0] ?? ""));
    expect(
      baselined,
      `Extracted packages cannot be grandfathered into the shrink-only baselines. Rows:\n  ${baselined.join("\n  ")}`,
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
      // No declaration in this fixture: extracted enforcement stays inert.
      expect(scan.extractedPackages).toEqual([]);
      expect(scan.extractedViolations).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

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
});
