import type { HumanoidAnimationObserver } from "@openclinxr/xr-humanoid-animation";
import { recordMouthGazePoseComparatorEvidence } from "./mouth-gaze-pose-comparator-evidence.js";
import { writeHumanoidSpeechFrameEvidence } from "./speech-evidence.js";

/**
 * The evidence implementation of core's `HumanoidAnimationObserver` port
 * (surface S6). A composition root that wants the window speech/comparator
 * evidence registers this on its `HumanoidAnimationRuntimeContext`
 * (`animationObserver`); core calls the port and never imports this package.
 * Without registration the evidence writes simply do not happen and the
 * animation runtime is unchanged.
 */
export function createHumanoidAnimationEvidenceObserver(): HumanoidAnimationObserver {
  return {
    onSpeechFrame: (sample) => {
      writeHumanoidSpeechFrameEvidence(
        sample.speech,
        sample.viseme,
        sample.openness,
        sample.expressionState,
        sample.eyeMotion,
        sample.effWeights,
        sample.activeDialogueTurnRef,
        sample.liveSource,
        sample.nowMs,
        sample.roundWeights,
      );
    },
    onMouthGazePoseComparator: (sample) => {
      recordMouthGazePoseComparatorEvidence(sample);
    },
  };
}
