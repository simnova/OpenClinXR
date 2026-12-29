import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it, vi } from "vitest";
import type { ResolvedActor, ServedLayout } from "@openclinxr/case-approval";
import {
  createHttpMotionServicePort,
  createRestingPosePort,
  isLoopbackMotionServiceUrl,
  motionServiceUrlFromEnv,
  resolveActorMovement,
} from "@rest-lib/motion-service";
import { monitorDirectionInPersonFrame, validateMotionClip } from "@rest-lib/motion-clip";

type MotionServicePort = ReturnType<typeof createHttpMotionServicePort>;
type RestingPosePort = ReturnType<typeof createRestingPosePort>;

const frames = 90;
function tracks(bones = ["upperarm01.R", "wrist.R"]) {
  return Object.fromEntries(bones.map((bone) => [bone, Array.from({ length: frames * 3 }, () => 0)]));
}
function liveClip(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: "done",
    source: "live",
    movement: "raise-right-arm",
    frames,
    fps: 30,
    duration: 3,
    tracks: tracks(),
    checks: { passed: true, failed: [] },
    elapsedMs: 42,
    ...overrides,
  };
}

const posePort: RestingPosePort = {
  restingPoseForPerson: async () => ({
    pose: { bones: { root: [0, 0, 0, 1] }, posture: "seated" },
    posture: "seated",
    source: "test",
  }),
};
const noPosePort: RestingPosePort = { restingPoseForPerson: async () => null };
const glbForPerson = async () => "/tmp/person.glb";
const noGlbForPerson = async () => null;

function portReturning(raw: unknown): MotionServicePort {
  return { generate: async () => raw };
}
function portThrowing(error: Error): MotionServicePort {
  return {
    generate: async () => {
      throw error;
    },
  };
}

const baseDeps = {
  movementId: "raise-right-arm" as const,
  person: "patient_test_v1",
  scenario: edChestPainScenario,
  posePort,
  glbForPerson,
};

describe("motion service url env (loopback only, absent means off)", () => {
  it("absent or blank env is off", () => {
    expect(motionServiceUrlFromEnv({})).toBeNull();
    expect(motionServiceUrlFromEnv({ OPENCLINXR_MOTION_SERVICE_URL: "  " })).toBeNull();
  });
  it("accepts loopback hosts and refuses others", () => {
    expect(isLoopbackMotionServiceUrl("http://127.0.0.1:18796")).toBe(true);
    expect(isLoopbackMotionServiceUrl("http://localhost:18796")).toBe(true);
    expect(isLoopbackMotionServiceUrl("http://[::1]:18796")).toBe(true);
    expect(isLoopbackMotionServiceUrl("http://192.168.1.5:18796")).toBe(false);
    expect(isLoopbackMotionServiceUrl("http://example.com:18796")).toBe(false);
    expect(isLoopbackMotionServiceUrl("not a url")).toBe(false);
  });
  it("the HTTP port refuses a non-loopback base url at construction", () => {
    expect(() => createHttpMotionServicePort({ baseUrl: "http://example.com:18796" })).toThrow(/loopback/u);
  });
  it("the HTTP port posts the engine request shape with the 2.5 s abort and 2.0 s deadline", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: string, init: { body: string }) => {
      seen.push({ url: String(url), body: JSON.parse(init.body) as Record<string, unknown> });
      return new Response(JSON.stringify(liveClip()), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const port = createHttpMotionServicePort({ baseUrl: "http://127.0.0.1:18796", fetchImpl });
    const raw = await port.generate({
      movement: "raise-right-arm",
      person: "p1",
      posture: "seated",
      glbPath: "/tmp/p1.glb",
      restingPose: { bones: {} },
    });
    expect(raw).toMatchObject({ ok: true });
    expect(seen[0]?.url).toBe("http://127.0.0.1:18796/generate");
    expect(seen[0]?.body).toMatchObject({
      movement: "raise-right-arm",
      person: "p1",
      posture: "seated",
      rig: { glb: "/tmp/p1.glb" },
      deadline_ms: 2000,
      fallback: true,
      correct: true,
    });
  });
});

