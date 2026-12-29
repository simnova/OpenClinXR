import type { GeneratedHumanoidAnimationSlot, HumanoidSpeechPlayback } from "@xr-humanoid-animation-lib/face-rig";

/**
 * The runtime-owned speech epoch and clock stamped on each slot root, moved out
 * of `speech-evidence.ts` in surface S6. These stamps are core BEHAVIOUR:
 * `openClinXrSpeechNowMs` is the clock `lip-seal-drive` and the dialogue speech
 * clock read to time lip seal and remaining speech, and
 * `openClinXrCurrentSpeechEpoch` is the per-slot speech state the animation
 * loop owns (pinned through the public loop by
 * `a-silent-humanoid-still-blinks.test.ts`). The window evidence record that
 * used to be written alongside the epoch stamp moved to the
 * `@openclinxr/xr-humanoid-animation-evidence` side-car behind the
 * `HumanoidAnimationObserver` port.
 */
export function syncHumanoidSpeechEpochClock(slot: GeneratedHumanoidAnimationSlot, nowMs: number): void {
  slot.root.userData["openClinXrSpeechNowMs"] = nowMs;
  const speech = slot.activeSpeech;
  if (!speech || (nowMs - speech.startedAtMs) >= speech.durationMs) {
    delete slot.root.userData["openClinXrCurrentSpeechEpoch"];
    return;
  }
  const epoch = slot.root.userData["openClinXrCurrentSpeechEpoch"] as { startedAtMs?: unknown } | undefined;
  if (epoch && epoch.startedAtMs !== speech.startedAtMs) delete slot.root.userData["openClinXrCurrentSpeechEpoch"];
}

export function stampHumanoidSpeechEpoch(
  slot: GeneratedHumanoidAnimationSlot,
  speech: HumanoidSpeechPlayback,
  viseme: string,
  openness: number,
  nowMs: number,
  activeDialogueTurnRef: unknown,
): void {
  slot.root.userData["openClinXrCurrentSpeechEpoch"] = {
    actorId: slot.actorId,
    speechActorId: speech.actorId,
    startedAtMs: speech.startedAtMs,
    durationMs: speech.durationMs,
    nowMs,
    currentViseme: viseme,
    currentMouthOpenness: Number(openness.toFixed(3)),
    turnRef: (activeDialogueTurnRef as unknown) ?? undefined,
  };
}
