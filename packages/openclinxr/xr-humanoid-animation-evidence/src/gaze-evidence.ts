import type {
  HumanoidDialogueEmotionContext,
  HumanoidDialogueGazeTarget,
} from "@openclinxr/xr-humanoid-animation";
import type { HumanoidSpeechEvidence } from "@openclinxr/xr-runtime-state";

/**
 * Speech-evidence record builders, moved out of `@openclinxr/xr-humanoid-animation`
 * in surface S6. These build the `window.__openClinXrHumanoidSpeechEvidence`
 * record for review/trace/HUD; the animation runtime behaves identically without
 * them, which is why they live in this verification side-car and core never
 * imports this module. The gaze/speech DRIVES that used to share the core file
 * (`updateHumanoidGazeCue`, `humanoidDialogueDurationMs`, …) are core behaviour
 * and stayed behind in `@openclinxr/xr-humanoid-animation` (`speech-gaze-drive.ts`).
 */
export function buildHumanoidSpeechEvidence(
  actorId: string | null,
  assetId: string | null,
  text: string | null,
  phonemeSequence: string[],
  visemeSequence: string[],
  gazeTarget: HumanoidDialogueGazeTarget | null,
  emotionContext?: HumanoidDialogueEmotionContext,
  actorRuntimeRealismRequirement?: HumanoidSpeechEvidence["activeActorRuntimeRealismRequirement"],
): HumanoidSpeechEvidence {
  return {
    source: "local_dialogue_phoneme_viseme_mapping",
    activeActorId: actorId,
    activeAssetId: assetId,
    lastText: text,
    phonemeSequence,
    visemeSequence,
    emotionSource: emotionContext?.source,
    scenarioBaselineMood: emotionContext?.baselineMood,
    scenarioEmotionCueIds: emotionContext?.cueIds,
    activeActorRuntimeRealismRequirement: actorRuntimeRealismRequirement,
    activeActorRealismLaunchBadge: actorRuntimeRealismRequirement
      ? buildRuntimeActorRealismLaunchBadge(actorRuntimeRealismRequirement)
      : undefined,
    gazeTargetKind: gazeTarget?.kind ?? null,
    gazeTargetActorId: gazeTarget?.actorId ?? null,
    notEvidenceFor: [
      "clinical_speech_quality",
      "production_lip_sync",
      "production_eye_tracking",
      "scoring_validity",
    ],
  };
}

export function buildRuntimeActorRealismLaunchBadge(
  requirement: NonNullable<HumanoidSpeechEvidence["activeActorRuntimeRealismRequirement"]>,
): NonNullable<HumanoidSpeechEvidence["activeActorRealismLaunchBadge"]> {
  return {
    actorId: requirement.actorId,
    actorRole: requirement.role,
    status: "realismBlocked",
    blockers: [
      "actor_specific_humanoid_realism_gate_not_attached",
      "runtime_realism_evidence_not_attached_to_actor_badge",
      "humanoid_visual_qa_evidence_not_attached_to_actor_badge",
    ],
    claimBoundary: "case_defined_actor_realism_launch_badge_metadata_only",
  };
}