describe("validateMotionClip", () => {
  it("accepts a checked live clip", () => {
    const result = validateMotionClip(liveClip(), "raise-right-arm");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.clip.state).toBe("live");
  });
  it("rejects failed checks, wrong movement, oversize, bad tracks and too many bones", () => {
    expect(validateMotionClip(liveClip({ checks: { passed: false, failed: ["step"] } }), "raise-right-arm")).toMatchObject({
      ok: false,
      reason: "checks_not_passed",
    });
    expect(validateMotionClip(liveClip({ movement: "wave" }), "raise-right-arm")).toMatchObject({
      ok: false,
      reason: "movement_mismatch",
    });
    expect(validateMotionClip(liveClip({ frames: 241 }), "raise-right-arm")).toMatchObject({ ok: false });
    expect(validateMotionClip(liveClip({ tracks: { "wrist.R": [0, 0] } }), "raise-right-arm")).toMatchObject({
      ok: false,
      reason: "track_length_mismatch",
    });
    expect(
      validateMotionClip(liveClip({ tracks: { "wrist.R": Array.from({ length: frames * 3 }, () => Number.NaN) } }), "raise-right-arm"),
    ).toMatchObject({ ok: false, reason: "track_value_non_finite" });
    const manyBones = Object.fromEntries(
      Array.from({ length: 65 }, (_, i) => [`bone${i}`, Array.from({ length: frames * 3 }, () => 0)]),
    );
    expect(validateMotionClip(liveClip({ tracks: manyBones }), "raise-right-arm")).toMatchObject({
      ok: false,
      reason: "bones_out_of_limits",
    });
    const big = liveClip({ pad: "x".repeat(1_000_000) });
    expect(validateMotionClip(big, "raise-right-arm")).toMatchObject({ ok: false, reason: "clip_too_large" });
  });
  it("accepts a saved fallback clip without a checks field, but never one with failing checks", () => {
    const saved = liveClip({ source: "fallback" });
    delete (saved as Record<string, unknown>)["checks"];
    const ok = validateMotionClip(saved, "raise-right-arm");
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.clip.state).toBe("fallback");
    expect(
      validateMotionClip(liveClip({ source: "fallback", checks: { passed: false, failed: ["hand_depth"] } }), "raise-right-arm"),
    ).toMatchObject({ ok: false, reason: "checks_not_passed" });
  });
  it("PHY14: a bounded translation track passes through; over-bound or malformed is refused", () => {
    const flat = (v: number) => Array.from({ length: frames * 3 }, (_, i) => (i % 3 === 0 ? v : 0));
    const ok = validateMotionClip(liveClip({ translations: { spine03: flat(0.03) } }), "raise-right-arm");
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.clip.translations?.["spine03"]).toHaveLength(frames * 3);
    expect(validateMotionClip(liveClip(), "raise-right-arm")).toMatchObject({ ok: true });
    if (validateMotionClip(liveClip(), "raise-right-arm").ok) {
      const plain = validateMotionClip(liveClip(), "raise-right-arm");
      if (plain.ok) expect(plain.clip.translations).toBeUndefined();
    }
    expect(validateMotionClip(liveClip({ translations: { spine03: flat(0.2) } }), "raise-right-arm")).toMatchObject({
      ok: false,
      reason: "translation_out_of_bounds",
    });
    expect(validateMotionClip(liveClip({ translations: { spine03: [0, 0, 0] } }), "raise-right-arm")).toMatchObject({
      ok: false,
      reason: "translation_length_mismatch",
    });
    expect(validateMotionClip(liveClip({ translations: { spine03: flat(Number.NaN) } }), "raise-right-arm")).toMatchObject({
      ok: false,
      reason: "track_value_non_finite",
    });
  });
  it("rejects a late/error service answer with its status", () => {
    expect(validateMotionClip({ ok: false, status: "late", reason: "deadline passed while waiting" }, "raise-right-arm")).toMatchObject({
      ok: false,
      reason: "service_deadline passed while waiting",
    });
  });
});

