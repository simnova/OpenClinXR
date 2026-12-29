/**
 * Public interface of @openclinxr/equipment-binding.
 *
 * A regular package, not a `-lib` part: scenario-fixtures, the recipe tool
 * and the admin UI all consume it, and a `-lib` part may be used only by its
 * owner (architecture rule "only the owner uses a -lib package").
 */
export { bindScenarioEquipment } from "./equipment-binding.js";
export type { EquipmentBindingRow } from "./equipment-binding.js";
