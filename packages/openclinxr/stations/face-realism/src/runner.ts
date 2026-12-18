/**
 * Face-realism station contract: the runner factory-stations binds plus the
 * stage entry points the station evidence sidecar replays.
 *
 * Every name here is consumed: factory-stations binds faceRealismRunner;
 * `@openclinxr/station-face-realism-evidence` binds the rest. No name the
 * sidecar needs lives off this subpath, so no `./evidence-face` seam exists.
 */
export {
  faceRealismRunner,
  runReplayChain,
} from "./run.js";

export { stage4OutputStem } from "./stages-b.js";