describe("resolveActorMovement order: live checked, else saved, else recorded none", () => {
  it("live checked wins and the fallback is not read", async () => {
    const readText = vi.fn(async () => null);
    const result = await resolveActorMovement({
      ...baseDeps,
      motionPort: portReturning(liveClip()),
      fallbackDir: "/saved",
      readText,
    });
    expect(result.state).toBe("live");
    expect(readText).not.toHaveBeenCalled();
  });
  it("failed live checks fall back to the saved clip for that person", async () => {
    const saved = liveClip({ source: "live" });
    const readText = async (path: string) => (path.endsWith("patient_test_v1__seated__raise-right-arm.json") ? JSON.stringify(saved) : null);
    const result = await resolveActorMovement({
      ...baseDeps,
      motionPort: portReturning(liveClip({ checks: { passed: false, failed: ["step"] } })),
      fallbackDir: "/saved",
      readText,
    });
    expect(result.state).toBe("fallback");
  });
  it("service down with no saved clip records the reason", async () => {
    const result = await resolveActorMovement({
      ...baseDeps,
      motionPort: portThrowing(new TypeError("fetch failed")),
      fallbackDir: null,
    });
    expect(result).toEqual({ state: "none", reason: "motion_service_unavailable" });
  });
  it("timeout is recorded distinctly", async () => {
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    const result = await resolveActorMovement({ ...baseDeps, motionPort: portThrowing(timeout) });
    expect(result).toEqual({ state: "none", reason: "motion_service_timeout" });
  });
  it("motion off with no saved clip records motion_service_off", async () => {
    const result = await resolveActorMovement({ ...baseDeps, motionPort: null });
    expect(result).toEqual({ state: "none", reason: "motion_service_off" });
  });
  it("missing resting pose or GLB records why, without calling the service", async () => {
    const generate = vi.fn(async () => liveClip());
    const noPose = await resolveActorMovement({ ...baseDeps, posePort: noPosePort, motionPort: { generate } });
    expect(noPose).toEqual({ state: "none", reason: "resting_pose_unavailable" });
    const noGlb = await resolveActorMovement({ ...baseDeps, glbForPerson: noGlbForPerson, motionPort: { generate } });
    expect(noGlb).toEqual({ state: "none", reason: "person_glb_unavailable" });
    expect(generate).not.toHaveBeenCalled();
  });
  it("lying lean-forward is not offered even with a live port", async () => {
    const generate = vi.fn(async () => liveClip({ movement: "lean-forward", tracks: tracks() }));
    const result = await resolveActorMovement({
      movementId: "lean-forward",
      person: "patient_test_v1",
      scenario: edChestPainScenario,
      posePort: { restingPoseForPerson: async () => ({ pose: { bones: {} }, posture: "lying", source: "test" }) },
      glbForPerson,
      motionPort: { generate },
    });
    expect(result).toEqual({ state: "none", reason: "posture_not_offered" });
    expect(generate).not.toHaveBeenCalled();
  });
  it("PHY12 fix 5: a lying saved pose gets no lean-forward, not even a saved clip", async () => {
    const savedLying = liveClip({ movement: "lean-forward", source: "fallback" });
    const readText = vi.fn(async (path: string) =>
      path.endsWith("patient_test_v1__lying__lean-forward.json") ? JSON.stringify(savedLying) : null,
    );
    const generate = vi.fn(async () => liveClip({ movement: "lean-forward" }));
    const result = await resolveActorMovement({
      movementId: "lean-forward",
      person: "patient_test_v1",
      scenario: edChestPainScenario,
      posePort: { restingPoseForPerson: async () => ({ pose: { bones: {} }, posture: "lying", source: "test" }) },
      glbForPerson,
      motionPort: { generate },
      fallbackDir: "/saved",
      readText,
    });
    expect(result).toEqual({ state: "none", reason: "posture_not_offered" });
    expect(generate).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
  });
  it("PHY12 fix 9: resolveActorMovement passes the per-request seed to the port", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const port: MotionServicePort = {
      generate: async (request) => {
        seen.push(request as unknown as Record<string, unknown>);
        return liveClip();
      },
    };
    const result = await resolveActorMovement({ ...baseDeps, motionPort: port, seed: 777001 });
    expect(result.state).toBe("live");
    expect(seen[0]?.["seed"]).toBe(777001);
  });
  it("PHY12 fix 9: the HTTP port sends the request seed, not a fixed 42", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      seen.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify(liveClip()), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const port = createHttpMotionServicePort({ baseUrl: "http://127.0.0.1:18796", fetchImpl });
    await port.generate({
      movement: "raise-right-arm",
      person: "p1",
      posture: "seated",
      glbPath: "/tmp/p1.glb",
      restingPose: { bones: {} },
      seed: 424242,
    });
    expect(seen[0]?.["seed"]).toBe(424242);
  });
  it("point-at-monitor without a target records target_point_unavailable", async () => {
    const result = await resolveActorMovement({
      ...baseDeps,
      movementId: "point-at-monitor",
      motionPort: portReturning(liveClip({ movement: "point-at-monitor" })),
    });
    expect(result).toEqual({ state: "none", reason: "target_point_unavailable" });
  });
  it("PHY11: point-at-monitor with a bundle monitor target goes live with the direction in the person's frame", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const port: MotionServicePort = {
      generate: async (request) => {
        seen.push(request as unknown as Record<string, unknown>);
        return liveClip({ movement: "point-at-monitor" });
      },
    };
    const result = await resolveActorMovement({
      ...baseDeps,
      movementId: "point-at-monitor",
      motionPort: port,
      monitorTargetForPerson: async () => [0.4, 0.1, -0.9],
    });
    expect(result.state).toBe("live");
    expect(seen[0]?.["targetDirection"]).toEqual([0.4, 0.1, -0.9]);
  });
  it("PHY11: a bundle with no monitor does not offer point-at-monitor and never calls the service", async () => {
    const generate = vi.fn(async () => liveClip({ movement: "point-at-monitor" }));
    const result = await resolveActorMovement({
      ...baseDeps,
      movementId: "point-at-monitor",
      motionPort: { generate },
      monitorTargetForPerson: async () => null,
    });
    expect(result).toEqual({ state: "none", reason: "monitor_unavailable" });
    expect(generate).not.toHaveBeenCalled();
  });
  it("PHY11b review: no monitor in the bundle means no saved fallback either", async () => {
    const readText = async (path: string) =>
      path.endsWith("__seated__point-at-monitor.json")
        ? JSON.stringify(liveClip({ movement: "point-at-monitor", source: "fallback" }))
        : null;
    const result = await resolveActorMovement({
      ...baseDeps,
      movementId: "point-at-monitor",
      motionPort: portReturning(liveClip({ movement: "point-at-monitor" })),
      monitorTargetForPerson: async () => null,
      fallbackDir: "/fallbacks",
      readText,
    });
    expect(result).toEqual({ state: "none", reason: "monitor_unavailable" });
  });
  it("PHY11b: a plain behind-the-head refusal is final and serves no fallback", async () => {
    const plain = "monitor behind head: the monitor is behind the person's head, so they cannot point at it while lying down";
    const readText = async (path: string) =>
      path.endsWith("__seated__point-at-monitor.json")
        ? JSON.stringify(liveClip({ movement: "point-at-monitor", source: "fallback" }))
        : null;
    const result = await resolveActorMovement({
      ...baseDeps,
      movementId: "point-at-monitor",
      motionPort: portReturning({ ok: false, status: "refused", reason: "monitor_behind_head", plainReason: plain }),
      monitorTargetForPerson: async () => [0.1, 0.2, -1],
      fallbackDir: "/fallbacks",
      readText,
    });
    expect(result).toEqual({ state: "none", reason: plain });
  });
  it("serves a saved pointing clip only where the monitor is still in the same direction", async () => {
    const serve = (saved: unknown) =>
      resolveActorMovement({
        ...baseDeps,
        movementId: "point-at-monitor",
        motionPort: null,
        monitorTargetForPerson: async () => [2, 0.1, 1],
        fallbackDir: "/fallbacks",
        readText: async (path: string) =>
          path.endsWith("__seated__point-at-monitor.json")
            ? JSON.stringify({ ...liveClip({ movement: "point-at-monitor", source: "fallback" }), target_direction: saved })
            : null,
      });
    expect((await serve([4, 0.2, 2])).state).toBe("fallback");
    expect(await serve([-2, 0.1, 1])).toEqual({ state: "none", reason: "motion_service_off" });
    expect(await serve(undefined)).toEqual({ state: "none", reason: "motion_service_off" });
  });
  it("PHY11b: a saved clip whose goal failed is not served", async () => {
    const validation = validateMotionClip(
      liveClip({ source: "fallback", checks: { passed: true, failed: [], goalPassed: false } }),
      "raise-right-arm",
    );
    expect(validation).toMatchObject({ ok: false, reason: "goal_not_passed" });
  });
  it("PHY11: the HTTP port forwards target_direction", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      seen.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify(liveClip({ movement: "point-at-monitor" })), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const port = createHttpMotionServicePort({ baseUrl: "http://127.0.0.1:18796", fetchImpl });
    await port.generate({
      movement: "point-at-monitor",
      person: "p1",
      posture: "lying",
      glbPath: "/tmp/p1.glb",
      restingPose: { bones: {} },
      targetDirection: [0.4, 0.1, -0.9],
    });
    expect(seen[0]?.["target_direction"]).toEqual([0.4, 0.1, -0.9]);
  });
});

