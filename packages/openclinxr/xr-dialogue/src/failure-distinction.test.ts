import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActorTurnPlan } from "@openclinxr/shared-schemas";
import { createActorAudioRuntime } from "@openclinxr/xr-dialogue/actor-audio-runtime";
import {
  digestActorTurnPlan,
  playIdentityBoundActorTurn,
  type ActorTurnExecutionArtifacts,
} from "@xr-dialogue-lib/actor-turn-playback";
import { playFrozenActorTurn } from "@xr-dialogue-lib/actor-turn-playback";
import { requestUnscriptedLiveTurn } from "@openclinxr/xr-dialogue/package-actor-turn";

type LiveVoiceSocket = ReturnType<Parameters<typeof requestUnscriptedLiveTurn>[0]["openSocket"]>;
import { attachBakedCuesToSpeech } from "@openclinxr/xr-dialogue/package-actor-turn";

type BakedSpeechSlotLike = Parameters<typeof attachBakedCuesToSpeech>[0];

let planCounter = 0;

function plan(overrides: Partial<ActorTurnPlan> = {}): ActorTurnPlan {
  return {
    planId: "plan_failure_distinction",
    planVersion: 1,
    turnId: "turn_failure_distinction",
    stationRunId: `run_failure_distinction_${planCounter += 1}`,
    actorId: "patient_failure_distinction",
    respondingActorId: "patient_failure_distinction",
    turnIndex: 0,
    spokenText: "The inhaler is in my backpack.",
    spokenTextForTts: "The inhaler is in my backpack.",
    dialogueEmotionFrom: "neutral",
    dialogueEmotionTo: "anxious",
    somaticEmotion: null,
    eventKind: "learner_clinical_question",
    eventKindSource: "classifier",
    intensityBucket: "mid",
    ageBand: "child",
    performancePlanId: "perf_failure_distinction",
    facePresetId: "face.neutral",
    posePresetId: "pose.upright",
    gestureClipIds: [],
    prosody: { wrapTags: [], inlineTags: [], speed: 1, droppedTags: [] },
    voiceId: "voice_failure_distinction",
    languageProvenance: { fallbackUsed: false, providerId: "mock-model" },
    claimScope: "simulated_actor_behavior",
    notEvidenceFor: ["clinical_affect_inference", "empathy_score", "licensure"],
    ...overrides,
  };
}

function matchingArtifacts(value: ActorTurnPlan): ActorTurnExecutionArtifacts {
  const identity = {
    actorId: value.actorId,
    turnId: value.turnId,
    planDigest: digestActorTurnPlan(value),
  };
  return {
    audio: { ...identity, audioUri: "memory://failure.wav", durationMs: 1_000 },
    visemeCues: {
      ...identity,
      baker: "rhubarb",
      mouthCues: [{ start: 0, end: 0.1, value: "A" }],
    },
    gaze: { ...identity, gazeTargetKind: "learner_camera", gazeTargetActorId: null },
    emotion: {
      ...identity,
      from: value.dialogueEmotionFrom,
      to: value.dialogueEmotionTo,
    },
  };
}

