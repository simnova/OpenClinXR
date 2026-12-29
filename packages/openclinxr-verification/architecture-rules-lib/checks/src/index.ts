/**
 * Public interface of @architecture-rules-lib/checks.
 *
 * The architecture checker implementations extracted from
 * `@openclinxr/architecture-rules` (RI11): repo-wide scans, convention
 * checks and the describe-wrapper suites its archunit-tests invoke. Only
 * names a rule test uses to check the repo are published (the archunit
 * tests count as consumers of `@architecture-rules-lib/*` names);
 * individual helpers behind a published caller (checkerExportSets,
 * parseExportCeiling, findDuplicateExportedNames,
 * crossPackageFsReadsInTests, the per-check decision/markdown functions
 * behind their wrappers) stay unpublished in their modules. Pure
 * source-text primitives live in `@architecture-rules-lib/source-scan`.
 */
export {
  APP_IMPORT_INVERSION_FREEZE,
  FACTORY_SCAN_ROOTS,
  detectFactoryAppImportInversions,
} from "./factory-app-import-inversion.js";
export {
  COMPOSITION_ROOT_APP_BUDGETS,
  KEBAB_CASE_APP_ROOTS,
  VALIDATION_SEPARATION_FREEZE,
  checkAppFileNaming,
  checkAppSourceBudgets,
  checkValidationSeparation,
  measureAppSource,
} from "./composition-root-conventions.js";
export {
  coreImportsVerification,
  formatCoreImportsVerification,
} from "./core-does-not-import-verification.js";
export { describeDecisionInvariantTests } from "./test-suites/decision-invariants.js";
export { REPO_ROOT, unresolvedEntrypointImports } from "./entrypoint-imports-resolve.js";
export { describeMarkdownReferenceTests } from "./test-suites/markdown-references.js";
export { ownerLibViolations, withLibRoots } from "./owner-lib-packages.js";
export {
  duplicateExportedNames,
  exportSurfaceViolations,
  formatDuplicateExportedNames,
  loadExportCeilings,
  packageExportSurface,
  workspacePackages,
} from "./package-export-surface.js";
export { packageInternalsImports } from "./package-internals-imports.js";
export { collectPaidProviderPolicyFiles } from "./paid-provider-scan.js";
export {
  existingPackagesGrowth,
  parseExistingPackages,
  parseExtractedPackages,
  scanPublicInterfaces,
} from "./public-interfaces.js";
export {
  checkStationRoleBoundaries,
  parseStationManifest,
  scanWorkspaceStationRoles,
  type StationPackage,
} from "./station-role-boundaries.js";
export { checkTsconfigConventions } from "./tsconfig-conventions.js";
export { describeTsconfigConventionTests } from "./test-suites/tsconfig-conventions.js";
export { checkVitestConfigsUseCellixShared } from "./vitest-config-conventions.js";
export {
  assessDataRow,
  assessReader,
  assessReaderCompares,
  mapProblem,
  nodeDiskFS,
  REASON_EMPTY_MAP,
  resolveDiskRelative,
  type ReaderTraceFS,
} from "./reader-trace/index.js";
