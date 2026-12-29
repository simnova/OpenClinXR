import { humanoidDialogueDurationMs as packageHumanoidDialogueDurationMs } from "@openclinxr/xr-humanoid-animation";
import type { ActorDialogueSpeechDeps } from "@xr-actor-dialogue-lib/initial-dialogue";

export function humanoidDialogueDurationMs(
  deps: Pick<ActorDialogueSpeechDeps, "reviewCaptureMode">,
  phonemeCount: number,
): number {
  return packageHumanoidDialogueDurationMs(phonemeCount, deps.reviewCaptureMode());
}
