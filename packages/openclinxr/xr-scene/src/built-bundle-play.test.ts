/**
 * F4 — client play resolution for a built bundle.
 *
 * Known-good: authored cases today play the shipped cast pool and shipped
 * rooms (bundleMismatch hides them) while dialogue reads the authored case.
 * F4: an approved case with a verified bundle plays ONLY that bundle —
 * person, LOD catalog, hair index/groom, room and bundle equipment — and a
 * refused bundle never falls back to a shipped stand-in for learners.
 */
import { describe, expect, it } from "vitest";
import {
  builtBundleGlbUrlForActor,
  resolveBuiltBundlePlay,
  synthesizeLearnerBundleFromBuiltBundle,
  type BuiltBundleManifestBody,
} from "./built-bundle-play.js";
import { createExplicitLearnerCaseContext } from "./explicit-learner-case.js";

const API = "http://127.0.0.1:3100";
const CASE_ID = "f4_built_case_v1";

const manifest: BuiltBundleManifestBody = {
  play: "built",
  bundleIdentity: "a".repeat(64),
  version: 1,
  actors: [
    {
      actorId: "patient_f4_v1",
      role: "patient",
      glb: `/scenarios/${CASE_ID}/built-bundle/files/a0glb`,
      lodCatalog: `/scenarios/${CASE_ID}/built-bundle/lod/a0/manifest.json`,
      hairIndex: `/scenarios/${CASE_ID}/built-bundle/files/a0hairindex`,
      hairGroom: `/scenarios/${CASE_ID}/built-bundle/files/a0hair`,
      sha256: { glb: "b".repeat(64) },
    },
  ],
  room: {
    glb: `/scenarios/${CASE_ID}/built-bundle/files/roomglb`,
    rig: `/scenarios/${CASE_ID}/built-bundle/files/roomrig`,
  },
  equipment: [{ equipmentId: "ecg_cart_equipment", glb: `/scenarios/${CASE_ID}/built-bundle/files/e0glb` }],
};

describe("resolveBuiltBundlePlay (F4)", () => {
  it("plays a verified built bundle and maps the patient to its own GLB, never a shipped cast file", () => {
    const play = resolveBuiltBundlePlay(manifest, { apiBaseUrl: API, caseId: CASE_ID });
    expect(play.kind).toBe("built");
    if (play.kind !== "built") throw new Error("unreachable");
    expect(builtBundleGlbUrlForActor(play, "patient_f4_v1")).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/a0glb`);
    expect(builtBundleGlbUrlForActor(play, "someone_else")).toBeUndefined();
    expect(JSON.stringify(play)).not.toContain("generated-humanoids");
    expect(JSON.stringify(play)).not.toContain("mpfb-");
  });

  it("refuses a learner when the bundle is refused, with the plain message and no stand-in", () => {
    const play = resolveBuiltBundlePlay(
      { play: "refused", reason: "missing_bundle", error: "This case has no built patient and room yet. Build the patient and room, then it can be played." },
      { apiBaseUrl: API, caseId: CASE_ID },
    );
    expect(play.kind).toBe("refused");
    if (play.kind !== "refused") throw new Error("unreachable");
    expect(play.message).toContain("Build the patient and room");
  });

  it("a learner 409 refusal body keeps its plain words and reason", () => {
    const play = resolveBuiltBundlePlay(
      { error: "A built file for this case is damaged or missing. Build the patient and room again.", reason: "damaged_bundle" },
      { apiBaseUrl: API, caseId: CASE_ID },
    );
    expect(play).toEqual({
      kind: "refused",
      reason: "damaged_bundle",
      message: "A built file for this case is damaged or missing. Build the patient and room again.",
    });
  });

  it("a shipped case stays shipped (no built-bundle urls invented)", () => {
    const play = resolveBuiltBundlePlay({ play: "shipped" }, { apiBaseUrl: API, caseId: "ed_chest_pain_priority_v1" });
    expect(play.kind).toBe("shipped");
  });

  it("synthesizes a learner runtime bundle whose people, room and equipment all point at bundle slots", () => {
    const play = resolveBuiltBundlePlay(manifest, { apiBaseUrl: API, caseId: CASE_ID });
    if (play.kind !== "built") throw new Error("unreachable");
    const bundle = synthesizeLearnerBundleFromBuiltBundle(play, {
      scenarioId: CASE_ID,
      version: 1,
      environmentId: "ob_triage_room_v1",
      stationId: "station_f4",
    });
    expect(bundle.scenarioId).toBe(CASE_ID);
    expect(bundle.actors).toHaveLength(1);
    expect(bundle.actors[0]?.actorId).toBe("patient_f4_v1");
    expect(bundle.actors[0]?.model.blob.url).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/a0glb`);
    expect(bundle.actors[0]?.model.provenanceRefs).toContain(`built-bundle-lod:${API}/scenarios/${CASE_ID}/built-bundle/lod/a0/manifest.json`);
    expect(bundle.actors[0]?.model.provenanceRefs).toContain(`built-bundle-hair-index:${API}/scenarios/${CASE_ID}/built-bundle/files/a0hairindex`);
    expect(bundle.actors[0]?.model.provenanceRefs).toContain(`built-bundle-hair-groom:${API}/scenarios/${CASE_ID}/built-bundle/files/a0hair`);
    expect(bundle.environment.blob.url).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/roomglb`);
    expect(bundle.equipment.map((row) => row.equipmentId)).toEqual(["ecg_cart_equipment"]);
    expect(bundle.equipment[0]?.model.blob.url).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/e0glb`);
    expect(JSON.stringify(bundle)).not.toContain("generated-humanoids");
    expect(JSON.stringify(bundle)).not.toContain("/xr-assets/environment/");
    expect(JSON.stringify(bundle)).not.toContain("/xr-assets/medical-equipment/");
  });
});

describe("explicit case context with a built bundle playing (F4)", () => {
  it("an authored case playing its built bundle is not a bundle mismatch (no placeholder note)", async () => {
    const ctx = createExplicitLearnerCaseContext({
      requestedScenarioId: () => CASE_ID,
      explicitScenarioId: () => CASE_ID,
      runtimeContext: () => null,
      isBundleMismatch: () => false,
      isBuiltBundlePlaying: () => true,
    });
    const authored = {
      scenarioId: CASE_ID,
      version: 1,
      status: "approved",
      title: "F4 built case",
      actors: [{ actorId: "patient_f4_v1", role: "patient", displayName: "F4 Patient", openingUtterance: "I feel unwell today." }],
      requiredTraceTags: ["encounter_opening"],
    };
    const fetchFn = (async () =>
      ({ ok: true, status: 200, json: async () => ({ scenario: authored }) }) as Response) as typeof fetch;
    await ctx.resolve(API, fetchFn);
    expect(ctx.bundleMismatch()).toBe(false);
    expect(ctx.stationContext().bundlePlaceholderNote).toBeUndefined();
  });
});
