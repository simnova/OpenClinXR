/**
 * Public interface of @openclinxr/case-authoring.
 *
 * Named lists, not `export *`. A star republishes a module wholesale, so a symbol added inside
 * becomes public with nobody deciding it should be. Extracted from
 * `@openclinxr/ui-route-admin` (SP1, 2026-12-28): the workbench, panels and new-case
 * builder in that package consume these symbols in production, and this package is strict
 * under the recursive public-interface rules (absent from the existing-packages manifest,
 * automatically new) — every name below must keep a non-test consumer outside this
 * package, and tests import this package only through this public entry. Internal types
 * and helpers (`ScenarioDraft`, `ScenarioAssetNeed`, `ScenarioActorFormValue`,
 * `ParseScenarioResult`, `toInteractionEmotion`, `isRecord`, `ScenarioListEntry`) stay in
 * their implementation modules unpublished: no non-test code outside this package names
 * them (consumers reach them only by inference from the published functions).
 */
export type { ScenarioFormValues } from "./case-authoring-model.js";
export {
  actorRoleOptions,
  assetTypeOptions,
  authoredEnvironment,
  caseAuthoringClaimBoundary,
  collectTouchResponseTraceTags,
  complianceRegionOptions,
  createActorDraft,
  createAssetNeedDraft,
  createEmptyScenarioDraft,
  createTouchResponseDraft,
  exportScenarioJson,
  habitusOptions,
  interactionEmotionOptions,
  mergeFormValuesIntoScenario,
  parseScenarioJson,
  scenarioStatusOptions,
  scenarioToFormValues,
  supportSurfaceOptions,
  touchResponseKindOptions,
  validateScenarioDraft,
} from "./case-authoring-model.js";
export {
  actorFormFromDraft,
  extractScenario,
  extractScenarioList,
  structuredCloneScenario,
} from "./case-authoring-io.js";
