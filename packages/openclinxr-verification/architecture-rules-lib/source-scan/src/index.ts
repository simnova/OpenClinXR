/**
 * Public interface of @architecture-rules-lib/source-scan.
 *
 * Pure source-text primitives extracted from `@openclinxr/architecture-rules`
 * (RI11): AST module-statement parsing, the clause C1/C2/D per-file detectors
 * and baseline/graph helpers, plus station specifier extraction. Only names a
 * rule test uses to check the repo (architecture-rules archunit-tests, which
 * count as consumers of `@architecture-rules-lib/*` names) or the checks part
 * uses are published here; `parseModuleStatements` stays unpublished and is
 * exercised through the published `parseModuleRecord` and
 * `testReachesInsideOwnPackageInSource`.
 */
export {
  baselineDrift,
  fileCycleKey,
  formatBaselineRow,
  parseBaselineRows,
  stronglyConnectedComponents,
} from "./baselines-and-graph.js";
export {
  type CrossPackageFsReadViolation,
  findCrossPackageFsReadsInSource,
  testReachesInsideOwnPackageInSource,
} from "./cross-package-fs-reads.js";
export {
  isTestFilePath,
  type ModuleRecord,
  parseModuleRecord,
} from "./module-statements.js";
export { specifiersInSource, splitBareSpecifier } from "./specifiers.js";
