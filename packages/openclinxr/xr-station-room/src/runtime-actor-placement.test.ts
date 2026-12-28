import { describe, expect, it } from "vitest";
import { defaultPatientActorPlacement, resolveRuntimeActorPlacement } from "./runtime-actor-placement.js";

/**
 * U7c — the placeholder patient of an authored case must rest on a surface
 * the case's room actually mounts. The server-generated bundle for a guided
 * authored case carries the ED manifest builder's fallback patient placement
 * (supine, "<room>:stretcher", at the ED stretcher anchor) whatever room the
 * case selected, so in a clinic room the body was planted on air at deck
 * height beside the chair. The room rule: stretcher slot first, then the
 * exam-surface slot, then the patient chair (seated), else standing on the
 * fallback plant. It fires only for the authored placeholder patient; a
 * built-in call (flag absent) resolves exactly as before.
 */
function bundleFor(env: string, extra: Record<string, unknown> = {}) {
  return {
    sceneManifest: {
      actorPlacements: {
        placeholder_patient: {
          slotKind: "primary_patient",
          position: { x: -0.9, y: 0, z: -0.1 },
          scale: { x: 1.06, y: 1.06, z: 1.06 },
          verticalOffsetMeters: 0,
          labelPrefix: "Patient",
          posture: "supine",
          supportInstanceId: `${env}:stretcher`,
          ...extra,
        },
      },
    },
  } as never;
}

function resolve(env: string, input: { authored?: boolean; extra?: Record<string, unknown>; mounted?: string[] } = {}) {
  return resolveRuntimeActorPlacement({
    bundle: bundleFor(env, input.extra),
    actorId: "placeholder_patient",
    fallback: defaultPatientActorPlacement,
    scenarioId: "u7c_authored_case_v1",
    environmentId: env,
    patientChairSeatHeightMeters: 0.45,
    ...(input.mounted ? { mountedSupportInstanceIds: input.mounted } : {}),
    ...(input.authored ? { authoredPlaceholderPatient: true } : {}),
  });
}