describe("monitorDirectionInPersonFrame (PHY11)", () => {
  const layoutWith = (overrides: Partial<ServedLayout>): ServedLayout => ({
    room: { widthM: 4, depthM: 4, ceilingHeightM: 2.6 },
    supports: [],
    actors: [],
    equipment: [],
    wallFixtures: [],
    ...overrides,
  });
  it("seated facing runtime +Z: a monitor to the person's left is +X in the GLB frame", () => {
    const dir = monitorDirectionInPersonFrame(
      layoutWith({
        actors: [{ actorId: "p1", posture: "seated", position: { x: 0, z: 0 }, headingRadians: 0 }],
        equipment: [{ equipmentId: "bedside_monitor_equipment", planEquipmentId: "bedside-monitor", position: { x: 1.2, z: 0.3 }, headingRadians: 0, label: "Monitor" }],
      }),
      "p1",
    );
    expect(dir).not.toBeNull();
    expect(dir?.[0]).toBeCloseTo(1.2, 9);
    expect(dir?.[2]).toBeCloseTo(0.3, 9);
    expect(dir?.[1]).toBeCloseTo(1.1 - 1.15, 9);
  });
  it("supine with head toward runtime -X: a monitor at runtime +Z resolves through the lying frame", () => {
    // heading 0 puts the head at (-cos0, sin0) = (-1, 0); runtime +Z from the
    // actor is the person's right side, which is -Z_glb... side_glb is -Z, so
    // d·side = -(dz) = -1 and glb z = -(d·side) = +1. Torso component is 0.
    const dir = monitorDirectionInPersonFrame(
      layoutWith({
        supports: [{ actorId: "p1", supportKind: "bed", glbFileName: "bed.glb", fixtureSlotId: "bed", position: { x: 0, z: 0 }, headingRadians: 0, footprintMeters: { w: 2, d: 0.9 }, deckTopYMeters: 0.72 }],
        actors: [{ actorId: "p1", posture: "supine", position: { x: 0, z: 0 }, headingRadians: 0 }],
        equipment: [{ equipmentId: "bedside_monitor_equipment", planEquipmentId: "bedside-monitor", position: { x: 0, z: 1 }, headingRadians: 0, label: "Monitor" }],
      }),
      "p1",
    );
    expect(dir?.[0]).toBeCloseTo(0, 9);
    expect(dir?.[2]).toBeCloseTo(1, 9);
    expect(dir?.[1]).toBeCloseTo(1.1 - (0.72 + 0.12), 9);
  });
  it("PHY11b supine bed with support heading pi: a monitor past the foot end is -X in the service frame", () => {
    // PHY11 proof geometry: bed support yawed pi (head at support +X lands
    // at runtime -X, headboard west), actor heading 0 (supine convention),
    // monitor at runtime +X past the foot end. Service direction must be
    // toward the feet: -X. The old anatomical decomposition returned +X
    // (toward the headboard) and the patient pointed the wrong way.
    const dir = monitorDirectionInPersonFrame(
      layoutWith({
        supports: [{ actorId: "p1", supportKind: "bed", glbFileName: "bed.glb", fixtureSlotId: "bed", position: { x: 0, z: 0 }, headingRadians: Math.PI, footprintMeters: { w: 2, d: 0.9 }, deckTopYMeters: 0.59 }],
        actors: [{ actorId: "p1", posture: "supine", position: { x: -0.875, z: -0.135 }, headingRadians: 0 }],
        equipment: [{ equipmentId: "bedside_monitor_equipment", planEquipmentId: "bedside-monitor", position: { x: 1.82, z: -0.145 }, headingRadians: -Math.PI / 2, label: "Monitor" }],
      }),
      "p1",
    );
    expect(dir?.[0]).toBeCloseTo(-2.695, 9);
    expect(dir?.[2]).toBeCloseTo(0.01, 9);
    expect(dir?.[1]).toBeCloseTo(1.1 - (0.59 + 0.12), 9);
  });
  it("PHY11b supine with a non-zero support heading resolves through the support yaw", () => {
    // Support yaw +90deg (bed +X head axis lands at runtime -Z), actor
    // heading -90deg (supine convention for that head direction). A
    // monitor at runtime +X from the actor is service +Z: the old
    // decomposition returned -Z.
    const dir = monitorDirectionInPersonFrame(
      layoutWith({
        supports: [{ actorId: "p1", supportKind: "bed", glbFileName: "bed.glb", fixtureSlotId: "bed", position: { x: 0, z: 0 }, headingRadians: Math.PI / 2, footprintMeters: { w: 2, d: 0.9 }, deckTopYMeters: 0.72 }],
        actors: [{ actorId: "p1", posture: "supine", position: { x: 0, z: 0 }, headingRadians: -Math.PI / 2 }],
        equipment: [{ equipmentId: "bedside_monitor_equipment", planEquipmentId: "bedside-monitor", position: { x: 1, z: 0 }, headingRadians: 0, label: "Monitor" }],
      }),
      "p1",
    );
    expect(dir?.[0]).toBeCloseTo(0, 9);
    expect(dir?.[2]).toBeCloseTo(1, 9);
  });
  it("PHY11b seated with a non-zero heading resolves through the chair yaw", () => {
    // Chair/actor heading 2.0 rad; monitor at runtime (+1.0, +0.5).
    // Inverse yaw: x' = cos2*1 - sin2*0.5 = -0.8708, z' = sin2*1 + cos2*0.5 = 0.7013.
    const dir = monitorDirectionInPersonFrame(
      layoutWith({
        supports: [{ actorId: "p1", supportKind: "chair", glbFileName: "chair.glb", fixtureSlotId: "family_chair", position: { x: 0, z: 0 }, headingRadians: 2.0, footprintMeters: { w: 0.4, d: 0.4 }, seatHeightMeters: 0.45 }],
        actors: [{ actorId: "p1", posture: "seated", position: { x: 0, z: 0 }, headingRadians: 2.0 }],
        equipment: [{ equipmentId: "bedside_monitor_equipment", planEquipmentId: "bedside-monitor", position: { x: 1, z: 0.5 }, headingRadians: 0, label: "Monitor" }],
      }),
      "p1",
    );
    expect(dir?.[0]).toBeCloseTo(-0.8708, 3);
    expect(dir?.[2]).toBeCloseTo(0.7013, 3);
    expect(dir?.[1]).toBeCloseTo(1.1 - 1.15, 9);
  });
  it("no monitor in the bundle layout returns null", () => {
    expect(
      monitorDirectionInPersonFrame(
        layoutWith({ actors: [{ actorId: "p1", posture: "seated", position: { x: 0, z: 0 }, headingRadians: 0 }] }),
        "p1",
      ),
    ).toBeNull();
  });
});

