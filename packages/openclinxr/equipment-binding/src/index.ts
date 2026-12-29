/**
 * Public interface of @openclinxr/equipment-binding.
 *
 * A regular package, not a `-lib` part: scenario-fixtures, the recipe tool,
 * the station builders and the asset registry all consume it, and a `-lib`
 * part may be used only by its owner (architecture rule "only the owner
 * uses a -lib package"). The room equipment list is published because the
 * station builders and the local bundle derive their catalogues from it in
 * production code; nothing here is published for tests alone.
 */
export { bindScenarioEquipment } from "./equipment-binding.js";
export type { EquipmentBindingRow } from "./equipment-binding.js";
export { AUTHORED_EQUIPMENT_ALIASES, ROOM_EQUIPMENT_ITEMS } from "./room-equipment.js";
export type { RoomEquipmentItem } from "./room-equipment.js";
