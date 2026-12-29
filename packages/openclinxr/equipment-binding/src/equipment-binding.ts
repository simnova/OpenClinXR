/**
 * Bind a case's authored equipment PHRASES to known room items, or say plainly
 * that there is no such item, more than one possible item, or the case
 * deliberately left the item out. Nothing is dropped silently.
 *
 * Restored from the deleted asset-registry `bindInitialSceneContents`
 * (3cfe0e4bc0^), adapted to the Scenario shape production actually holds:
 * `equipment` phrases, `assetNeeds` ids and `equipmentDecisions`
 * intentionally-absent ids. The planner-only inputs of the deleted code
 * (requirement sources, realized copy placements) are not restored: a phrase
 * on a case is its own source, and realized copies are already owned by
 * asset-registry's case-runtime-equipment module.
 *
 * Precedence, stated once:
 *   1. a deliberately-left-out decision for a candidate item wins and is kept
 *      as its own row (never realized, never a blocker);
 *   2. an `assetNeeds` entry naming a candidate (by catalogue id or by the
 *      authored alias for it) binds directly and resolves ambiguity;
 *   3. a single reviewed-table candidate binds through the reviewed alias;
 *   4. more than one candidate is ambiguous: both are kept, neither chosen;
 *   5. no candidate is not available. Descriptive strings are not catalogue
 *      keys and there is no substring or fuzzy matching anywhere here.
 *
 * The catalogue is the room's real-GLB equipment list plus the ED stretcher
 * bed support item. A phrase binds only through the reviewed table below
 * (or by naming a catalogue/authored id exactly).
 */

export type ScenarioEquipmentInput = {
  equipment?: readonly string[] | undefined;
  assetNeeds?: readonly { assetId: string }[] | undefined;
  equipmentDecisions?: {
    intentionallyAbsentEquipmentIds?: readonly string[] | undefined;
  } | undefined;
};

export type EquipmentBindingStatus =
  | "found"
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
  candidateEquipmentIds: string[];
  precedence: EquipmentBindingPrecedence;
};

const ECG_CART = "ecg_cart_equipment";
const IV_STAND = "iv_stand_equipment";
const WALL_CLOCK = "wall_clock_equipment";
const BEDSIDE_MONITOR = "bedside_monitor_equipment";
const HOSPITAL_BED = "hospital_bed_equipment";
const STRETCHER = "stretcher_equipment";
const ED_STRETCHER_BED = "ed_stretcher_bed_equipment";
const EXAM_TABLE = "exam_table_equipment";
const PRIVACY_CURTAIN = "privacy_curtain_equipment";
const VITAL_SIGNS_MONITOR = "vital_signs_monitor_equipment";
const CHAIRS = "chairs_equipment";

/** Authored catalogue spellings and the room item each one names. */
const AUTHORED_ALIAS_TO_CATALOGUE_ID: Readonly<Record<string, string>> = {
  "12_lead_ecg_machine_equipment": ECG_CART,
  iv_pole_equipment: IV_STAND,
};

const CATALOGUE_IDS: ReadonlySet<string> = new Set([
  ECG_CART,
  IV_STAND,
  WALL_CLOCK,
  BEDSIDE_MONITOR,
  HOSPITAL_BED,
  STRETCHER,
  ED_STRETCHER_BED,
  EXAM_TABLE,
  PRIVACY_CURTAIN,
  VITAL_SIGNS_MONITOR,
  CHAIRS,
]);

/**
 * The reviewed phrase table. Every phrase in the 15 shipped cases appears
 * here exactly once (measured 2026-12-29: 74 distinct phrases over 90 lines).
 * An empty list means: reviewed, and there is no such item in the room.
 * A phrase with two ids is ambiguous on purpose; a reviewer picks, this does
 * not. Found mappings use only a display name, a code label, or the head
 * noun of the item (a "family chair" is the one chair item; a "post-op bed"
 * is the one hospital-bed item). Qualifiers that name a different kind of
 * thing (pediatric stretcher, fetal monitor, vitals panel) stay unbound.
 */
