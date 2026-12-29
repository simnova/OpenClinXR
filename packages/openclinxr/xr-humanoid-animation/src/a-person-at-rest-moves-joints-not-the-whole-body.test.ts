import { Bone, Group, type Object3D, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { createHumanoidEmotionExpressionState, enqueueActorMovement, updateGeneratedHumanoidAnimations, type GeneratedHumanoidAnimationSlot, type HumanoidAnimationRuntimeContext } from "@openclinxr/xr-humanoid-animation";
import { applyIdleLife, liftIdleLife } from "@xr-humanoid-animation-lib/idle-life";

const JOINTS: ReadonlyArray<readonly [string, string | null, readonly [number, number, number]]> = [
  ["root", null, [0, 0.95, 0]],
  ["spine05", "root", [0, 0.05, 0]], ["spine04", "spine05", [0, 0.08, 0]], ["spine03", "spine04", [0, 0.1, 0]],
  ["spine02", "spine03", [0, 0.1, 0]], ["spine01", "spine02", [0, 0.1, 0]], ["neck02", "spine01", [0, 0.1, 0]], ["head", "neck02", [0, 0.1, 0]],
  ...([["L", 1], ["R", -1]] as const).flatMap(([s, x]) => [
    [`upperarm01.${s}`, "spine01", [0.18 * x, 0.05, 0]], [`lowerarm01.${s}`, `upperarm01.${s}`, [0.05 * x, -0.27, 0]], [`wrist.${s}`, `lowerarm01.${s}`, [0, -0.2, 0.12]],
    [`upperleg01.${s}`, "root", [0.1 * x, -0.03, 0]], [`lowerleg01.${s}`, `upperleg01.${s}`, [0, -0.42, 0.02]], [`foot.${s}`, `lowerleg01.${s}`, [0, -0.42, -0.03]],
  ] as const),
];

function person(): { root: Group; at: (name: string) => Vector3; joints: Map<string, Object3D> } {
  const root = new Group();
  const joints = new Map<string, Object3D>();
  for (const [name, parent, position] of JOINTS) {
    const joint = new Bone();
    joint.name = name.replace(".", "");
    joint.position.set(...position);
    (parent === null ? root : (joints.get(parent) as Object3D)).add(joint);
    joints.set(name, joint);
  }
  root.position.set(1, 0, -2);
  root.rotation.y = 0.7;
  root.updateMatrixWorld(true);
  return { root, joints, at: (name) => (joints.get(name) as Object3D).getWorldPosition(new Vector3()) };
}

function run(posture: "standing" | "seated" | "lying", watch: string[], change: { still?: boolean; actorId?: string; legsFree?: boolean } = {}) {
  const p = person();
  const range = new Map(watch.map((name) => [name, { rest: p.at(name), far: 0, step: 0, last: p.at(name) }]));
  for (let f = 0; f < 60 * 40; f += 1) {
    liftIdleLife(p.root);
    applyIdleLife({ root: p.root, actorId: change.actorId ?? "a", posture, t: 5 + f / 60, deltaSeconds: 1 / 60, still: change.still ?? true, legsFree: change.legsFree ?? true, leanForward: 0, leanSide: 0, breathsPerSecond: 0.25 });
    for (const [name, r] of range) {
      const now = p.at(name);
      r.far = Math.max(r.far, now.distanceTo(r.rest));
      if (f > 0) r.step = Math.max(r.step, now.distanceTo(r.last) * 60);
      r.last = now;
    }
  }
  return { ...p, range: (name: string) => range.get(name) as { far: number; step: number } };
}

describe("a person at rest", () => {
  it("stands with the feet still while hips, chest, head and hands move a little", () => {
    const r = run("standing", ["foot.L", "foot.R", "root", "spine03", "head", "wrist.L"]);
    expect(r.range("foot.L").far).toBeLessThan(0.0005);
    expect(r.range("foot.R").far).toBeLessThan(0.0005);
    for (const name of ["root", "spine03", "head", "wrist.L"]) {
      expect(r.range(name).far, name).toBeGreaterThan(0.004);
      expect(r.range(name).far, name).toBeLessThan(0.08);
      expect(r.range(name).step, name).toBeLessThan(0.12);
    }
  });

  it("sits with hips, feet and hands still while the head and chest move", () => {
    const r = run("seated", ["root", "foot.L", "wrist.L", "wrist.R", "head", "spine03"]);
    expect(r.range("root").far).toBe(0);
    expect(r.range("foot.L").far).toBeLessThan(1e-9);
    expect(r.range("wrist.L").far).toBeLessThan(0.0005);
    expect(r.range("wrist.R").far).toBeLessThan(0.0005);
    expect(r.range("head").far).toBeGreaterThan(0.003);
    expect(r.range("spine03").far).toBeGreaterThan(0.003);
  });

  it("only breathes when lying", () => {
    const r = run("lying", ["root", "foot.L", "head", "spine03"]);
    expect(r.range("root").far).toBe(0);
    expect(r.range("head").far).toBeLessThan(0.002);
    expect(r.range("spine03").far).toBeGreaterThan(0.004);
    expect(r.range("spine03").far).toBeLessThan(0.015);
  });

  it("leaves the body to a walk, never moves the person as a whole, and lifts off exactly", () => {
    expect(run("standing", ["head"], { still: false }).range("head").far).toBe(0);
    const r = run("standing", ["head"]);
    expect(r.root.position.toArray()).toEqual([1, 0, -2]);
    expect(r.root.scale.toArray()).toEqual([1, 1, 1]);
    liftIdleLife(r.root);
    for (const [name, , position] of JOINTS) {
      expect(r.joints.get(name)?.position.toArray(), name).toEqual([...position]);
      expect(r.joints.get(name)?.quaternion.toArray(), name).toEqual([0, 0, 0, 1]);
    }
  });

  it("leaves the legs and hips of someone who has walked alone", () => {
    const r = run("standing", ["root", "lowerleg01.L", "head"], { legsFree: false });
    expect(r.range("root").far + r.range("lowerleg01.L").far).toBe(0);
    expect(r.range("head").far).toBeGreaterThan(0.003);
  });

  it("gives two people different movement", () => {
    expect(run("standing", ["head"], { actorId: "a" }).range("head").far).not.toBeCloseTo(run("standing", ["head"], { actorId: "nurse" }).range("head").far, 4);
  });

  it("breathes in faster than out and rests empty", () => {
    // Through applyIdleLife (lying: breath only): spine03's world travel is the
    // summed forward breath of spine05+spine04+spine03 (0.002+0.003+0.004 m at
    // 0.9 m hip height), scaled by the fixture's leg lengths over 0.9.
    const full = 0.009 * (Math.hypot(0.42, 0.02) + Math.hypot(0.42, 0.03)) / 0.9;
    const breathDisplacement = (phase: number): number => {
      const p = person();
      const rest = p.at("spine03");
      applyIdleLife({ root: p.root, actorId: "a", posture: "lying", t: phase, deltaSeconds: 1 / 60, still: true, legsFree: true, leanForward: 0, leanSide: 0, breathsPerSecond: 1 });
      return p.at("spine03").distanceTo(rest);
    };
    expect(breathDisplacement(0)).toBeCloseTo(0, 9);
    expect(breathDisplacement(0.38) / full).toBeCloseTo(1, 6);
    expect(breathDisplacement(0.9)).toBeCloseTo(0, 9);
    expect(breathDisplacement(3.38) / full).toBeCloseTo(1, 6);
  });
});

describe("idle movement in the frame loop", () => {
  const cue = () => ({ visible: false, scale: { set: () => {} }, position: { set: () => {} }, userData: {} });
  function inLoop(posture: "standing" | "seated") {
    const p = person();
    p.root.userData["openClinXrActorPosture"] = posture;
    const slot = {
      actorId: "a", assetId: "a", root: p.root, actorSlot: new Group(), baseX: 1, baseY: 0, baseZ: -2, baseScaleX: 1, baseScaleY: 1, baseScaleZ: 1, baseRotationY: 0.7,
      phaseOffsetMs: 0, mouthCue: cue(), gazeCue: cue(), eyeFocusCue: cue(), expressionCue: cue(), sourceComparatorFreezeEnabled: false, responseClips: [],
      emotionExpression: createHumanoidEmotionExpressionState({ deterministicClock: true }),
    } as unknown as GeneratedHumanoidAnimationSlot;
    const ctx = {
      slots: [slot], activeVirtualDeviceSpeechByActorId: [], virtualDeviceSlotsByActorId: new Map(), runtimeActorRole: () => undefined, isPediatricAsthmaRuntimeScenario: () => false,
      runtimePatientActorId: () => "a", applyIdlePosture: () => {}, applyRolePosture: () => {}, seatedClipPerforming: () => true, recordActingCueEvidence: () => {},
      shouldUseCleanHumanoidSourceComparatorCapture: () => false, isDeterministicCaptureClock: () => true,
    } as unknown as HumanoidAnimationRuntimeContext;
    let frame = 0;
    const play = (frames: number): Array<{ head: Vector3; chest: Vector3 }> =>
      Array.from({ length: frames }, () => {
        updateGeneratedHumanoidAnimations(ctx, 1 / 60, (frame++ * 1000) / 60, { position: new Vector3(0, 1.6, 3) } as never);
        p.root.updateMatrixWorld(true);
        return { head: p.at("head"), chest: p.at("spine03") };
      });
    return { ...p, play };
  }
  const spread = (points: Vector3[]) => Math.max(...points.map((a) => a.distanceTo(points[0] as Vector3)));

  it.each(["standing", "seated"] as const)("moves a %s person's chest and head", (posture) => {
    const frames = inLoop(posture).play(600);
    expect(spread(frames.map((f) => f.chest))).toBeGreaterThan(0.003);
    expect(spread(frames.map((f) => f.head))).toBeGreaterThan(0.003);
  });

  it.each(["standing", "seated"] as const)("does not build up under an exam movement and returns to idle afterwards (%s)", (posture) => {
    const still = person();
    const p = inLoop(posture);
    p.play(60);
    const hump = (peak: number) => Array.from({ length: 90 }, (_, f) => [0, 0, peak * Math.sin((Math.PI * f) / 89)]).flat();
    const clip = { frames: 90, fps: 30, tracks: { spine03: hump(0.03), head: hump(0.1) }, translations: { spine03: hump(0.02) } };
    expect(enqueueActorMovement({ actorId: "a", movementId: "deep-breath", clip } as never)).toEqual({ playback: "playing" });
    const during = p.play(240);
    expect(Math.max(...during.map((f) => f.chest.distanceTo(still.at("spine03"))))).toBeGreaterThan(0.015);
    expect(Math.max(...during.map((f) => f.chest.distanceTo(still.at("spine03"))))).toBeLessThan(0.06);
    expect(Math.max(...p.play(300).map((f) => f.head.distanceTo(still.at("head"))))).toBeLessThan(0.06);
  });
});
