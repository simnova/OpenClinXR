/**
 * Bind a case's authored equipment PHRASES to known room items, or say plainly
 * that there is no such item, more than one possible item, or the case
 * deliberately left the item out. Nothing is dropped silently.
 *
 * The items themselves live in one list (room-equipment.ts): every entry has
 * a parametric builder, a real GLB model, or both, and the station builders
 * derive their catalogue from that same list. A phrase therefore binds only
 * to an item the room can actually draw. Being drawable is not being placed:
 * a bound item the running app does not put in this case's room is reported
 * as found, but not placed in this room (see placedEquipmentIdsFor).
 *
 * Precedence, stated once:
 *   1. a deliberately-left-out decision for a candidate item wins and is kept
 *      as its own row (never a blocker);
 *   2. an `assetNeeds` entry naming a candidate (by list id or by an authored
 *      alias for it) binds directly and resolves ambiguity;
 *   3. a single reviewed-table candidate binds through the reviewed alias;
 *   4. more than one candidate is ambiguous: all are kept, none is chosen;
 *   5. no candidate is not available. Descriptive strings are not item ids
 *      and there is no substring or fuzzy matching anywhere here.
 */
import { AUTHORED_EQUIPMENT_ALIASES, ROOM_EQUIPMENT_ITEMS } from "./room-equipment.js";

export type ScenarioEquipmentInput = {
  scenarioId?: string | undefined;
  equipment?: readonly string[] | undefined;
  assetNeeds?: readonly { assetId: string }[] | undefined;
  equipmentDecisions?: {
    intentionallyAbsentEquipmentIds?: readonly string[] | undefined;
  } | undefined;
};

export type EquipmentBindingStatus =
  | "found"
  | "found_not_placed"
  | "ambiguous"
  | "not_available"
  | "intentionally_absent";

export type EquipmentBindingPrecedence =
  | "authored_asset_need_id"
  | "reviewed_alias"
  | "unbound";

export type EquipmentBindingRow = {
  authoredPhrase: string;
  status: EquipmentBindingStatus;
  boundEquipmentId: string | null;
  boundEquipmentLabel: string | null;
  candidateEquipmentIds: string[];
  candidateEquipmentLabels: string[];
  precedence: EquipmentBindingPrecedence;
};

const LABEL_BY_ID = new Map(ROOM_EQUIPMENT_ITEMS.map((item) => [item.id, item.displayLabel]));
const ITEM_IDS = new Set(ROOM_EQUIPMENT_ITEMS.map((item) => item.id));
const LOCAL_BUNDLE_DEFAULT_IDS = ROOM_EQUIPMENT_ITEMS.filter((item) => item.isLocalBundleDefault).map((item) => item.id);

/**
 * The reviewed phrase table. Every phrase in the 15 shipped cases appears
 * here exactly once (measured 2026-12-29: 74 distinct phrases over 90
 * lines). An empty list means: reviewed, and nothing in the room list draws
 * that thing. A phrase with more than one id is ambiguous on purpose; a
 * reviewer picks, this does not.
 *
 * Decisions worth naming: the IV pump model on its pole is the placed GLB
 * item, so both "IV pole" and "IV pump" bind to it (the authored catalogue
 * spellings alias to it, as the local bundle has always treated them). A
 * bare "monitor" can be the bedside monitor, the vital signs monitor or the
 * wall monitor, so it stays ambiguous with all three. Qualified phrases
 * bind to the qualified item where one exists (pediatric stretcher, fetal
 * monitor, post-op bed, parent chair). The wall sign builder is the honest
 * class for the sign and panel prose its module names.
 */
