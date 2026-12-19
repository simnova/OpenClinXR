/**
 * Recipe graph contract — the single declaration lives in
 * @openclinxr/factory-station-core/recipe-graph (browser-safe, types only).
 * This module is a keep-only re-export so tools keep importing ./types.js.
 */
export type {
  ArgparseDescription,
  ArgparseParam,
  ParamSource,
  RecipeEdge,
  RecipeGraph,
  RecipeNode,
  RecipeOutputDef,
  RecipeOutputKind,
  RecipeParamDryRunResponse,
  RecipeParamPickView,
  RecipeParamView,
  RecipeParamWriteResponse,
  RecipeRunNodeStatus,
  RecipeRunStartResponse,
  RecipeRunStatusResponse,
  RecipeScenarioSummary,
  RecipeStepDef,
} from "@openclinxr/factory-station-core/recipe-graph";
