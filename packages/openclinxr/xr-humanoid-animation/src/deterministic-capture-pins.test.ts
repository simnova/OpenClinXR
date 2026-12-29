import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  updateGeneratedHumanoidAnimations,
  type GeneratedHumanoidAnimationSlot,
  type HumanoidAnimationRuntimeContext,
} from "@openclinxr/xr-humanoid-animation";

/**
 * Capture-only determinism seams (hair r1), exercised through the public
 * entrypoint `updateGeneratedHumanoidAnimations` as in
 * `locomotion-drive-clock-mod.test.ts` (that module stays package-internal):
 * - idle-life phase pin `__openClinXrPinPhaseOffsetMs` replaces
 *   `slot.phaseOffsetMs` only under the deterministic capture clock;
 * - mixer pin `__openClinXrPinMixerTimeSeconds` calls `mixer.setTime(pin)`
 *   only under the deterministic capture clock, else `mixer.update(dt)`.
 * Absent the flag/pins every path is the stock one.
 */

const PHASE_OFFSET_MS = 960;
const PIN_OFFSET_MS = 480;
const NOW_MS = 2000;
const DT = 1 / 60;

function legacyIdleSeconds(nowMs: number, phaseOffsetMs: number): number {
  return (nowMs + phaseOffsetMs) / 1000;
}

function setPin(name: string, value: number): void {
  (globalThis as Record<string, unknown>)[name] = value;
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>)["__openClinXrPinPhaseOffsetMs"];
  delete (globalThis as Record<string, unknown>)["__openClinXrPinMixerTimeSeconds"];
});

function makeCtx(slots: GeneratedHumanoidAnimationSlot[], deterministic: boolean): HumanoidAnimationRuntimeContext {
  return {
    slots,
    activeVirtualDeviceSpeechByActorId: [],
    runtimeActorRole: () => undefined,
    isPediatricAsthmaRuntimeScenario: () => false,
    runtimePatientActorId: () => "patient-1",
    runtimeFamilyActorId: () => "family-1",
    runtimeClinicalTeamActorId: () => "clinical-1",
    applyIdlePosture: () => {},
    applyRolePosture: () => {},
    seatedClipPerforming: () => false,
    recordActingCueEvidence: () => {},
    scenarioIdForEvidence: () => "generic",
    bundleTurnsForScenario: () => [],
    runtimeTurnForTraceTag: () => undefined,
    liveTurnForCue: () => undefined,
    normalizeLiveEmotion: (e: string) => e,
    currentSpeechEvidence: () => undefined,
    assetPathForSlot: () => "/test.glb",
    isMouthGazePoseReviewCaptureMode: () => false,
    selectedHumanoidSourceComparator: () => "generic",
    writeComparatorEvidenceRecord: () => {},
    shouldUseCleanHumanoidSourceComparatorCapture: () => false,
    dialogueText: () => ({ line: "", initial: "" }),
    visemeUtterance: () => "",
    isDeterministicCaptureClock: () => deterministic,
    triggerDialogue: () => {},
    schedulePedsPlaybackIfReady: () => {},
    recordBootPhase: () => {},
    animationSlots: () => [],
    pushAnimationSlot: () => {},
    setAnimationSlotByActor: () => {},
    setActorSlotByActor: () => {},
    clinicalTouchScenario: () => undefined,
    registerTouchRegions: () => {},
    createEmotionState: () => ({
      weights: { mouthOpen: 0, browConcern: 0, cheekTension: 0 },
      targetEmotion: "neutral",
      currentEmotion: "neutral",
      transitionStartedAtMs: 0,
    }),
    translationBoneNames: () => [],
    seatedClipPlayable: () => false,
    seatedChairHeight: () => 0.45,
    plantSeatedPelvis: () => ({ deltaY: 0, pelvisBefore: { x: 0, y: 0, z: 0 } }),
    findStretcherInScene: () => null,
    stretcherDeckTopWorldY: () => 0.8,
    applyAndPlantSupineDeck: () => {},
    applyPosture: () => {},
  } as unknown as HumanoidAnimationRuntimeContext;
}