const REVIEWED_PHRASE_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  "12-lead ECG machine": ["ecg_cart_equipment"],
  "bedside monitor": ["bedside_monitor_equipment"],
  "IV pole": ["iv_stand_equipment"],
  "IV pump": ["iv_stand_equipment"],
  "wall clock": ["wall_clock_equipment"],
  "hospital bed": ["hospital_bed_equipment"],
  "post-op bed": ["post_op_bed_equipment"],
  "OB triage bed": ["hospital_bed_equipment"],
  "exam table": ["exam_table_equipment"],
  "privacy curtain": ["privacy_curtain_equipment"],
  chairs: ["chairs_equipment"],
  "clinic chairs": ["chairs_equipment"],
  "two chairs": ["chairs_equipment"],
  "family chair": ["chairs_equipment"],
  "parent chair": ["parent_chair_equipment"],
  stretcher: ["stretcher_equipment"],
  "pediatric stretcher": ["pediatric_stretcher_equipment"],
  monitor: ["bedside_monitor_equipment", "vital_signs_monitor_equipment", "monitor_equipment"],
  "pulse oximeter": ["pulse_oximeter_equipment"],
  "nebulizer mask": ["nebulizer_mask_equipment"],
  "inhaler spacer": ["inhaler_spacer_equipment"],
  "oxygen wall port": ["oxygen_wall_port_equipment"],
  "oxygen nasal cannula": ["oxygen_nasal_cannula_equipment"],
  "oxygen cannula": ["oxygen_nasal_cannula_equipment"],
  "fetal monitor": ["fetal_monitor_equipment"],
  "blood-pressure cuff": ["blood_pressure_cuff_equipment"],
  "urine cup": ["urine_cup_equipment"],
  "call bell": ["call_bell_equipment"],
  "call light": ["call_bell_equipment"],
  "medication cart": ["medication_cart_equipment"],
  "medication bottles": ["medication_bottles_equipment"],
  whiteboard: ["safety_plan_whiteboard_equipment"],
  "side rails": ["side_rails_equipment"],
  "EHR screen": ["ehr_screen_equipment"],
  "simulated EHR panel": ["ehr_screen_equipment"],
  "lab results panel": ["lab_results_panel_equipment"],
  "tablet interpreter station": ["tablet_visit_equipment"],
  "abdominal exam zone": ["abdominal_exam_zone_equipment"],
  "abdominal dressing": ["abdominal_dressing_equipment"],
  "abdominal exam light": ["abdominal_exam_light_equipment"],
  "surgical consult phone": ["surgical_consult_phone_equipment"],
  "antipyretic tray": ["antipyretic_tray_equipment"],
  "hydration supplies": ["hydration_supplies_equipment"],
  "digital thermometer": ["digital_thermometer_equipment"],
  "glucose meter": ["glucometer_review_equipment"],
  crutches: ["crutches_equipment"],
  goniometer: ["goniometer_equipment"],
  "ice pack": ["ice_pack_equipment"],
  drain: ["drain_equipment"],
  "incentive spirometer": ["incentive_spirometer_equipment"],
  "blood-culture kit": ["blood_culture_kit_equipment"],
  "panic button": ["panic_button_equipment"],
  "small table": ["small_table_equipment"],
  "consultation desk": ["consultation_desk_equipment"],
  "tissue box": ["tissue_box_equipment"],
  "CT direction sign": ["wall_sign_equipment"],
  "fall-risk sign": ["wall_sign_equipment"],
  "privacy notice": ["wall_sign_equipment"],
  "sepsis alert panel": ["wall_sign_equipment"],
  "EHR laptop": [],
  "caption panel": [],
  "clipboard rooming notes": [],
  "elastic knee sleeve": [],
  "home glucose log": [],
  "imaging report panel": [],
  "joint diagram": [],
  "low-bandwidth indicator": [],
  "medication list": [],
  "neuro exam card": [],
  "observation checklist": [],
  "soft lighting": [],
  "video visit frame": [],
  "vitals board": [],
  "vitals panel": [],
};

/** Capitals and spacing do not change what an author asked for: "Hospital bed" is "hospital bed". */
const phraseKey = (phrase: string): string => phrase.trim().replace(/\s+/gu, " ").toLowerCase();
const REVIEWED_BY_KEY = new Map(Object.entries(REVIEWED_PHRASE_CANDIDATES).map(([phrase, ids]) => [phraseKey(phrase), ids]));

/** The list id an authored id names: its alias target, or itself. */
function itemIdForAuthoredId(authoredId: string): string {
  return AUTHORED_EQUIPMENT_ALIASES[authoredId] ?? authoredId;
}

