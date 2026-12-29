import type { ActorTurnExecution, ActorTurnPlan } from "@openclinxr/shared-schemas";
import type { LearnerRuntimeAssetBundle, EncounterRuntimeDialogueTurn } from "@openclinxr/asset-registry/runtime-bundles";
import type { ActorTurnPlayerResult } from "@xr-dialogue-lib/actor-turn-playback";
import type { PreparedActorStartContext } from "./actor-audio-types.js";
export type CaseAudioEvidence = NonNullable<EncounterRuntimeDialogueTurn["actorAudio"]>;
export type CaseAudioApprovalRequest = Omit<CaseAudioEvidence, "plan" | "execution" | "artifacts"> & {
  actorId: string; turnId: string; planId: string; planVersion: number; planDigest: string; spokenText: string;
};
export type CaseAudioOptions = {
  fetchBytes?: (uri: string) => Promise<Uint8Array>;
  resolveApproval?: (request: Readonly<CaseAudioApprovalRequest>) => Promise<boolean>;
};
export type CaseAudioPreparation =
  | { kind: "verified"; selection: object }
  | { kind: "absent" }
  | { kind: "stale" }
  | { kind: "refused"; reason: string };
export type CaseAudioOutcome =
  | { kind: "audio_started"; player: ActorTurnPlayerResult }
  | { kind: "refused"; reason: string; player?: ActorTurnPlayerResult };
export type CaseAudioController = {
  select<T extends LearnerRuntimeAssetBundle>(bundle: T): T;
  bindPlan<T extends { plan: ActorTurnPlan; execution: ActorTurnExecution | null }>(consumed: T, traceTag: string): T;
  preload(plan: ActorTurnPlan): Promise<CaseAudioPreparation>;
  markGesture(traceTag?: string): Promise<void>;
  start(plan: ActorTurnPlan, execution: ActorTurnExecution | null, context: Pick<PreparedActorStartContext, "gazeTarget" | "req">): CaseAudioOutcome | null;
  /** Advance every playing coordinator from its audio position; called once per rendered frame. */
  tick(): void;
  /** Learner started speaking: stop the playing turn (audio, mouth, gaze) at once. */
  interrupt(): boolean;
  dispose(selection: object): { kind: "disposed" | "stale" } | { kind: "refused"; reason: string };
  snapshot(): { selected: boolean; verifiedCount: number; readyCount: number; reason: string | null };
};
