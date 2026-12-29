import { bindScenarioEquipment } from "@openclinxr/equipment-binding";
import { describe, expect, it } from "vitest";

/**
 * Restored from the deleted asset-registry test
 * `the-scene-contents-bind-or-refuse.test.ts` (3cfe0e4bc0^), adapted to the
 * Scenario shape: phrases on `equipment`, ids on `assetNeeds`, deliberate
 * refusals on `equipmentDecisions`. The deleted planner-only cases
 * (requirement sources, realized copy ids, approved alternatives) are not
 * restored: this input has no such fields, and realized copies stay owned
 * by asset-registry's case-runtime-equipment module. Every restored
 * assertion below keeps its original expected values.
 */
describe("scenario equipment phrases bind through a reviewed table, or refuse", () => {
  it("(1) an AMBIGUOUS phrase is refused with both candidates kept, not collapsed to one", () => {
    const rows = bindScenarioEquipment({ equipment: ["stretcher"] });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("ambiguous");
    expect(rows[0]?.boundEquipmentId).toBeNull();
    expect(rows[0]?.candidateEquipmentIds).toEqual([
      "stretcher_equipment",
      "ed_stretcher_bed_equipment",
    ]);
  });

  it("(2) COUNTERWEIGHT: the unambiguous phrases DO bind, so the refusal is not blanket", () => {
    const rows = bindScenarioEquipment({
      equipment: [
        "12-lead ECG machine",
        "bedside monitor",
        "IV pole",
        "oxygen nasal cannula",
        "wall clock",
      ],
    });
    const bound = rows.filter((row) => row.boundEquipmentId !== null);
    expect(bound).toHaveLength(4);
    expect(rows.find((row) => row.authoredPhrase === "12-lead ECG machine")?.boundEquipmentId)
      .toBe("ecg_cart_equipment");
    for (const row of bound) expect(row.precedence).toBe("reviewed_alias");
    // The one phrase with no room item stays unbound, named.
    expect(rows.find((row) => row.authoredPhrase === "oxygen nasal cannula")?.status)
      .toBe("not_available");
  });

  it("(3) an authored asset-need id OUTRANKS the alias, and resolves the ambiguity", () => {
    const rows = bindScenarioEquipment({
      equipment: ["stretcher"],
      assetNeeds: [{ assetId: "ed_stretcher_bed_equipment" }],
    });
    expect(rows[0]?.status).toBe("found");
    expect(rows[0]?.boundEquipmentId).toBe("ed_stretcher_bed_equipment");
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
      expect(["found", "ambiguous", "not_available"]).toContain(row.status);
      if (row.status === "found") expect(row.candidateEquipmentIds).toHaveLength(1);
      if (row.status === "ambiguous") expect(row.candidateEquipmentIds.length).toBeGreaterThan(1);
    }
  });

  it("(7) a bare generic word stays ambiguous with both monitor items, even with other assets present", () => {
    const rows = bindScenarioEquipment({
      equipment: ["monitor"],
      assetNeeds: [{ assetId: "pulse_oximeter_equipment" }],
    });
    expect(rows[0]?.status).toBe("ambiguous");
    expect(rows[0]?.candidateEquipmentIds).toEqual([
      "bedside_monitor_equipment",
      "vital_signs_monitor_equipment",
    ]);
  });

  it("(8) capitals and spacing do not hide an item, and the author's own words are kept", () => {
    const [row] = bindScenarioEquipment({ equipment: ["  Hospital  Bed "] });
    expect(row).toMatchObject({ authoredPhrase: "  Hospital  Bed ", status: "found", boundEquipmentId: "hospital_bed_equipment" });
  });

  it("(9) a case that needs both monitors has not said which one \"monitor\" means", () => {
    const [row] = bindScenarioEquipment({
      equipment: ["monitor"],
      assetNeeds: [{ assetId: "bedside_monitor_equipment" }, { assetId: "vital_signs_monitor_equipment" }],
    });
    expect(row).toMatchObject({ status: "ambiguous", boundEquipmentId: null });
  });
});