describe("authored placeholder patient rests on the room's own surface (U7c)", () => {
  it("CH5: a built case's own patient chair stands in a room whose kind has none", () => {
    // The pediatric bay normally has a stretcher and no patient chair. The room
    // plan of a built case brings the chair, so the child sits on it, and not on
    // the stretcher's spot (from where the nearest chair was the mother's).
    const env = "pediatric_urgent_care_bay_v1";
    const own = {
      posture: "seated", placementProvenance: "authored_intent", position: { x: -0.6, y: 0, z: -0.145 },
      supportInstanceId: `${env}:patient_chair`,
    };
    const supportMount = { glbFileName: "clinic-chair-kenney-cc0.glb", fixtureSlotId: "patient_chair", headingRadians: Math.PI, seatHeightMeters: 0.45 };
    const placed = resolve(env, { authored: true, extra: { ...own, supportMount }, mounted: [`${env}:family_chair`, `${env}:patient_chair`] });
    expect(placed.posture).toBe("seated");
    expect(placed.supportInstanceId).toBe(`${env}:patient_chair`);
    expect(placed.supportAcceptance?.accepted).toBe(true);
    // Without a chair of its own the old rule holds: the room's stretcher carries the patient.
    expect(resolve(env, { authored: true, extra: own }).posture).toBe("supine");
  });

  it("primary care: supine on the exam surface the room mounts, not the absent stretcher", () => {
    const placed = resolve("primary_care_clinic_room_v1", {
      authored: true,
      mounted: ["primary_care_clinic_room_v1:exam_surface", "primary_care_clinic_room_v1:patient_chair"],
    });
    expect(placed.posture).toBe("supine");
    expect(placed.position.x).toBeCloseTo(0.15, 6); expect(placed.position.z).toBeCloseTo(-0.9, 6);
    expect(placed.supportAcceptance?.requiredSupportInstanceId).toBe("primary_care_clinic_room_v1:exam_surface");
    expect(placed.supportAcceptance?.accepted).toBe(true);
    // The exam table's long axis is Z; the supine body's axis is X, so the
    // heading turns it along the table instead of across its width.
    expect(placed.headingRadians).toBeCloseTo(-Math.PI / 2, 6);
  });

  it("offset-stretcher room: supine on that room's stretcher slot position", () => {
    const placed = resolve("ob_triage_room_v1", {
      authored: true,
      mounted: ["ob_triage_room_v1:stretcher"],
    });
    expect(placed.posture).toBe("supine");
    expect(placed.position.x).toBeCloseTo(-2.05, 6); expect(placed.position.z).toBeCloseTo(-0.75, 6);
    expect(placed.supportAcceptance?.requiredSupportInstanceId).toBe("ob_triage_room_v1:stretcher");
  });

  it("chair-only room: seated on the patient chair the room mounts", () => {
    const placed = resolve("behavioral_health_private_room_v1", {
      authored: true,
      mounted: ["behavioral_health_private_room_v1:patient_chair"],
    });
    expect(placed.posture).toBe("seated");
    expect(placed.position.x).toBeCloseTo(-1.55, 6); expect(placed.position.z).toBeCloseTo(-0.85, 6);
    expect(placed.supportAcceptance?.requiredSupportInstanceId).toBe("behavioral_health_private_room_v1:patient_chair");
    expect(placed.verticalOffsetMeters).toBeCloseTo(0.42, 6);
  });

  it("telehealth: seated on its patient chair (the env rule already seats, position is the slot's)", () => {
    const placed = resolve("telehealth_home_visit_v1", {
      authored: true,
      mounted: ["telehealth_home_visit_v1:patient_chair"],
    });
    expect(placed.posture).toBe("seated");
    expect(placed.position.x).toBeCloseTo(-0.4, 6); expect(placed.position.z).toBeCloseTo(-0.2, 6);
  });

  it("ED bay: unchanged, supine at the ED stretcher anchor", () => {
    const placed = resolve("ed_exam_bay_v1", {
      authored: true,
      mounted: ["ed_exam_bay_v1:stretcher"],
    });
    expect(placed.posture).toBe("supine");
    expect(placed.position.x).toBeCloseTo(-0.9, 6); expect(placed.position.z).toBeCloseTo(-0.1, 6);
  });

  it("built-in control: without the authored flag the same primary-care input resolves exactly as before", () => {
    const placed = resolve("primary_care_clinic_room_v1", {
      mounted: ["primary_care_clinic_room_v1:exam_surface"],
    });
    expect(placed.posture).toBe("supine");
    expect(placed.position.x).toBeCloseTo(-0.9, 6); expect(placed.position.z).toBeCloseTo(-0.1, 6);
    expect(placed.supportAcceptance?.accepted).toBe(false);
  });

  it("authored-intent control: a case that authored its exam-table support keeps that exact placement", () => {
    const placed = resolve("primary_care_clinic_room_v1", {
      authored: true,
      extra: { supportInstanceId: "primary_care_clinic_room_v1:exam_surface", placementProvenance: "authored_intent" },
      mounted: ["primary_care_clinic_room_v1:exam_surface"],
    });
    expect(placed.posture).toBe("supine");
    expect(placed.position.x).toBeCloseTo(0.15, 6); expect(placed.position.z).toBeCloseTo(-0.9, 6);
    expect(placed.supportAcceptance?.requiredSupportInstanceId).toBe("primary_care_clinic_room_v1:exam_surface");
  });

  it("LAY2: a planned patient (authored intent + plant offset to the planned centre) lands on the plan, accepted", () => {
    const placed = resolve("ob_triage_room_v1", {
      authored: true,
      extra: {
        placementProvenance: "authored_intent",
        supportInstanceId: "ob_triage_room_v1:stretcher",
        position: { x: -0.875, y: 0, z: -0.135 },
        plantOffsetMeters: { x: -0.875 - -2.05, y: 0, z: -0.135 - -0.75 },
        headingRadians: 0,
      },
      mounted: ["ob_triage_room_v1:stretcher"],
    });
    expect(placed.posture).toBe("supine");
    expect(placed.position.x).toBeCloseTo(-0.875, 6);
    expect(placed.position.z).toBeCloseTo(-0.135, 6);
    expect(placed.headingRadians).toBe(0);
    expect(placed.supportAcceptance?.accepted).toBe(true);
  });

  it("built-in control: a placement that names no support keeps the fallback's", () => {
    const bundle = bundleFor("ed_exam_bay_v1") as unknown as { sceneManifest: { actorPlacements: { placeholder_patient: Record<string, unknown> } } };
    delete bundle.sceneManifest.actorPlacements.placeholder_patient["supportInstanceId"];
    const placed = resolveRuntimeActorPlacement({
      bundle: bundle as never,
      actorId: "placeholder_patient",
      fallback: { ...defaultPatientActorPlacement, supportInstanceId: "ed_exam_bay_v1:stretcher" },
      scenarioId: "ed_chest_pain_priority_v1",
      environmentId: "ed_exam_bay_v1",
      patientChairSeatHeightMeters: 0.45,
    });
    expect(placed.supportInstanceId).toBe("ed_exam_bay_v1:stretcher");
  });
});
