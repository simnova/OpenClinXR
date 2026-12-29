import { readFileSync } from "node:fs";
import { ROOM_EQUIPMENT_ITEMS } from "@openclinxr/equipment-binding";
import { buildDeclaredEquipmentGeometry, planStationEquipmentMounts, REAL_EQUIPMENT_GLTF_BY_ID } from "@openclinxr/xr-station";
import { describe, expect, it } from "vitest";

/**
 * The one room equipment list must tell the truth in both directions: a
 * builder arm with no list entry fails here, and a list entry with neither
 * a builder arm nor a GLB model fails here. The dispatcher switch is read
 * from its source because the arms are not otherwise enumerable without
 * publishing a second list.
 */
function builderArmIdsFromDispatcherSource(): string[] {
  const source = readFileSync(new URL("./station-equipment-builders.ts", import.meta.url), "utf8");
  const dispatch = source.slice(source.indexOf("buildDeclaredEquipmentGeometry"));
  return [...dispatch.matchAll(/case "([a-z0-9_]+)"/gu)].map((match) => match[1]!);
}

describe("the room equipment list matches the builders and the models", () => {
  it("(1) every dispatcher builder arm has a list entry flagged as a builder", () => {
    const arms = builderArmIdsFromDispatcherSource();
    expect(new Set(arms).size).toBe(arms.length);
    const listedBuilders = ROOM_EQUIPMENT_ITEMS.filter((item) => item.hasParametricBuilder).map((item) => item.id);
    expect([...arms].sort()).toEqual([...listedBuilders].sort());
  });

  it("(2) every list entry has a builder arm or a GLB model", () => {
    for (const item of ROOM_EQUIPMENT_ITEMS) {
      expect(item.hasParametricBuilder || item.gltfFileName !== undefined, item.id).toBe(true);
    }
  });

  it("(3) every builder arm draws its own geometry, never the generic fallback", () => {
    for (const item of ROOM_EQUIPMENT_ITEMS.filter((entry) => entry.hasParametricBuilder)) {
      const group = buildDeclaredEquipmentGeometry(item.id);
      expect(group.userData["openClinXrEquipmentId"], item.id).toBe(item.id);
      expect(group.userData["openClinXrEquipmentSource"], item.id).not.toBe("fallback");
    }
  });

  it("(4) the GLB catalogue is exactly the list entries that carry a model file", () => {
    const listedModels = Object.fromEntries(
      ROOM_EQUIPMENT_ITEMS.filter((item) => item.gltfFileName !== undefined).map((item) => [item.id, item.gltfFileName]),
    );
    expect(REAL_EQUIPMENT_GLTF_BY_ID).toEqual(listedModels);
  });

  it("(5) mount labels are the list words, with no ids showing", () => {
    for (const item of ROOM_EQUIPMENT_ITEMS) {
      expect(item.displayLabel, item.id).not.toContain("_equipment");
    }
    const plan = planStationEquipmentMounts({
      scenarioId: "list_label_probe_v1",
      equipment: [{ equipmentId: "bedside_monitor_equipment" }, { equipmentId: "pulse_oximeter_equipment" }],
      equipmentPlacements: {},
    });
    expect(plan.map((item) => item.label)).toEqual(["Bedside monitor", "Pulse oximeter"]);
  });
});