describe("failure distinctions", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps adapter false separate from an adapter throw and records the thrown message", () => {
    const returnedFalse = playFrozenActorTurn(plan(), null, {
      adapters: { startVoice: () => false },
    });
    expect(returnedFalse.droppedModalities).toContainEqual({
      modality: "voice",
      reason: "adapter_failed",
    });

    const thrown = playFrozenActorTurn(
      plan({ planId: "plan_adapter_throw", turnId: "turn_adapter_throw" }),
      null,
      { adapters: { startVoice: () => { throw new Error("voice device exploded"); } } },
    );
    expect(thrown.droppedModalities).toContainEqual({
      modality: "voice",
      reason: "adapter_threw",
      errorMessage: "voice device exploded",
    });
  });

  it("keeps the identity-bound adapter artifact and thrown message", () => {
    const value = plan();
    const result = playIdentityBoundActorTurn(value, matchingArtifacts(value), {
      adapters: {
        startAudio: () => { throw new Error("audio graph rejected start"); },
        startViseme: () => true,
        startGaze: () => true,
        startEmotion: () => true,
      },
    });
    expect(result).toMatchObject({
      status: "blocked",
      reason: "adapter_threw",
      mismatchedArtifact: "audio",
    });
    expect(result).toHaveProperty("errorMessage", "audio graph rejected start");
  });

  it("distinguishes missing and replaced prepared speech from player failure", () => {
    const makeRuntime = (mode: "unavailable" | "replaced" | "player") => {
      const runtime = createActorAudioRuntime({
        developmentFixture: true,
        fixtureSearch: "?openclinxrSpeakFixture=1",
      });
      const slot: {
        activeSpeech?: { text: string; startedAtMs: number; durationMs: number };
        mediaPositionSeconds?: () => number | null;
        root: { traverse: () => void; userData: Record<string, unknown> };
      } = { root: { traverse: () => undefined, userData: {} } };
      const source = {
        playbackRate: { value: 1 },
        buffer: undefined as unknown,
        connect: () => undefined,
        start: () => {
          if (mode === "player") throw new Error("prepared-speech-unavailable");
          if (mode === "replaced" && slot.activeSpeech) slot.activeSpeech = { ...slot.activeSpeech };
        },
        stop: () => undefined,
        disconnect: () => undefined,
        onended: null as (() => void) | null,
      };
      const context = {
        currentTime: 0,
        state: "running",
        sampleRate: 22_050,
        createBufferSource: () => source,
      };
      runtime.diagnostics.installRuntime({
        getSlot: () => slot,
        triggerDialogue: ({ spokenText }) => {
          if (mode !== "unavailable") slot.activeSpeech = { text: spokenText, startedAtMs: 0, durationMs: 1_000 };
        },
        context,
        destination: {},
        entry: {
          scenarioId: "scenario_failure_distinction",
          actorId: "patient_failure_distinction",
          responseText: "Prepared line",
          runnerConversationTurn: 1,
          waveformSha256: "wave",
          cueSha256: "cue",
          buffer: { duration: 1, sampleRate: 22_050, length: 22_050 } as AudioBuffer,
          cues: [{ phoneme: "PP", atSecond: 0, durationSeconds: 0.1 }],
          decodedSampleRate: 22_050,
          decodedSampleCount: 22_050,
        },
      });
      return runtime.startPreparedActorTurnAudioOutcome({
        actorId: "patient_failure_distinction",
        spokenText: "Prepared line",
      });
    };

    expect(makeRuntime("unavailable")).toEqual({ kind: "refused", reason: "prepared_speech_unavailable" });
    expect(makeRuntime("replaced")).toEqual({ kind: "refused", reason: "prepared_speech_replaced" });
    expect(makeRuntime("player")).toEqual({ kind: "refused", reason: "playback_failed" });
  });

  it("does not report speech as started when nothing was prepared", () => {
    const runtime = createActorAudioRuntime({ developmentFixture: false });
    const request = { actorId: "patient_failure_distinction", spokenText: "Unprepared line" };
    expect(runtime.startPreparedActorTurnAudio(request)).toBe(false);
    expect(runtime.startPreparedActorTurnAudio({ ...request, contextState: "running", userActivated: true })).toBe(false);
  });

  it("catches asynchronous baked-cue attachment failures and warns only once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({ mouthCues: [{ start: 0, end: 0.1, value: "A" }] }),
    })));

    for (const text of ["First rejecting cue attachment", "Second rejecting cue attachment"]) {
      const speech = { text, startedAtMs: 0, durationMs: 1_000 };
      Object.defineProperty(speech, "bakedCues", {
        set: () => { throw new Error("speech no longer accepts cues"); },
      });
      const slot = {
        root: { traverse: () => undefined, userData: {} },
        activeSpeech: speech,
      } as BakedSpeechSlotLike;
      expect(attachBakedCuesToSpeech(slot, text, "scenario_failure_distinction")).toBe(false);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe("OpenClinXR baked mouth cue load failed");
  });

  it("counts malformed frames in a completed live turn", async () => {
    const value = plan();
    const socket: LiveVoiceSocket = {
      close: () => undefined,
      onmessage: null,
      onerror: null,
      send: () => {
        socket.onmessage?.({ data: "{not-json" });
        socket.onmessage?.({ data: new Uint8Array([1, 2, 3]).buffer });
        socket.onmessage?.({
          data: JSON.stringify({ type: "transcript.partial", word: "inhaler", startS: 0, endS: 0.1 }),
        });
        socket.onmessage?.({ data: JSON.stringify({ type: "voice.stopped", chunkCount: 1 }) });
      },
    };
    const result = await requestUnscriptedLiveTurn({
      request: {
        text: value.spokenText,
        stationRunId: value.stationRunId,
        actorId: value.actorId,
      },
      openSocket: () => socket,
      socketUrl: "ws://test/live-voice",
      audioContext: {
        decodeAudioData: async () => ({
          sampleRate: 16_000,
          getChannelData: () => new Float32Array(1_600).fill(0.2),
        }),
      },
      plan: value,
      audioUri: "memory://live.mp3",
      adapters: {
        startAudio: () => true,
        startViseme: () => true,
        startGaze: () => true,
        startEmotion: () => true,
      },
    });
    expect(result.baked.malformedFrameCount).toBe(1);
  });

  it("rejects an idle live voice socket after the injectable timeout", async () => {
    vi.useFakeTimers();
    const value = plan();
    const socket: LiveVoiceSocket = {
      close: () => undefined,
      onmessage: null,
      onerror: null,
      send: () => undefined,
    };
    const pending = requestUnscriptedLiveTurn({
      request: { text: value.spokenText, stationRunId: value.stationRunId, actorId: value.actorId },
      openSocket: () => socket,
      socketUrl: "ws://test/live-voice",
      audioContext: {
        decodeAudioData: async () => ({ sampleRate: 16_000, getChannelData: () => new Float32Array() }),
      },
      plan: value,
      audioUri: "memory://idle.mp3",
      adapters: {
        startAudio: () => true,
        startViseme: () => true,
        startGaze: () => true,
        startEmotion: () => true,
      },
      idleTimeoutMs: 25,
    });
    let rejection: unknown;
    void pending.catch((error: unknown) => { rejection = error; });
    await vi.advanceTimersByTimeAsync(25);
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toBe("live-voice-socket-error:idle-timeout");
  });

  it("uses a 30 second default and resets the idle deadline when a frame arrives", async () => {
    vi.useFakeTimers();
    const value = plan();
    const socket: LiveVoiceSocket = {
      close: () => undefined,
      onmessage: null,
      onerror: null,
      send: () => undefined,
    };
    const pending = requestUnscriptedLiveTurn({
      request: { text: value.spokenText, stationRunId: value.stationRunId, actorId: value.actorId },
      openSocket: () => socket,
      socketUrl: "ws://test/live-voice",
      audioContext: {
        decodeAudioData: async () => ({ sampleRate: 16_000, getChannelData: () => new Float32Array() }),
      },
      plan: value,
      audioUri: "memory://idle-default.mp3",
      adapters: {
        startAudio: () => true,
        startViseme: () => true,
        startGaze: () => true,
        startEmotion: () => true,
      },
    });
    let rejection: unknown;
    void pending.catch((error: unknown) => { rejection = error; });

    await vi.advanceTimersByTimeAsync(29_999);
    expect(rejection).toBeUndefined();
    socket.onmessage?.({ data: "{malformed-but-active" });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(rejection).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toBe("live-voice-socket-error:idle-timeout");
  });
});
