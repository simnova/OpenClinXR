import { planMotionProgram } from "@openclinxr/motion-compiler";
import { compileMotionProgram } from "@openclinxr/motion-compiler/compiler";
import { bakeMotionProgramToGlb } from "@openclinxr/motion-compiler/glb-bake";
import { describe, expect, it } from "vitest";

type Quat = readonly [number, number, number, number];

const program = planMotionProgram({
  scenarioId: "adult_abdominal_pain_v1",
  actorId: "patient_elena_vasquez_v1",
  touchResponses: [
    {
      region: "abdomen_rlq",
      responseKind: "guarding",
      forceThreshold: 0.28,
      emotionEventId: "guard_rlq_v1",
      emotion: "pain",
      responseClip: "openclinxr_role_patient_guard_withdraw_rlq",
      dialogueLine: "Ow, that hurts a lot.",
      traceTag: "clinical_touch_guard_rlq",
    },
  ],
});

const profile = {
  rigFingerprint: "rig-bake-refusal",
  effectorBone: "handR",
  joints: [
    { boneName: "upper_armR", bindLocalPosition: { x: 0.18, y: 1.38, z: 0 } },
    { boneName: "forearmR", parentBoneName: "upper_armR", bindLocalPosition: { x: 0, y: -0.28, z: 0 } },
    { boneName: "handR", parentBoneName: "forearmR", bindLocalPosition: { x: 0, y: -0.26, z: 0 } },
  ],
};

/** Rotation by `radians` from the rest pose. */
const turned = (radians: number): Quat => [Math.sin(radians / 2), 0, 0, Math.cos(radians / 2)];

/** A movement in which the forearm holds `middle` at 0.45 s. */
function clipWithForearmAt(middle: Quat, input: unknown = program) {
  return compileMotionProgram({
    program: input as typeof program,
    skeletonProfile: profile,
    primitives: {
      guard_body_region: (request: { action: unknown }) => ({
        actionId: (request.action as { actionId: string }).actionId,
        tracks: [
          {
            property: "rotationAbsoluteNodeLocal" as const,
            boneName: "forearmR",
            canonicalLandmark: "forearm_r",
            interpolation: "LINEAR" as const,
            times: [0, 0.45, 0.9],
            values: [turned(0), middle, turned(0)],
          },
        ],
      }),
    },
  });
}

describe("a compiled movement is checked before it is baked", () => {
  it("bakes an elbow bend a person can make", () => {
    expect(bakeMotionProgramToGlb(clipWithForearmAt(turned(1.2))).byteLength).toBeGreaterThan(0);
  });

  it("refuses an elbow bent too far, and names the joint and the time", () => {
    expect(() => bakeMotionProgramToGlb(clipWithForearmAt(turned(3)))).toThrow(/"forearmR" at 0\.45s measured .* rad exceeds limit 2\.7 rad/);
  });

  it("refuses a rotation that is not a rotation", () => {
    expect(() => bakeMotionProgramToGlb(clipWithForearmAt([0, 0, 0, 2]))).toThrow(/refused.*"forearmR"/);
  });
});

describe("a program proposed by a language model", () => {
  const proposed = (extra: object) => ({
    ...program,
    ...extra,
    provenance: { ...program.provenance, sourceKind: "llm_proposal" },
  });

  it("is refused when it carries bone movements of its own", () => {
    expect(() => clipWithForearmAt(turned(1), proposed({ boneTracks: [] }))).toThrow(/llm_proposal program refused.*boneTracks/);
  });
});
