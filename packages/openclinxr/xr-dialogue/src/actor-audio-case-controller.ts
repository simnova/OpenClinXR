import type { ActorTurnPlan, ActorTurnExecution } from "@openclinxr/shared-schemas";
import type { CaseAudioController, CaseAudioOptions, CaseAudioEvidence, CaseAudioOutcome } from "./actor-audio-case-types.js";
import { prepareCaseBytes, type VerifiedCaseBytes } from "./actor-audio-case-preparation.js";
import { caseEvidenceMatches } from "./actor-audio-case-admission.js";
import { registerOwnedLiveActorTurn, unregisterOwnedLiveActorTurn, type ActorTurnLiveSlot } from "@xr-dialogue-lib/actor-turn-playback";
import { coordinateActorTurnPlayback, type ActorTurnPlaybackCoordinator } from "@xr-dialogue-lib/actor-turn-coordination";
export type CaseAudioOwner = {
  activate(): Promise<void>;
  install(evidence: CaseAudioEvidence, bytes: VerifiedCaseBytes): object | null;
  remove(handle: object): boolean;
  begin(evidence: CaseAudioEvidence, entryHandle: object, context: Parameters<CaseAudioController["start"]>[2]): { kind: "audio_started"; handle: object } | { kind: "refused"; reason: string };
  inspect(handle: object, evidence: CaseAudioEvidence): boolean;
  compensate(handle: object): boolean;
  slotFor(actorId: string): (ActorTurnLiveSlot & { mediaPositionSeconds?: (() => number | null | undefined) | undefined }) | undefined;
};
type Entry = { token: object; evidence: CaseAudioEvidence; bytes: VerifiedCaseBytes; epoch: number; registeredPlan: ActorTurnPlan; registration: object | undefined; handle?: object | undefined; coordinator?: ActorTurnPlaybackCoordinator | undefined; playbackHandle?: object | undefined; audioSeconds?: number | undefined; audioPaused?: boolean | undefined };
export function createCaseAudioController(options: CaseAudioOptions | undefined, owner: CaseAudioOwner): CaseAudioController {
  let selected: Parameters<CaseAudioController["select"]>[0] | undefined;
  let epoch = 0;
  let reason: string | null = null;
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<Awaited<ReturnType<CaseAudioController["preload"]>>>>();
  const key = (p: ActorTurnPlan) => `${p.actorId}\0${p.planId}\0${p.turnId}\0${p.voiceId}`;
  const registrations: Array<{ plan: ActorTurnPlan; traceTag: string; handle: object }> = [];
  const bindings = new Map<string, string>();
  function descriptor(plan: ActorTurnPlan) {
    const all = selected?.sceneManifest.dialogueTurns ?? [];
    const tag = bindings.get(key(plan));
    if (tag) return all.find(t => t.traceTag === tag);
    const turns = all.filter(t => t.actorId === plan.actorId && t.text === plan.spokenText);
    return turns.length === 1 ? turns[0] : undefined;
  }
  async function preload(plan: ActorTurnPlan): Promise<Awaited<ReturnType<CaseAudioController["preload"]>>> {
    const turn = descriptor(plan);
    if (!turn?.actorAudio) return { kind: "absent" };
    const e = structuredClone(turn.actorAudio);
    const currentEpoch = epoch;
    if (!selected || turn.actorId !== plan.actorId || turn.text !== plan.spokenText || !caseEvidenceMatches(e, plan, selected.scenarioId, turn.traceTag)) return { kind: "refused", reason: "identity_mismatch" };
    const existing = entries.get(key(plan));
    if (existing && existing.epoch === epoch) return { kind: "verified", selection: existing.token };
    const inflight = pending.get(key(plan));
    if (inflight) return inflight;
    const task = (async () => {
      try {
        const bytes = await prepareCaseBytes(e, options);
        if (currentEpoch !== epoch) return { kind: "stale" as const };
        const entry: Entry = { token: Object.freeze({}), evidence: e, bytes, epoch, registeredPlan: turn.actorAudio!.plan, registration: registrations.find(r => r.plan === turn.actorAudio!.plan && r.traceTag === turn.traceTag)?.handle };
        entries.set(key(plan), entry); reason = null;
        return { kind: "verified" as const, selection: entry.token };
      } catch (error) {
        if (currentEpoch !== epoch) return { kind: "stale" as const };
        reason = error instanceof Error ? error.message : "preparation_failed";
        return { kind: "refused" as const, reason };
      } finally { if (currentEpoch === epoch) pending.delete(key(plan)); }
    })();
    pending.set(key(plan), task);
    return task;
  }
  return Object.freeze({
    select: bundle => {
      for (const entry of entries.values()) { entry.coordinator?.cleanup(); delete entry.coordinator; if (entry.handle) { if (!owner.remove(entry.handle)) { reason = "owned_stop_refusal"; throw Error(reason); } delete entry.handle; } }
      for (const registration of registrations) unregisterOwnedLiveActorTurn(registration.plan, registration.traceTag, registration.handle);
      registrations.length = 0;
      epoch++; selected = bundle; entries.clear(); pending.clear(); bindings.clear(); reason = null;
      for (const turn of bundle.sceneManifest.dialogueTurns) {
        const e = turn.actorAudio;
        if (e) bindings.set(key(e.plan), turn.traceTag);
        if (e && turn.actorId === e.plan.actorId && turn.text === e.plan.spokenText && caseEvidenceMatches(e, e.plan, bundle.scenarioId, turn.traceTag)) {
          const handle = registerOwnedLiveActorTurn(e.plan, e.execution, turn.traceTag);
          registrations.push({ plan: e.plan, traceTag: turn.traceTag, handle });
          bindings.set(key(e.plan), turn.traceTag);
          void preload(e.plan);
        }
      }
      return bundle;
    },
    bindPlan: (consumed, traceTag) => { bindings.set(key(consumed.plan), traceTag); void preload(consumed.plan); return consumed; },
    preload,
    markGesture: async () => {
      if (!selected || entries.size === 0) return;
      if (typeof navigator === "undefined" || navigator.userActivation?.isActive !== true) return;
      const currentEpoch = epoch;
      try { await owner.activate(); } catch { reason = "context_activation_failed"; return; }
      if (currentEpoch !== epoch) return;
      for (const entry of entries.values()) if (!entry.handle) {
        try { entry.handle = owner.install(entry.evidence, entry.bytes) ?? undefined; } catch { reason = "buffer_install_failed"; }
      }
    },
    start: (plan: ActorTurnPlan, execution: ActorTurnExecution | null, context): CaseAudioOutcome | null => {
      if (!selected || !descriptor(plan)?.actorAudio) return null;
      if (execution && (execution.planId !== plan.planId || execution.turnId !== plan.turnId)) return { kind: "refused", reason: "execution_join_mismatch" };
      if (execution?.interruption.kind === "truncated" || execution?.interruption.kind === "replaced") return { kind: "refused", reason: "cancelled" };
      const entry = entries.get(key(plan));
      if (!entry || !entry.handle || descriptor(plan)!.actorId !== plan.actorId || descriptor(plan)!.text !== plan.spokenText || !caseEvidenceMatches(entry.evidence, plan, selected.scenarioId, descriptor(plan)!.traceTag)) return { kind: "refused", reason: "not_ready" };
      let handle: object | undefined;
      let refusal = "adapter_failed";
      const liveSlot = owner.slotFor(entry.evidence.actorId);
      // A refused re-start must preserve the old owner speech: creating the new
      // coordinator cleans the previous one (rest face) before begin can refuse.
      const priorSpeech = entry.coordinator === undefined ? undefined : liveSlot?.activeSpeech;
      const priorEmotion = entry.coordinator === undefined ? undefined : liveSlot?.emotionExpression.targetEmotion;
      const coordinator = coordinateActorTurnPlayback(plan, execution, entry.evidence.artifacts, {
        audioClock: {
          clockKind: "synthetic_audio_time",
          headsetAudioLatencyUnmeasured: true,
          currentTimeSeconds: () => entry.audioSeconds ?? 0,
          pause: () => { entry.audioPaused = true; },
          resume: () => { entry.audioPaused = false; },
        },
        ...(liveSlot === undefined ? {} : { liveSlot }),
        adapters: {
          startAudio: () => { const result = owner.begin(entry.evidence, entry.handle!, context); if (result.kind === "refused") { refusal = result.reason; return false; } handle = result.handle; return true; },
          startViseme: () => Boolean(handle && owner.inspect(handle, entry.evidence)),
          startGaze: () => Boolean(handle && owner.inspect(handle, entry.evidence)),
          startEmotion: () => Boolean(handle && owner.inspect(handle, entry.evidence)),
        },
      });
      const player = coordinator.player;
      if (player.status !== "playing") {
        if (handle && !owner.compensate(handle)) refusal = "owned_stop_refusal";
        if (liveSlot !== undefined && priorSpeech !== undefined && liveSlot.activeSpeech !== priorSpeech) {
          liveSlot.activeSpeech = priorSpeech;
          if (priorEmotion !== undefined) liveSlot.emotionExpression.targetEmotion = priorEmotion;
        }
        return { kind: "refused", reason: refusal, player };
      }
      entry.coordinator = coordinator;
      entry.playbackHandle = handle;
      entry.audioSeconds = 0;
      entry.audioPaused = false;
      return { kind: "audio_started", player };
    },
    tick: () => {
      for (const entry of entries.values()) {
        const coordinator = entry.coordinator;
        if (!coordinator) continue;
        if (!entry.audioPaused) {
          const position = owner.slotFor(entry.evidence.actorId)?.mediaPositionSeconds?.();
          if (typeof position === "number") entry.audioSeconds = position;
        }
        coordinator.tick();
        if (coordinator.status === "completed" || coordinator.status === "interrupted") {
          delete entry.coordinator;
          entry.playbackHandle = undefined;
        }
      }
    },
    interrupt: () => {
      let interrupted = false;
      for (const entry of entries.values()) {
        const coordinator = entry.coordinator;
        if (!coordinator) continue;
        coordinator.interrupt("truncated");
        let stopped = true;
        if (entry.playbackHandle && !owner.compensate(entry.playbackHandle)) stopped = false;
        delete entry.coordinator;
        entry.playbackHandle = undefined;
        interrupted = interrupted || stopped;
      }
      return interrupted;
    },
    dispose: selection => {
      for (const [id, entry] of entries) if (entry.token === selection && entry.epoch === epoch) {
        entry.coordinator?.cleanup();
        if (entry.handle && !owner.remove(entry.handle)) return { kind: "refused", reason: "owned_stop_refusal" };
        unregisterOwnedLiveActorTurn(entry.registeredPlan, entry.evidence.traceTag, entry.registration);
        entries.delete(id); return { kind: "disposed" };
      }
      return { kind: "stale" };
    },
    snapshot: () => ({ selected: Boolean(selected), verifiedCount: entries.size, readyCount: Array.from(entries.values()).filter(e => e.handle).length, reason }),
  } satisfies CaseAudioController);
}
