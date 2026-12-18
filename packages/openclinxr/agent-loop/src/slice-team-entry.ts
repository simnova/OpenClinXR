/** Public subpath entry: keep-only re-exports. Implementation: ./slice-team.js */

export type {
  DoneWhenCheck,
  SliceBrief,
  SliceHandoff,
  SliceTeamTemplate,
} from "./slice-team.js";
export {
  buildTeamSpawnReport,
  formatTeamSpawnBrief,
  materializeBriefFromTemplate,
  sliceBriefPath,
  sliceHandoffPath,
  sliceRootDir,
  verifySliceBrief,
} from "./slice-team.js";
