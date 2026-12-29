/**
 * Station equipment catalog — real GLB library + display labels.
 *
 * The GLB map and the labels are derived from the one room equipment list
 * in @openclinxr/equipment-binding, never copied here: an entry with a model
 * file mounts its GLB, and its label is the words a person reads. GLB
 * provenance and attribution sidecars live beside the model files under
 * the medical equipment assets folder.
 */
import { ROOM_EQUIPMENT_ITEMS, type RoomEquipmentItem } from "@openclinxr/equipment-binding";

/** The model file for a list entry, or undefined when the item has none. */
function gltfFileNameOf(item: RoomEquipmentItem): string | undefined {
  return item.gltfFileName;
}

/** Real equipment GLBs under apps/ui-xr/public/xr-assets/medical-equipment/. */
export const REAL_EQUIPMENT_GLTF_BY_ID: Readonly<Record<string, string>> = Object.fromEntries(
  ROOM_EQUIPMENT_ITEMS.flatMap((item) => {
    const gltfFileName = gltfFileNameOf(item);
    return gltfFileName === undefined ? [] : [[item.id, gltfFileName]];
  }),
);

const LABEL_BY_ID = new Map(ROOM_EQUIPMENT_ITEMS.map((item: RoomEquipmentItem) => [item.id, item.displayLabel]));

export function equipmentDisplayLabel(equipmentId: string): string {
  const listed = LABEL_BY_ID.get(equipmentId);
  if (listed !== undefined) return listed;
  return equipmentId
    .replace(/_equipment$/u, "")
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
