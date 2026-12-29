import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  updateGeneratedHumanoidAnimations,
  type GeneratedHumanoidAnimationSlot,
  type HumanoidAnimationRuntimeContext,
} from "@openclinxr/xr-humanoid-animation";

// OBSERVABLE: animation-loop.ts:156 writes
//   slot.root.position.x = emotionalSway + dialogueWeightShift
// while :155 is
//   slot.root.position.y = slot.baseY + breathing * 0.018
// and the scale lines likewise COMPOSE from captured bases. position.x is the only
// component that ASSIGNS. slot.baseX is captured at
// xr-asset-loading/src/humanoid-animation.ts:119 and never read.
//
// MEASURED 2026-09-09. Latent for standing and seated because the loader zeroes the
// humanoid child at xr-asset-loading/src/generated-loaders.ts:112, so baseX is 0 today.
// It blocks any future child-local X offset, which is exactly what the authored
// plantOffsetMeters chain needs.
//
// known-good: the SUPINE branch already composes correctly. animation-loop.ts:148-153
// restores x, y, z and all three scales from the captured bases through
// holdSupinePlantFrame. The non-supine branch at :154-161 assigns. Supine is the
// known-good column for this file.
//
// SPLIT FROM the-framing-guard-keeps-seated-and-supine-anchors.test.ts in xr-scene:
// that package does not depend on @openclinxr/xr-humanoid-animation, so the clause
// could not live there. The other four clauses stayed in xr-scene.
//
// Diagnosis header IMMUTABLE. Flip it.fails -> it and append ## FIXED below.
//
// CONTRACTED: animation-loop.ts:156 becomes
//   slot.root.position.x = slot.baseX + emotionalSway + dialogueWeightShift;
// matching :155's slot.baseY + form.
//
// ## FIXED (idle-sway-does-not-slide-feet). The `+ emotionalSway + dialogueWeightShift` half of
// this contract was itself a bug: it made `position.x` a rigid horizontal translation of the whole
// humanoid, feet included — measured at up to 0.0122 m of toe XZ drift over 30 s standing idle, 2.4x
// the 0.005 m perceptual floor (`the-standing-actor-does-not-slide-during-idle-sway.test.ts`). The
// sway terms now compose into `rotation.z` (a lean about `slot.root`'s own near-floor origin)
// instead, so `position.x` composes from `slot.baseX` ALONE — clause (5) below is updated to that,
// and the "composes from base, does not lose the anchor" INTENT this test was written to prove is
// unchanged and still asserted below.
describe("The frame loop composes position.x from its base", () => {
  it("(5) The frame loop composes position.x from slot.baseX, with no sway riding along on it", () => {
    // animation-loop.ts used to assign position.x = baseX + emotionalSway + dialogueWeightShift.
    // The anchor composition is still required (baseX must not be lost); the sway terms moved to
    // rotation.z (see the FIXED note above), so position.x is now baseX exactly, every frame.
    // baseX is captured at humanoid-animation.ts:119 and currently unused
    const mockCtx = {
      slots: [] as GeneratedHumanoidAnimationSlot[],
      activeVirtualDeviceSpeechByActorId: [],
      runtimeActorRole: () => undefined,
      isPediatricAsthmaRuntimeScenario: () => false,
      runtimePatientActorId: () => "patient-1",
      runtimeFamilyActorId: () => "family-1",
      runtimeClinicalTeamActorId: () => "clinical-1",
      applyIdlePosture: vi.fn(),
      applyRolePosture: vi.fn(),
      seatedClipPerforming: () => false,
      recordActingCueEvidence: vi.fn(),
      scenarioIdForEvidence: () => "generic",
      bundleTurnsForScenario: () => [],
      runtimeTurnForTraceTag: () => undefined,
      liveTurnForCue: () => undefined,
      normalizeLiveEmotion: (e: string) => e,
      currentSpeechEvidence: () => undefined,
      assetPathForSlot: () => "/test.glb",
      isMouthGazePoseReviewCaptureMode: () => false,
      selectedHumanoidSourceComparator: () => "generic",
      writeComparatorEvidenceRecord: vi.fn(),
      shouldUseCleanHumanoidSourceComparatorCapture: () => false,
      dialogueText: () => ({ line: "", initial: "" }),
      visemeUtterance: () => "",
    isDeterministicCaptureClock: () => true,
      triggerDialogue: vi.fn(),
      schedulePedsPlaybackIfReady: vi.fn(),
      recordBootPhase: vi.fn(),
      animationSlots: () => [],
      pushAnimationSlot: vi.fn(),
      setAnimationSlotByActor: vi.fn(),
      setActorSlotByActor: vi.fn(),
      clinicalTouchScenario: () => undefined,
      registerTouchRegions: vi.fn(),
      createEmotionState: () => ({ weights: { mouthOpen: 0, browConcern: 0, cheekTension: 0 }, targetEmotion: "neutral", currentEmotion: "neutral", transitionStartedAtMs: 0 }),
      translationBoneNames: () => [],
      seatedClipPlayable: () => false,
      seatedChairHeight: () => 0.45,
      plantSeatedPelvis: () => ({ deltaY: 0, pelvisBefore: { x: 0, y: 0, z: 0 } }),
      findStretcherInScene: () => null,
      stretcherDeckTopWorldY: () => 0.8,
      applyAndPlantSupineDeck: vi.fn(),
      applyPosture: vi.fn(),
    } as unknown as HumanoidAnimationRuntimeContext;

    const slot: GeneratedHumanoidAnimationSlot = {
      assetId: "test-asset",
      actorId: "patient-1",
      root: (() => {
        // A REAL THREE.Group, not a literal: updateGeneratedHumanoidAnimations calls
        // getObjectByName and updateMatrixWorld on it, which a hand-built object does not have.
        // The framing RED learned the same thing about scale.setScalar.
        const g = new THREE.Group();
        g.position.set(0.5, 1.0, -0.2); // baseX = 0.5, NONZERO
        g.userData["openClinXrActorPosture"] = "standing";
        return g;
      })(),
      actorSlot: new THREE.Group(),
      baseX: 0.5, // NONZERO baseX - the case loader's zeroing at generated-loaders.ts:112 hides today
      baseY: 1.0,
      baseZ: -0.2,
      baseScaleX: 1,
      baseScaleY: 1,
      baseScaleZ: 1,
      baseRotationY: 0,
      phaseOffsetMs: 0,
      mouthCue: { visible: false, scale: { set: vi.fn() }, userData: {} } as unknown as THREE.Mesh,
      gazeCue: { visible: false } as unknown as THREE.Line,
      eyeFocusCue: { visible: false } as unknown as THREE.Group,
      expressionCue: { visible: false, scale: { set: vi.fn() }, position: { set: vi.fn() } } as unknown as THREE.Group,
      sourceComparatorFreezeEnabled: false,
      responseClips: [],
      emotionExpression: { weights: { mouthOpen: 0, browConcern: 0, cheekTension: 0 }, targetEmotion: "neutral", currentEmotion: "neutral", transitionStartedAtMs: 0, targetWeights: { mouthOpen: 0, browConcern: 0, cheekTension: 0 }, transitionDurationMs: 0 },
    };

    mockCtx.slots = [slot];

    // Run one frame update
    updateGeneratedHumanoidAnimations(mockCtx, 1/60, Date.now(), { position: { x: 0, y: 0, z: 5 } } as unknown as THREE.PerspectiveCamera);

    // position.x should be composed from slot.baseX (0.5) alone — NOT baseX + emotionalSway, which
    // would translate the feet (see the FIXED note above). The 0.5 anchor must still not be lost.
    expect(slot.root.position.x).toBeCloseTo(slot.baseX, 6);
  });
});