function makeSlot(mixer?: { update: ReturnType<typeof vi.fn>; setTime: ReturnType<typeof vi.fn> }): GeneratedHumanoidAnimationSlot {
  const root = new THREE.Group();
  root.userData["openClinXrActorPosture"] = "standing";
  return {
    assetId: "test-asset",
    actorId: "senior_resident_ward_v1",
    root,
    actorSlot: new THREE.Group(),
    baseX: 0,
    baseY: 0,
    baseZ: 0,
    baseScaleX: 1,
    baseScaleY: 1,
    baseScaleZ: 1,
    baseRotationY: 0,
    phaseOffsetMs: PHASE_OFFSET_MS,
    ...(mixer ? { mixer: mixer as unknown as THREE.AnimationMixer } : {}),
    mouthCue: { visible: false, scale: { set: () => {} }, userData: {} } as unknown as THREE.Mesh,
    gazeCue: { visible: false } as unknown as THREE.Line,
    eyeFocusCue: { visible: false } as unknown as THREE.Group,
    expressionCue: { visible: false, scale: { set: () => {} }, position: { set: () => {} } } as unknown as THREE.Group,
    sourceComparatorFreezeEnabled: false,
    responseClips: [],
    emotionExpression: {
      weights: { mouthOpen: 0, browConcern: 0, cheekTension: 0 },
      targetEmotion: "neutral",
      currentEmotion: "neutral",
      transitionStartedAtMs: 0,
      targetWeights: { mouthOpen: 0, browConcern: 0, cheekTension: 0 },
      transitionDurationMs: 0,
    },
  } as unknown as GeneratedHumanoidAnimationSlot;
}

const CAMERA = { position: { x: 0, y: 1.6, z: 3 } } as unknown as THREE.PerspectiveCamera;

/** The clock the actor's idle movement ran on this frame. */
function idleSeconds(slot: GeneratedHumanoidAnimationSlot): number {
  return (slot.root.userData["openClinXrBodyMotionCue"] as { idleSeconds: number }).idleSeconds;
}

describe("deterministic capture phase pin (resolveIdleLifePhaseSeconds via the frame loop)", () => {
  it("ignores the phase pin without the deterministic clock", () => {
    setPin("__openClinXrPinPhaseOffsetMs", PIN_OFFSET_MS);
    const slot = makeSlot();
    updateGeneratedHumanoidAnimations(makeCtx([slot], false), DT, NOW_MS, CAMERA, null);
    expect(idleSeconds(slot)).toBeCloseTo(legacyIdleSeconds(NOW_MS, PHASE_OFFSET_MS), 10);
  });

  it("replaces phaseOffsetMs with the pin under the deterministic clock", () => {
    // Sanity: the pin value really would move the pose, so equality below is the pin at work.
    expect(legacyIdleSeconds(NOW_MS, PIN_OFFSET_MS)).not.toBeCloseTo(legacyIdleSeconds(NOW_MS, PHASE_OFFSET_MS), 6);
    setPin("__openClinXrPinPhaseOffsetMs", PIN_OFFSET_MS);
    const slot = makeSlot();
    updateGeneratedHumanoidAnimations(makeCtx([slot], true), DT, NOW_MS, CAMERA, null);
    expect(idleSeconds(slot)).toBeCloseTo(legacyIdleSeconds(NOW_MS, PIN_OFFSET_MS), 10);
  });

  it("keeps the stock phaseOffsetMs path under the deterministic clock with no pin", () => {
    const slot = makeSlot();
    updateGeneratedHumanoidAnimations(makeCtx([slot], true), DT, NOW_MS, CAMERA, null);
    expect(idleSeconds(slot)).toBeCloseTo(legacyIdleSeconds(NOW_MS, PHASE_OFFSET_MS), 10);
  });
});

describe("deterministic capture mixer pin (animation-loop.ts)", () => {
  it("updates the mixer and never pins it without the deterministic clock, pin set", () => {
    setPin("__openClinXrPinMixerTimeSeconds", 1.25);
    const mixer = { update: vi.fn(), setTime: vi.fn() };
    const slot = makeSlot(mixer);
    updateGeneratedHumanoidAnimations(makeCtx([slot], false), DT, NOW_MS, CAMERA, null);
    expect(mixer.update).toHaveBeenCalledTimes(1);
    expect(mixer.update).toHaveBeenCalledWith(DT);
    expect(mixer.setTime).not.toHaveBeenCalled();
  });

  it("pins the mixer with setTime under the deterministic clock, pin set", () => {
    setPin("__openClinXrPinMixerTimeSeconds", 1.25);
    const mixer = { update: vi.fn(), setTime: vi.fn() };
    const slot = makeSlot(mixer);
    updateGeneratedHumanoidAnimations(makeCtx([slot], true), DT, NOW_MS, CAMERA, null);
    expect(mixer.setTime).toHaveBeenCalledTimes(1);
    expect(mixer.setTime).toHaveBeenCalledWith(1.25);
    expect(mixer.update).not.toHaveBeenCalled();
  });

  it("updates the mixer under the deterministic clock with no pin", () => {
    const mixer = { update: vi.fn(), setTime: vi.fn() };
    const slot = makeSlot(mixer);
    updateGeneratedHumanoidAnimations(makeCtx([slot], true), DT, NOW_MS, CAMERA, null);
    expect(mixer.update).toHaveBeenCalledTimes(1);
    expect(mixer.update).toHaveBeenCalledWith(DT);
    expect(mixer.setTime).not.toHaveBeenCalled();
  });
});
