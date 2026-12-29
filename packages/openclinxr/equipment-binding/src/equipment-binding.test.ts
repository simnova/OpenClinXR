import { bindScenarioEquipment, ROOM_EQUIPMENT_ITEMS } from "@openclinxr/equipment-binding";
import { describe, expect, it } from "vitest";

/**
 * Restored from the deleted asset-registry test
 * `the-scene-contents-bind-or-refuse.test.ts` (3cfe0e4bc0^), adapted to the
 * Scenario shape: phrases on `equipment`, ids on `assetNeeds`, deliberate
 * refusals on `equipmentDecisions`. The deleted planner-only cases
 * (requirement sources, realized copy ids, approved alternatives) are not
 * restored: this input has no such fields, and realized copies stay owned
 * by asset-registry's case-runtime-equipment module. Every restored
 * assertion below keeps its original expected values unless the room list
 * itself has changed what is true (noted per test).
 */
describe("scenario equipment phrases bind through a reviewed table, or refuse", () => {
  it("(1) the bare stretcher phrase binds to the one stretcher item in the room list", () => {
    // The ED stretcher bed spelling is an authored alias for the stretcher
    // item, not a second item: it has no builder arm and no GLB model of its
    // own in the room list, so there is no ambiguity left to keep.
    const rows = bindScenarioEquipment({ equipment: ["stretcher"] });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("found_not_placed");
    expect(rows[0]?.boundEquipmentId).toBe("stretcher_equipment");
    expect(rows[0]?.boundEquipmentLabel).toBe("Stretcher");
    expect(rows[0]?.candidateEquipmentIds).toEqual(["stretcher_equipment"]);
  });

  it("(2) COUNTERWEIGHT: the unambiguous phrases DO bind, so the refusal is not blanket", () => {
    const rows = bindScenarioEquipment({
      equipment: [
        "12-lead ECG machine",
        "bedside monitor",
        "IV pole",
        "oxygen nasal cannula",
        "wall clock",
        "defibrillator",
      ],
    });
    const bound = rows.filter((row) => row.boundEquipmentId !== null);
    expect(bound).toHaveLength(5);
    expect(rows.find((row) => row.authoredPhrase === "12-lead ECG machine")?.boundEquipmentId)
      .toBe("ecg_cart_equipment");
    for (const row of bound) expect(row.precedence).toBe("reviewed_alias");
    // The one phrase with no room item stays unbound, named.
    expect(rows.find((row) => row.authoredPhrase === "defibrillator")?.status)
      .toBe("not_available");
  });

  it("(3) an authored asset-need id OUTRANKS the alias, and resolves the ambiguity", () => {
    const rows = bindScenarioEquipment({
      equipment: ["stretcher"],
      assetNeeds: [{ assetId: "ed_stretcher_bed_equipment" }],
    });
    expect(rows[0]?.status).toBe("found_not_placed");
    expect(rows[0]?.boundEquipmentId).toBe("stretcher_equipment");
    expect(rows[0]?.precedence).toBe("authored_asset_need_id");
  });

  it("(3b) an authored asset-need ALIAS id binds the item it names", () => {
    const rows = bindScenarioEquipment({
      equipment: ["IV pole"],
      assetNeeds: [{ assetId: "iv_pole_equipment" }],
    });
    expect(rows[0]?.boundEquipmentId).toBe("iv_stand_equipment");
    expect(rows[0]?.precedence).toBe("authored_asset_need_id");
  });

  it("(4) a phrase with NO reviewed item is not_available — strings are not catalogue keys", () => {
    const rows = bindScenarioEquipment({ equipment: ["defibrillator"] });
    expect(rows[0]?.status).toBe("not_available");
    expect(rows[0]?.boundEquipmentId).toBeNull();
    expect(rows[0]?.candidateEquipmentIds).toEqual([]);
  });

  it("(5) an INTENTIONALLY ABSENT item stays as a row, binds to nothing and is not a refusal", () => {
    const rows = bindScenarioEquipment({
      equipment: ["wall clock"],
      equipmentDecisions: { intentionallyAbsentEquipmentIds: ["wall_clock_equipment"] },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("intentionally_absent");
    expect(rows[0]?.boundEquipmentId).toBeNull();
  });

  it("(5b) a deliberate refusal by AUTHORED alias id covers the phrase for the item it names", () => {
    const rows = bindScenarioEquipment({
      equipment: ["12-lead ECG machine"],
      equipmentDecisions: { intentionallyAbsentEquipmentIds: ["12_lead_ecg_machine_equipment"] },
    });
    expect(rows[0]?.status).toBe("intentionally_absent");
  });

  it("(6) every shipped phrase is classified: no phrase is dropped or merged", () => {
    // The 74 distinct phrases measured over the 15 shipped cases
    // (2026-12-29). Each must produce exactly one row.
    const phrases = [
      "12-lead ECG machine", "CT direction sign", "EHR laptop", "EHR screen",
      "IV pole", "IV pump", "OB triage bed", "abdominal dressing",
      "abdominal exam light", "abdominal exam zone", "antipyretic tray",
      "bedside monitor", "blood-culture kit", "blood-pressure cuff",
      "call bell", "call light", "caption panel", "chairs", "clinic chairs",
      "clipboard rooming notes", "consultation desk", "crutches",
      "digital thermometer", "drain", "elastic knee sleeve", "exam table",
      "fall-risk sign", "family chair", "fetal monitor", "glucose meter",
      "goniometer", "home glucose log", "hospital bed", "hydration supplies",
      "ice pack", "imaging report panel", "incentive spirometer",
      "inhaler spacer", "joint diagram", "lab results panel",
      "low-bandwidth indicator", "medication bottles", "medication cart",
      "medication list", "monitor", "nebulizer mask", "neuro exam card",
      "observation checklist", "oxygen cannula", "oxygen nasal cannula",
      "oxygen wall port", "panic button", "parent chair",
      "pediatric stretcher", "post-op bed", "privacy curtain",
      "privacy notice", "pulse oximeter", "sepsis alert panel", "side rails",
      "simulated EHR panel", "small table", "soft lighting", "stretcher",
      "surgical consult phone", "tablet interpreter station", "tissue box",
      "two chairs", "urine cup", "video visit frame", "vitals board",
      "vitals panel", "wall clock", "whiteboard",
    ];
    const rows = bindScenarioEquipment({ equipment: phrases });
    expect(rows.map((row) => row.authoredPhrase)).toEqual(phrases);
    for (const row of rows) {
      expect(["found", "found_not_placed", "ambiguous", "not_available"]).toContain(row.status);
      if (row.status === "found" || row.status === "found_not_placed") {
        expect(row.candidateEquipmentIds).toHaveLength(1);
        expect(row.boundEquipmentLabel).toBeTruthy();
      }
      if (row.status === "ambiguous") expect(row.candidateEquipmentIds.length).toBeGreaterThan(1);
    }
  });

  it("(7) a bare generic word stays ambiguous with every monitor item, even with other assets present", () => {
    const rows = bindScenarioEquipment({
      equipment: ["monitor"],
      assetNeeds: [{ assetId: "pulse_oximeter_equipment" }],
    });
    expect(rows[0]?.status).toBe("ambiguous");
    expect(rows[0]?.candidateEquipmentIds).toEqual([
      "bedside_monitor_equipment",
      "vital_signs_monitor_equipment",
      "monitor_equipment",
    ]);
    expect(rows[0]?.candidateEquipmentLabels).toEqual([
      "Bedside monitor",
      "Vital signs monitor",
      "Wall monitor",
    ]);
  });

  it("(8) capitals and spacing do not hide an item, and the author's own words are kept", () => {
    const [row] = bindScenarioEquipment({ equipment: ["  Hospital  Bed "] });
    expect(row).toMatchObject({ authoredPhrase: "  Hospital  Bed ", status: "found_not_placed", boundEquipmentId: "hospital_bed_equipment" });
  });

  it("(9) a case that needs both monitors has not said which one \"monitor\" means", () => {
    const [row] = bindScenarioEquipment({
      equipment: ["monitor"],
      assetNeeds: [{ assetId: "bedside_monitor_equipment" }, { assetId: "vital_signs_monitor_equipment" }],
    });
    expect(row).toMatchObject({ status: "ambiguous", boundEquipmentId: null });
  });

  it("(10) drawable is not placed: only the default pair is found in this room", () => {
    const rows = bindScenarioEquipment({
      equipment: ["12-lead ECG machine", "IV pump", "IV pole", "wall clock", "pulse oximeter", "pediatric stretcher", "medication cart"],
    });
    const byPhrase = new Map(rows.map((row) => [row.authoredPhrase, row]));
    // The placed GLB pair: the ECG cart and the IV pump model on its pole.
    expect(byPhrase.get("12-lead ECG machine")).toMatchObject({ status: "found", boundEquipmentId: "ecg_cart_equipment", boundEquipmentLabel: "ECG cart" });
    expect(byPhrase.get("IV pump")).toMatchObject({ status: "found", boundEquipmentId: "iv_stand_equipment", boundEquipmentLabel: "IV pump on a pole" });
    expect(byPhrase.get("IV pole")).toMatchObject({ status: "found", boundEquipmentId: "iv_stand_equipment" });
    // Items the room can draw but this case's room does not place.
    expect(byPhrase.get("wall clock")).toMatchObject({ status: "found_not_placed", boundEquipmentLabel: "Wall clock" });
    expect(byPhrase.get("pulse oximeter")).toMatchObject({ status: "found_not_placed", boundEquipmentId: "pulse_oximeter_equipment", boundEquipmentLabel: "Pulse oximeter" });
    expect(byPhrase.get("pediatric stretcher")).toMatchObject({ status: "found_not_placed", boundEquipmentId: "pediatric_stretcher_equipment" });
    expect(byPhrase.get("medication cart")).toMatchObject({ status: "found_not_placed", boundEquipmentId: "medication_cart_equipment" });
  });

  it("(11) qualified phrases bind to the qualified item, and sign prose binds to the wall sign", () => {
    const rows = bindScenarioEquipment({
      equipment: [
        "fetal monitor", "post-op bed", "parent chair", "call light", "whiteboard",
        "CT direction sign", "fall-risk sign", "privacy notice", "sepsis alert panel",
        "glucose meter", "oxygen cannula", "simulated EHR panel", "tablet interpreter station",
      ],
    });
    const byPhrase = new Map(rows.map((row) => [row.authoredPhrase, row.boundEquipmentId]));
    expect(byPhrase.get("fetal monitor")).toBe("fetal_monitor_equipment");
    expect(byPhrase.get("post-op bed")).toBe("post_op_bed_equipment");
    expect(byPhrase.get("parent chair")).toBe("parent_chair_equipment");
    expect(byPhrase.get("call light")).toBe("call_bell_equipment");
    expect(byPhrase.get("whiteboard")).toBe("safety_plan_whiteboard_equipment");
    expect(byPhrase.get("CT direction sign")).toBe("wall_sign_equipment");
    expect(byPhrase.get("fall-risk sign")).toBe("wall_sign_equipment");
    expect(byPhrase.get("privacy notice")).toBe("wall_sign_equipment");
    expect(byPhrase.get("sepsis alert panel")).toBe("wall_sign_equipment");
    expect(byPhrase.get("glucose meter")).toBe("glucometer_review_equipment");
    expect(byPhrase.get("oxygen cannula")).toBe("oxygen_nasal_cannula_equipment");
    expect(byPhrase.get("simulated EHR panel")).toBe("ehr_screen_equipment");
    expect(byPhrase.get("tablet interpreter station")).toBe("tablet_visit_equipment");
    for (const row of rows) expect(row.status).toBe("found_not_placed");
  });

  it("(12) every list entry has a builder or a model, a plain label, and a unique id", () => {
    expect(ROOM_EQUIPMENT_ITEMS).toHaveLength(59);
    const ids = ROOM_EQUIPMENT_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of ROOM_EQUIPMENT_ITEMS) {
      expect(item.hasParametricBuilder || item.gltfFileName !== undefined, item.id).toBe(true);
      expect(item.displayLabel.length, item.id).toBeGreaterThan(0);
      expect(item.displayLabel, item.id).not.toContain("_equipment");
      expect(item.id.endsWith("_equipment"), item.id).toBe(true);
    }
    expect(ROOM_EQUIPMENT_ITEMS.filter((item) => item.isLocalBundleDefault).map((item) => item.id))
      .toEqual(["ecg_cart_equipment", "iv_stand_equipment"]);
    expect(ROOM_EQUIPMENT_ITEMS.filter((item) => item.gltfFileName !== undefined)).toHaveLength(10);
    expect(ROOM_EQUIPMENT_ITEMS.filter((item) => item.hasParametricBuilder)).toHaveLength(56);
    expect(ROOM_EQUIPMENT_ITEMS.filter((item) => item.isParametricKind)).toHaveLength(51);
  });

  it("(13) a refusal of a default pair item stays a refusal row, in the ED bay and elsewhere", () => {
    const [edRow] = bindScenarioEquipment({
      scenarioId: "ed_chest_pain_priority_v1",
      equipment: ["12-lead ECG machine"],
      equipmentDecisions: { intentionallyAbsentEquipmentIds: ["ecg_cart_equipment"] },
    });
    expect(edRow?.status).toBe("intentionally_absent");
    const [wardRow] = bindScenarioEquipment({
      scenarioId: "ward_delirium_med_rec_v1",
      equipment: ["IV pump"],
      equipmentDecisions: { intentionallyAbsentEquipmentIds: ["iv_stand_equipment"] },
    });
    expect(wardRow?.status).toBe("intentionally_absent");
  });
});