/**
 * Items the running app puts in this case's room through the equipment
 * channel: the local learner bundle carries the default GLB pair for every
 * case unless the case refuses one by either spelling, and the mount
 * planner pushes the same pair again for the ED bay cases. No shipped or
 * newly authored case gets any other item placed through this channel
 * today; that gap is reported per phrase instead of hidden.
 */
function placedEquipmentIdsFor(input: ScenarioEquipmentInput): ReadonlySet<string> {
  const refused = new Set(
    (input.equipmentDecisions?.intentionallyAbsentEquipmentIds ?? []).map(itemIdForAuthoredId),
  );
  const placed = new Set(LOCAL_BUNDLE_DEFAULT_IDS.filter((id) => !refused.has(id)));
  if (input.scenarioId === "ed_chest_pain_priority_v1" || input.scenarioId === "ed_chest_pain_priority_v2") {
    for (const id of LOCAL_BUNDLE_DEFAULT_IDS) placed.add(id);
  }
  return placed;
}

/** Candidate list ids for one authored phrase. Exact table or exact id only. */
function candidatesForPhrase(phrase: string): string[] {
  const reviewed = REVIEWED_BY_KEY.get(phraseKey(phrase));
  if (reviewed) return [...reviewed];
  const asItemId = itemIdForAuthoredId(phrase);
  return ITEM_IDS.has(asItemId) ? [asItemId] : [];
}

function rowFor(
  phrase: string,
  status: EquipmentBindingStatus,
  boundEquipmentId: string | null,
  candidateEquipmentIds: string[],
  precedence: EquipmentBindingPrecedence,
): EquipmentBindingRow {
  return {
    authoredPhrase: phrase,
    status,
    boundEquipmentId,
    boundEquipmentLabel: boundEquipmentId === null ? null : (LABEL_BY_ID.get(boundEquipmentId) ?? boundEquipmentId),
    candidateEquipmentIds,
    candidateEquipmentLabels: candidateEquipmentIds.map((id) => LABEL_BY_ID.get(id) ?? id),
    precedence,
  };
}

/**
 * One row per authored equipment phrase, in authored order. Every phrase
 * appears exactly once; nothing is dropped, merged or fuzzy-matched. A
 * bound item counts as found only when the equipment channel places it in
 * this case's room; otherwise the row says found, but not placed here.
 */
export function bindScenarioEquipment(
  input: ScenarioEquipmentInput,
): EquipmentBindingRow[] {
  const absentIds = new Set(
    (input.equipmentDecisions?.intentionallyAbsentEquipmentIds ?? []).map(itemIdForAuthoredId),
  );
  const directIds = new Set(
    (input.assetNeeds ?? []).map((need) => itemIdForAuthoredId(need.assetId)),
  );
  const placedIds = placedEquipmentIdsFor(input);
  const boundStatus = (id: string): EquipmentBindingStatus =>
    (placedIds.has(id) ? "found" : "found_not_placed");

  return (input.equipment ?? []).map((phrase) => {
    const candidateEquipmentIds = candidatesForPhrase(phrase);
    const directCandidates = candidateEquipmentIds.filter((id) => directIds.has(id));
    // A case that needs both candidates has not said which one this phrase means.
    const direct = directCandidates.length === 1 ? directCandidates[0]! : null;

    if (candidateEquipmentIds.some((id) => absentIds.has(id))) {
      return rowFor(phrase, "intentionally_absent", null, candidateEquipmentIds, "unbound");
    }
    if (direct !== null) {
      return rowFor(phrase, boundStatus(direct), direct, candidateEquipmentIds, "authored_asset_need_id");
    }
    if (candidateEquipmentIds.length === 1) {
      const bound = candidateEquipmentIds[0]!;
      return rowFor(phrase, boundStatus(bound), bound, candidateEquipmentIds, "reviewed_alias");
    }
    if (candidateEquipmentIds.length > 1) {
      return rowFor(phrase, "ambiguous", null, candidateEquipmentIds, "unbound");
    }
    return rowFor(phrase, "not_available", null, candidateEquipmentIds, "unbound");
  });
}