const REVIEWED_PHRASE_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  "12-lead ECG machine": [ECG_CART],
  "bedside monitor": [BEDSIDE_MONITOR],
  "IV pole": [IV_STAND],
  "IV pump": [IV_STAND],
  "wall clock": [WALL_CLOCK],
  "hospital bed": [HOSPITAL_BED],
  "post-op bed": [HOSPITAL_BED],
  "OB triage bed": [HOSPITAL_BED],
  "exam table": [EXAM_TABLE],
  "privacy curtain": [PRIVACY_CURTAIN],
  chairs: [CHAIRS],
  "clinic chairs": [CHAIRS],
  "two chairs": [CHAIRS],
  "family chair": [CHAIRS],
  "parent chair": [CHAIRS],
  // Two stretcher-like items exist (the GLB stretcher and the ED stretcher
  // bed support). A case's own assetNeeds can resolve this; otherwise both
  // stay listed and neither is chosen.
  stretcher: [STRETCHER, ED_STRETCHER_BED],
  // A bare "monitor" could be either monitor item in the room.
  monitor: [BEDSIDE_MONITOR, VITAL_SIGNS_MONITOR],
  "CT direction sign": [],
  "EHR laptop": [],
  "EHR screen": [],
  "abdominal dressing": [],
  "abdominal exam light": [],
  "abdominal exam zone": [],
  "antipyretic tray": [],
  "blood-culture kit": [],
  "blood-pressure cuff": [],
  "call bell": [],
  "call light": [],
  "caption panel": [],
  "clipboard rooming notes": [],
  "consultation desk": [],
  crutches: [],
  "digital thermometer": [],
  drain: [],
  "elastic knee sleeve": [],
  "fall-risk sign": [],
  "fetal monitor": [],
  "glucose meter": [],
  goniometer: [],
  "home glucose log": [],
  "hydration supplies": [],
  "ice pack": [],
  "imaging report panel": [],
  "incentive spirometer": [],
  "inhaler spacer": [],
  "joint diagram": [],
  "lab results panel": [],
  "low-bandwidth indicator": [],
  "medication bottles": [],
  "medication cart": [],
  "medication list": [],
  "nebulizer mask": [],
  "neuro exam card": [],
  "observation checklist": [],
  "oxygen cannula": [],
  "oxygen nasal cannula": [],
  "oxygen wall port": [],
  "panic button": [],
  "pediatric stretcher": [],
  "privacy notice": [],
  "pulse oximeter": [],
  "sepsis alert panel": [],
  "side rails": [],
  "simulated EHR panel": [],
  "small table": [],
  "soft lighting": [],
  "surgical consult phone": [],
  "tablet interpreter station": [],
  "tissue box": [],
  "urine cup": [],
  "video visit frame": [],
  "vitals board": [],
  "vitals panel": [],
  whiteboard: [],
};

/** Capitals and spacing do not change what an author asked for: "Hospital bed" is "hospital bed". */
const phraseKey = (phrase: string): string => phrase.trim().replace(/\s+/gu, " ").toLowerCase();
const REVIEWED_BY_KEY = new Map(Object.entries(REVIEWED_PHRASE_CANDIDATES).map(([phrase, ids]) => [phraseKey(phrase), ids]));

/** The catalogue id an authored id names: its alias target, or itself. */
function catalogueIdForAuthoredId(authoredId: string): string {
  return AUTHORED_ALIAS_TO_CATALOGUE_ID[authoredId] ?? authoredId;
}

/** Candidate catalogue ids for one authored phrase. Exact table or exact id only. */
function candidatesForPhrase(phrase: string): string[] {
  const reviewed = REVIEWED_BY_KEY.get(phraseKey(phrase));
  if (reviewed) return [...reviewed];
  const asCatalogueId = catalogueIdForAuthoredId(phrase);
  return CATALOGUE_IDS.has(asCatalogueId) ? [asCatalogueId] : [];
}

/**
 * One row per authored equipment phrase, in authored order. Every phrase
 * appears exactly once; nothing is dropped, merged or fuzzy-matched.
 */
export function bindScenarioEquipment(
  input: ScenarioEquipmentInput,
): EquipmentBindingRow[] {
  const absentIds = new Set(
    (input.equipmentDecisions?.intentionallyAbsentEquipmentIds ?? []).map(
      catalogueIdForAuthoredId,
    ),
  );
  const directIds = new Set(
    (input.assetNeeds ?? []).map((need) => catalogueIdForAuthoredId(need.assetId)),
  );

  return (input.equipment ?? []).map((phrase) => {
    const candidateEquipmentIds = candidatesForPhrase(phrase);
    const directCandidates = candidateEquipmentIds.filter((id) => directIds.has(id));
    // A case that needs both candidates has not said which one this phrase means.
    const direct = directCandidates.length === 1 ? directCandidates[0]! : null;

    if (candidateEquipmentIds.some((id) => absentIds.has(id))) {
      return {
        authoredPhrase: phrase,
        status: "intentionally_absent" as const,
        boundEquipmentId: null,
        candidateEquipmentIds,
        precedence: "unbound" as const,
      };
    }
    if (direct !== null) {
      return {
        authoredPhrase: phrase,
        status: "found" as const,
        boundEquipmentId: direct,
        candidateEquipmentIds,
        precedence: "authored_asset_need_id" as const,
      };
    }
    if (candidateEquipmentIds.length === 1) {
      const bound = candidateEquipmentIds[0]!;
      return {
        authoredPhrase: phrase,
        status: "found" as const,
        boundEquipmentId: bound,
        candidateEquipmentIds,
        precedence: "reviewed_alias" as const,
      };
    }
    if (candidateEquipmentIds.length > 1) {
      return {
        authoredPhrase: phrase,
        status: "ambiguous" as const,
        boundEquipmentId: null,
        candidateEquipmentIds,
        precedence: "unbound" as const,
      };
    }
    return {
      authoredPhrase: phrase,
      status: "not_available" as const,
      boundEquipmentId: null,
      candidateEquipmentIds,
      precedence: "unbound" as const,
    };
  });
}