describe("createRestingPosePort candidates", () => {
  it("env file override wins and posture is normalised (supine -> lying)", async () => {
    const readText = async (path: string) =>
      path === "/env/pose.json" ? JSON.stringify({ bones: { root: [0, 0, 0, 1] }, posture: "supine" }) : null;
    const port = createRestingPosePort({
      readText,
      env: { OPENCLINXR_RESTING_POSE_FILE: "/env/pose.json" },
    });
    const found = await port.restingPoseForPerson({ scenario: edChestPainScenario, actorId: "a1" });
    expect(found?.posture).toBe("lying");
    expect(found?.source).toContain("OPENCLINXR_RESTING_POSE_FILE");
  });
  it("falls through the env dir to the pose of the approved bundle", async () => {
    const seen: string[] = [];
    const readText = async (path: string) => {
      seen.push(path);
      return path === "/pinned/a1.json" ? JSON.stringify({ bones: { root: [0, 0, 0, 1] }, posture: "seated" }) : null;
    };
    const builtActor = async ({ actorId }: { actorId: string }) =>
      actorId === "a1" ? ({ restingPose: { abs: "/pinned/a1.json", rel: "a1.json" } } as unknown as ResolvedActor) : null;
    const port = createRestingPosePort({ readText, env: { OPENCLINXR_RESTING_POSE_DIR: "/posedir" }, builtActor });
    const found = await port.restingPoseForPerson({ scenario: edChestPainScenario, actorId: "a1" });
    expect(found?.source).toBe("bundle:resting-pose");
    expect(seen).toEqual(["/posedir/a1.json", `/posedir/${edChestPainScenario.scenarioId}__a1.json`, "/pinned/a1.json"]);
    expect(await port.restingPoseForPerson({ scenario: edChestPainScenario, actorId: "nobody" })).toBeNull();
  });
  it("a pose without a bones record is skipped, not returned", async () => {
    const port = createRestingPosePort({
      readText: async () => JSON.stringify({ posture: "seated" }),
      env: { OPENCLINXR_RESTING_POSE_FILE: "/env/pose.json" },
    });
    expect(await port.restingPoseForPerson({ scenario: edChestPainScenario, actorId: "a1" })).toBeNull();
  });
});
