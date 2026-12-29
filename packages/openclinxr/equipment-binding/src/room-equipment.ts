/**
 * The one list of equipment items the room can show.
 *
 * Every entry is a mountable equipment id with either a parametric builder
 * in the station builders, a real GLB model, or both. The station package
 * derives its GLB catalogue and its parametric-kind set from this list, and
 * the phrase binding below binds authored phrases only to entries here, so
 * the two sides cannot drift apart without a test failing. This package has
 * no three.js dependency, so builders and plain phrase code can both import
 * it.
 *
 * `hasParametricBuilder` says the station's declared-equipment dispatcher
 * has a dedicated arm for the id. `isParametricKind` says the mount planner
 * treats the id as a parametric kind today; a few builder ids are not
 * parametric kinds (their mounts stay GLB or fallback sourced) and that
 * distinction is kept exactly as measured. `isLocalBundleDefault` marks the
 * pair the local learner bundle always carries unless a case refuses one.
 */
export type RoomEquipmentItem = {
  id: string;
  displayLabel: string;
  gltfFileName?: string | undefined;
  hasParametricBuilder: boolean;
  isParametricKind: boolean;
  isLocalBundleDefault: boolean;
};

export const ROOM_EQUIPMENT_ITEMS: readonly RoomEquipmentItem[] = [
  // Real GLB models, in catalogue order. Seven of these also have a
  // parametric builder arm under the same id.
  { id: "ecg_cart_equipment", displayLabel: "ECG cart", gltfFileName: "ecg-cart-12-lead.glb", hasParametricBuilder: false, isParametricKind: false, isLocalBundleDefault: true },
  { id: "iv_stand_equipment", displayLabel: "IV pump on a pole", gltfFileName: "iv-pole-with-pump.glb", hasParametricBuilder: false, isParametricKind: false, isLocalBundleDefault: true },
  { id: "wall_clock_equipment", displayLabel: "Wall clock", gltfFileName: "wall-clock-analog.glb", hasParametricBuilder: true, isParametricKind: false, isLocalBundleDefault: false },
  { id: "bedside_monitor_equipment", displayLabel: "Bedside monitor", gltfFileName: "bedside-monitor-generated.glb", hasParametricBuilder: true, isParametricKind: false, isLocalBundleDefault: false },
  { id: "hospital_bed_equipment", displayLabel: "Hospital bed", gltfFileName: "hospital-bed-sketchfab-ccby.glb", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "stretcher_equipment", displayLabel: "Stretcher", gltfFileName: "stretcher-sketchfab-ccby.glb", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "exam_table_equipment", displayLabel: "Exam table", gltfFileName: "exam-table-sketchfab-ccby.glb", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "privacy_curtain_equipment", displayLabel: "Privacy curtain", gltfFileName: "privacy-curtain-monitor-sketchfab-ccby.glb", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "vital_signs_monitor_equipment", displayLabel: "Vital signs monitor", gltfFileName: "vitals-monitor-sketchfab-ccby.glb", hasParametricBuilder: false, isParametricKind: false, isLocalBundleDefault: false },
  { id: "chairs_equipment", displayLabel: "Clinic chair", gltfFileName: "clinic-chair-kenney-cc0.glb", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  // Parametric builder arms with no GLB model, in dispatcher order.
  { id: "monitor_equipment", displayLabel: "Wall monitor", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "fetal_monitor_equipment", displayLabel: "Fetal monitor", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "post_op_bed_equipment", displayLabel: "Post-op bed", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "pediatric_stretcher_equipment", displayLabel: "Pediatric stretcher", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "side_rails_equipment", displayLabel: "Side rails", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "blood_pressure_cuff_equipment", displayLabel: "Blood pressure cuff", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "abdominal_exam_zone_equipment", displayLabel: "Abdominal exam zone", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "abdominal_dressing_equipment", displayLabel: "Abdominal dressing", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "parent_chair_equipment", displayLabel: "Parent chair", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "safe_room_chair_equipment", displayLabel: "Safe room chair", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "pulse_oximeter_equipment", displayLabel: "Pulse oximeter", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "nebulizer_mask_equipment", displayLabel: "Nebulizer mask", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "inhaler_spacer_equipment", displayLabel: "Inhaler spacer", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "oxygen_wall_port_equipment", displayLabel: "Oxygen wall port", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "iv_pump_equipment", displayLabel: "IV pump unit", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "ehr_screen_equipment", displayLabel: "EHR screen", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "lab_results_panel_equipment", displayLabel: "Lab results panel", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "tablet_visit_equipment", displayLabel: "Visit tablet", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "iv_pole_equipment", displayLabel: "IV pole", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "antipyretic_tray_equipment", displayLabel: "Antipyretic tray", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "hydration_supplies_equipment", displayLabel: "Hydration supplies", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "medication_cart_equipment", displayLabel: "Medication cart", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "call_bell_equipment", displayLabel: "Call bell", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "panic_button_equipment", displayLabel: "Panic button", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "small_table_equipment", displayLabel: "Small table", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "consultation_desk_equipment", displayLabel: "Consultation desk", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "wall_sign_equipment", displayLabel: "Wall sign", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "medication_bottles_equipment", displayLabel: "Medication bottles", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "urine_cup_equipment", displayLabel: "Urine cup", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "drain_equipment", displayLabel: "Drain", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "incentive_spirometer_equipment", displayLabel: "Incentive spirometer", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "blood_culture_kit_equipment", displayLabel: "Blood culture kit", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "digital_thermometer_equipment", displayLabel: "Digital thermometer", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "glucometer_review_equipment", displayLabel: "Glucose meter", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "oxygen_nasal_cannula_equipment", displayLabel: "Oxygen nasal cannula", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "surgical_consult_phone_equipment", displayLabel: "Surgical consult phone", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "observation_station_equipment", displayLabel: "Observation station", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "12_lead_ecg_machine_equipment", displayLabel: "12-lead ECG machine", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "abdominal_exam_light_equipment", displayLabel: "Abdominal exam light", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "tissue_box_equipment", displayLabel: "Tissue box", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "safety_plan_whiteboard_equipment", displayLabel: "Safety plan whiteboard", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "ekg_leads_on_bed_equipment", displayLabel: "ECG leads on bed", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "outlet_plate_equipment", displayLabel: "Outlet plate", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "light_switch_equipment", displayLabel: "Light switch", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  // The orthopedic kit arms draw geometry but are not parametric kinds in
  // the mount planner today; that measured distinction is kept.
  { id: "crutches_equipment", displayLabel: "Crutches", hasParametricBuilder: true, isParametricKind: false, isLocalBundleDefault: false },
  { id: "goniometer_equipment", displayLabel: "Goniometer", hasParametricBuilder: true, isParametricKind: false, isLocalBundleDefault: false },
  { id: "ice_pack_equipment", displayLabel: "Ice pack", hasParametricBuilder: true, isParametricKind: false, isLocalBundleDefault: false },
  { id: "hand_gel_dispenser_equipment", displayLabel: "Hand gel dispenser", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
  { id: "curtain_track_equipment", displayLabel: "Curtain track", hasParametricBuilder: true, isParametricKind: true, isLocalBundleDefault: false },
];

/**
 * Authored id spellings that name a list item under another id.
 *
 * Cases author the catalogue spellings for the ECG machine and the IV pole;
 * the local bundle fixtures are keyed by the GLB ids, and the ED stretcher
 * bed support spelling names the stretcher item. Either spelling binds,
 * refuses and places the same item. There is no substring matching.
 */
export const AUTHORED_EQUIPMENT_ALIASES: Readonly<Record<string, string>> = {
  "12_lead_ecg_machine_equipment": "ecg_cart_equipment",
  iv_pole_equipment: "iv_stand_equipment",
  ed_stretcher_bed_equipment: "stretcher_equipment",
};
