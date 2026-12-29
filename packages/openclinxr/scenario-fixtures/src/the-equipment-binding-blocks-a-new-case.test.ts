import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { describe, expect, it } from "vitest";
import { buildDynamicEncounterFactoryPlanningProjection } from "./index.js";

/**
 * A required equipment phrase with no room item (or more than one possible
 * item) is listed among the things to fix before approval for a NEW case.
 * A shipped bank case is not retro-blocked: the same phrases are warnings.
 * A deliberately-left-out item is neither.
 */
function projectionRow(scenario: (typeof scenarioBank)[number]) {
  return buildDynamicEncounterFactoryPlanningProjection(
    [scenario],
    scenario.scenarioId,
  ).scenarios[0]!;
}

describe("equipment binding in the factory planning projection", () => {
  it("(1) a shipped case carries unresolved phrases as warnings, not blockers", () => {
    const ed = scenarioBank.find((s) => s.scenarioId === "ed_chest_pain_priority_v1")!;
    const row = projectionRow(ed);
    const byPhrase = new Map(row.equipmentBindingRows.map((entry) => [entry.authoredPhrase, entry]));

    // Its own assetNeeds resolve "stretcher" to the stretcher item.
    expect(byPhrase.get("stretcher")?.status).toBe("found");
    expect(byPhrase.get("stretcher")?.boundEquipmentId).toBe("stretcher_equipment");
    expect(byPhrase.get("12-lead ECG machine")?.boundEquipmentId).toBe("ecg_cart_equipment");
    // No room item exists for the oxygen cannula phrase, and it is named.
    expect(byPhrase.get("oxygen nasal cannula")?.status).toBe("not_available");
    expect(row.equipmentBindingWarnings).toContain("oxygen nasal cannula");
    expect(row.factoryPlanningMetadataBlockers).not.toContain("equipment_unavailable");
    expect(row.factoryPlanningMetadataBlockers).not.toContain("equipment_ambiguous");
  });

  it("(2) a NEW case with an unavailable and an ambiguous phrase is blocked on both, by name in the rows", () => {
    const base = scenarioBank.find((s) => s.scenarioId === "ed_chest_pain_priority_v1")!;
    const fresh = {
      ...base,
      scenarioId: "brand_new_equipment_case_v1",
      equipment: ["12-lead ECG machine", "defibrillator", "monitor", "wall clock"],
      assetNeeds: [],
    };
    const row = projectionRow(fresh);
    const byPhrase = new Map(row.equipmentBindingRows.map((entry) => [entry.authoredPhrase, entry]));

    expect(byPhrase.get("12-lead ECG machine")?.status).toBe("found");
    expect(byPhrase.get("defibrillator")?.status).toBe("not_available");
    expect(byPhrase.get("monitor")?.status).toBe("ambiguous");
    expect(byPhrase.get("monitor")?.candidateEquipmentIds).toEqual([
      "bedside_monitor_equipment",
      "vital_signs_monitor_equipment",
    ]);
    expect(row.factoryPlanningMetadataBlockers).toContain("equipment_unavailable");
    expect(row.factoryPlanningMetadataBlockers).toContain("equipment_ambiguous");
    expect(row.equipmentBindingWarnings).toEqual([]);
  });

  it("(3) a deliberately left out item is neither a blocker nor a warning", () => {
    const base = scenarioBank.find((s) => s.scenarioId === "ed_chest_pain_priority_v1")!;
    const fresh = {
      ...base,
      scenarioId: "brand_new_left_out_case_v1",
      equipment: ["wall clock"],
      assetNeeds: [],
      equipmentDecisions: { intentionallyAbsentEquipmentIds: ["wall_clock_equipment"] },
    };
    const row = projectionRow(fresh);
    expect(row.equipmentBindingRows[0]?.status).toBe("intentionally_absent");
    expect(row.factoryPlanningMetadataBlockers).not.toContain("equipment_unavailable");
    expect(row.factoryPlanningMetadataBlockers).not.toContain("equipment_ambiguous");
    expect(row.equipmentBindingWarnings).toEqual([]);
  });

  it("(4) COUNTERWEIGHT: a new case whose phrases all resolve has no equipment blocker", () => {
    const base = scenarioBank.find((s) => s.scenarioId === "ed_chest_pain_priority_v1")!;
    const fresh = {
      ...base,
      scenarioId: "brand_new_resolved_case_v1",
      equipment: ["12-lead ECG machine", "wall clock"],
      assetNeeds: [],
    };
    const row = projectionRow(fresh);
    expect(row.equipmentBindingRows.every((entry) => entry.status === "found")).toBe(true);
    expect(row.factoryPlanningMetadataBlockers).not.toContain("equipment_unavailable");
    expect(row.factoryPlanningMetadataBlockers).not.toContain("equipment_ambiguous");
  });
});
