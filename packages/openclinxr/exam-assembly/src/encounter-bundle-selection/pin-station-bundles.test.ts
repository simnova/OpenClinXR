import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it } from "vitest";
import { assembleExamFormWithPinnedEncounterBundles } from "@openclinxr/exam-assembly";
import { pinExamStationEncounterBundles } from "@exam-assembly-lib/encounter-bundle-pins";
import type { AssembleExamFormInput } from "@exam-assembly-lib/exam-form-types";
import type { ExamBlueprint } from "@openclinxr/exam-assembly";
import type {
  ExamStationBundlePinTarget,
  PromotedEncounterBundleCatalogEntry,
} from "@exam-assembly-lib/encounter-bundle-pins";

const ED_SCENARIO = "ed_chest_pain_priority_v1";
const PEDS_SCENARIO = "peds_asthma_parent_anxiety_v1";
const ED_SLOT = "station_001_ed_chest_pain_priority_v1";
const PEDS_SLOT = "station_002_peds_asthma_parent_anxiety_v1";
const ED_BUNDLE = "bdl_ed_chest_pain_opaque_v1";
const PEDS_BUNDLE = "bdl_peds_asthma_opaque_v1";
const WARD_BUNDLE = "bdl_ward_delirium_opaque_v1";
const SHARED_STATION_ORDER = 2;
const FIRST_SHARED_ORDER_SLOT = "station_002a_peds_asthma_parent_anxiety_v1";
const SECOND_SHARED_ORDER_SLOT = "station_002b_ward_delirium_v1";
const WARD_SLOT = "station_003_ward_delirium_v1";
const WARD_SCENARIO = "ward_delirium_v1";

describe("pinExamStationEncounterBundles", () => {
  it("pins one opaque promoted bundle per station for two distinct clinical archetypes", () => {
    const result = pinExamStationEncounterBundles({
      examFormId: "form_two_archetype_pilot",
      stations: [edStation(), pedsStation()],
      catalog: [edCatalog(), pedsCatalog()],
    });

    expect(result.pinned).toBe(true);
    if (!result.pinned) {
      throw new Error(result.blockers.join(", "));
    }
    expect(result.pins).toHaveLength(2);
    expect(result.pins[0]).toMatchObject({
      slotId: ED_SLOT,
      scenarioId: ED_SCENARIO,
      bundleId: ED_BUNDLE,
      contentIdentity: "cid_ed_chest_pain_v1",
    });
    expect(result.pins[1]).toMatchObject({
      slotId: PEDS_SLOT,
      scenarioId: PEDS_SCENARIO,
      bundleId: PEDS_BUNDLE,
      contentIdentity: "cid_peds_asthma_v1",
    });
    expect(result.pins[0]?.bundleId).not.toBe(result.pins[1]?.bundleId);
    expect(result.pins.map((pin) => pin.bundleId).join(" ")).not.toMatch(/fixture|local_exam_run/u);
    expect(result.notEvidenceFor).toContain("exam_equivalence");
  });

  it("pins exactly one bundle when multiple eligible rows exist for a station", () => {
    const extra = {
      ...edCatalog(),
      bundleId: "bdl_ed_chest_pain_opaque_v0",
      contentIdentity: "cid_ed_chest_pain_v0",
    };
    const result = pinExamStationEncounterBundles({
      examFormId: "form_one_pin",
      stations: [edStation()],
      catalog: [edCatalog(), extra],
    });
    expect(result.pinned).toBe(true);
    if (result.pinned) {
      expect(result.pins).toHaveLength(1);
      expect(result.pins[0]?.bundleId).toBe("bdl_ed_chest_pain_opaque_v0");
    }
  });

  it("refuses stale, blocked, missing, and scenario/station identity mismatch without fixture inference", () => {
    const stale = pinExamStationEncounterBundles({
      examFormId: "form_stale",
      stations: [edStation()],
      catalog: [{ ...edCatalog(), runtimeEligibility: "stale" }],
    });
    expect(stale.pinned).toBe(false);
    if (!stale.pinned) {
      expect(stale.blockers).toContain(`station:${ED_SLOT}:stale`);
      expect(stale.pins).toEqual([]);
    }

    const blocked = pinExamStationEncounterBundles({
      examFormId: "form_blocked",
      stations: [edStation()],
      catalog: [{ ...edCatalog(), runtimeEligibility: "blocked" }],
    });
    expect(blocked.pinned).toBe(false);
    if (!blocked.pinned) {
      expect(blocked.blockers).toContain(`station:${ED_SLOT}:blocked`);
    }

    const missing = pinExamStationEncounterBundles({
      examFormId: "form_missing",
      stations: [edStation()],
      catalog: [pedsCatalog()],
    });
    expect(missing.pinned).toBe(false);
    if (!missing.pinned) {
      expect(missing.blockers).toContain(`station:${ED_SLOT}:missing`);
    }

    const mismatch = pinExamStationEncounterBundles({
      examFormId: "form_mismatch",
      stations: [edStation()],
      catalog: [{ ...edCatalog(), scenarioId: PEDS_SCENARIO }],
    });
    expect(mismatch.pinned).toBe(false);
    if (!mismatch.pinned) {
      expect(mismatch.blockers).toContain(`station:${ED_SLOT}:identity_mismatch:${ED_BUNDLE}`);
    }
  });
});

describe("assembleExamFormWithPinnedEncounterBundles", () => {
  it("pins opaque bundles onto a real assembled form for two clinical archetypes", () => {
    const result = assembleExamFormWithPinnedEncounterBundles({
      examFormId: "form_two_archetype_pilot",
      blueprint: twoStationBlueprint(),
      scenarios: [
        approvedScenario(ED_SCENARIO, "ED chest pain"),
        approvedScenario(PEDS_SCENARIO, "Peds asthma"),
      ],
      catalog: [edCatalog(), pedsCatalog()],
    });
    expect(result.assembled).toBe(true);
    if (!result.assembled) {
      throw new Error(result.blockers.join(", "));
    }
    expect(result.form.stationRefs.map((ref) => ref.scenarioId)).toEqual([ED_SCENARIO, PEDS_SCENARIO]);
    expect(result.pins.map((pin) => pin.bundleId)).toEqual([ED_BUNDLE, PEDS_BUNDLE]);
    expect(result.pins.map((pin) => pin.bundleId).join(" ")).not.toMatch(/fixture|local_exam_run/u);
  });

  it("fails closed from assembly when the catalog identity does not match the station", () => {
    const result = assembleExamFormWithPinnedEncounterBundles({
      examFormId: "form_mismatch",
      blueprint: twoStationBlueprint(),
      scenarios: [
        approvedScenario(ED_SCENARIO, "ED chest pain"),
        approvedScenario(PEDS_SCENARIO, "Peds asthma"),
      ],
      catalog: [{ ...edCatalog(), scenarioId: PEDS_SCENARIO }, pedsCatalog()],
    });
    expect(result.assembled).toBe(false);
    if (!result.assembled) {
      expect(result.pins).toEqual([]);
      expect(result.blockers).toContain(`station:${ED_SLOT}:identity_mismatch:${ED_BUNDLE}`);
    }
  });

  it("fails closed before pinning when the assembled form is incomplete", () => {
    const result = assembleExamFormWithPinnedEncounterBundles({
      examFormId: "form_incomplete",
      blueprint: twoStationBlueprint(),
      scenarios: [approvedScenario(ED_SCENARIO, "ED chest pain")],
      catalog: [edCatalog(), pedsCatalog()],
    });
    expect(result.assembled).toBe(false);
    if (!result.assembled) {
      expect(result.form.status).toBe("blueprint_incomplete");
      expect(result.pins).toEqual([]);
      expect(result.blockers).toContain(
        "form:form_incomplete:assembly_not_ready:blueprint_incomplete",
      );
    }
  });

  it("fails closed with the conflicting order when two blueprint slots share one station order (first permutation)", () => {
    // Two slots claiming order 2 used to let the order-keyed slot map silently keep only
    // one of them; the assembler must refuse that ambiguity instead of pinning onto a
    // dropped slot. Both array orders of the shared pair refuse with the same message.
    expect(() =>
      assembleExamFormWithPinnedEncounterBundles({
        ...sharedOrderInput(FIRST_SHARED_ORDER_SLOT, SECOND_SHARED_ORDER_SLOT),
        catalog: [edCatalog(), pedsCatalog()],
      }),
    ).toThrow(
      `blueprint station order ${SHARED_STATION_ORDER} is shared by slots ${FIRST_SHARED_ORDER_SLOT} and ${SECOND_SHARED_ORDER_SLOT}: refusing ambiguous bundle pin targets`,
    );
  });

  it("fails closed with the conflicting order when two blueprint slots share one station order (second permutation)", () => {
    // The shared pair swaps array positions: the old map would have kept the other slot,
    // so the refusal (and the pair it names) must not depend on input order either.
    expect(() =>
      assembleExamFormWithPinnedEncounterBundles({
        ...sharedOrderInput(SECOND_SHARED_ORDER_SLOT, FIRST_SHARED_ORDER_SLOT),
        catalog: [edCatalog(), pedsCatalog()],
      }),
    ).toThrow(
      `blueprint station order ${SHARED_STATION_ORDER} is shared by slots ${FIRST_SHARED_ORDER_SLOT} and ${SECOND_SHARED_ORDER_SLOT}: refusing ambiguous bundle pin targets`,
    );
  });

  it("pins exact slot, scenario and version bindings from a shuffled unique-order blueprint", () => {
    // Control: unique orders in shuffled array positions still pin every station to its
    // exact slot, scenario and version, so the duplicate-order guard only rejects
    // genuinely ambiguous blueprints.
    const result = assembleExamFormWithPinnedEncounterBundles({
      ...shuffledUniqueOrderInput(),
      catalog: [edCatalog(), pedsCatalog(), wardCatalog()],
    });
    expect(result.assembled).toBe(true);
    if (!result.assembled) {
      throw new Error(result.blockers.join(", "));
    }
    expect(result.pins).toEqual([
      {
        stationOrder: 1,
        slotId: ED_SLOT,
        scenarioId: ED_SCENARIO,
        scenarioVersion: 3,
        bundleId: ED_BUNDLE,
        contentIdentity: "cid_ed_chest_pain_v1",
      },
      {
        stationOrder: 2,
        slotId: PEDS_SLOT,
        scenarioId: PEDS_SCENARIO,
        scenarioVersion: 5,
        bundleId: PEDS_BUNDLE,
        contentIdentity: "cid_peds_asthma_v1",
      },
      {
        stationOrder: 3,
        slotId: WARD_SLOT,
        scenarioId: WARD_SCENARIO,
        scenarioVersion: 7,
        bundleId: WARD_BUNDLE,
        contentIdentity: "cid_ward_delirium_v1",
      },
    ]);
  });
});

function edStation(): ExamStationBundlePinTarget {
  return {
    stationOrder: 1,
    slotId: ED_SLOT,
    scenarioId: ED_SCENARIO,
    scenarioVersion: 1,
  };
}

function pedsStation(): ExamStationBundlePinTarget {
  return {
    stationOrder: 2,
    slotId: PEDS_SLOT,
    scenarioId: PEDS_SCENARIO,
    scenarioVersion: 1,
  };
}

function edCatalog(): PromotedEncounterBundleCatalogEntry {
  return {
    bundleId: ED_BUNDLE,
    scenarioId: ED_SCENARIO,
    stationId: ED_SLOT,
    contentIdentity: "cid_ed_chest_pain_v1",
    runtimeEligibility: "promoted",
    frozenForEncounter: true,
    identityScope: "learner_runtime_opaque_bundle",
  };
}

function pedsCatalog(): PromotedEncounterBundleCatalogEntry {
  return {
    bundleId: PEDS_BUNDLE,
    scenarioId: PEDS_SCENARIO,
    stationId: PEDS_SLOT,
    contentIdentity: "cid_peds_asthma_v1",
    runtimeEligibility: "promoted",
    frozenForEncounter: true,
    identityScope: "learner_runtime_opaque_bundle",
  };
}

function wardCatalog(): PromotedEncounterBundleCatalogEntry {
  return {
    bundleId: WARD_BUNDLE,
    scenarioId: WARD_SCENARIO,
    stationId: WARD_SLOT,
    contentIdentity: "cid_ward_delirium_v1",
    runtimeEligibility: "promoted",
    frozenForEncounter: true,
    identityScope: "learner_runtime_opaque_bundle",
  };
}

function twoStationBlueprint(): ExamBlueprint {
  return {
    blueprintId: "blueprint_two_archetype_v1",
    title: "Two archetype form",
    stationSlots: [
      {
        slotId: ED_SLOT,
        order: 1,
        label: "ED chest pain",
        requiredEnvironmentIds: [],
        requiredTraceTags: [],
      },
      {
        slotId: PEDS_SLOT,
        order: 2,
        label: "Peds asthma",
        requiredEnvironmentIds: [],
        requiredTraceTags: [],
      },
    ],
    timing: {
      doorwaySeconds: 60,
      encounterSeconds: 900,
      noteSeconds: 600,
      breakAfterStationOrders: [],
    },
    requiredTraceTags: [],
    requiredSafetyCriticalTraceTags: [],
  };
}

function approvedScenario(scenarioId: string, title: string) {
  return {
    ...edChestPainScenario,
    scenarioId,
    title,
    status: "approved" as const,
  };
}

function approvedScenarioAtVersion(scenarioId: string, title: string, version: number) {
  return {
    ...edChestPainScenario,
    scenarioId,
    title,
    status: "approved" as const,
    version,
  };
}

function stationSlot(slotId: string, order: number, label: string) {
  return {
    slotId,
    order,
    label,
    requiredEnvironmentIds: [],
    requiredTraceTags: [],
  };
}

function sharedOrderInput(firstSharedSlotId: string, secondSharedSlotId: string): AssembleExamFormInput {
  return {
    examFormId: "form_shared_station_order",
    blueprint: {
      blueprintId: "blueprint_shared_station_order_v1",
      title: "Shared station order form",
      stationSlots: [
        stationSlot(ED_SLOT, 1, "ED chest pain"),
        stationSlot(firstSharedSlotId, SHARED_STATION_ORDER, "First shared-order station"),
        stationSlot(secondSharedSlotId, SHARED_STATION_ORDER, "Second shared-order station"),
      ],
      timing: {
        doorwaySeconds: 60,
        encounterSeconds: 900,
        noteSeconds: 600,
        breakAfterStationOrders: [],
      },
      requiredTraceTags: [],
      requiredSafetyCriticalTraceTags: [],
    },
    scenarios: [
      approvedScenario(ED_SCENARIO, "ED chest pain"),
      approvedScenario(PEDS_SCENARIO, "Peds asthma"),
      approvedScenario(WARD_SCENARIO, "Ward delirium"),
    ],
  };
}

function shuffledUniqueOrderInput(): AssembleExamFormInput {
  return {
    examFormId: "form_shuffled_unique_orders",
    blueprint: {
      blueprintId: "blueprint_shuffled_unique_orders_v1",
      title: "Shuffled unique-order form",
      // Array positions deliberately do not follow station order.
      stationSlots: [
        stationSlot(WARD_SLOT, 3, "Ward delirium"),
        stationSlot(ED_SLOT, 1, "ED chest pain"),
        stationSlot(PEDS_SLOT, 2, "Peds asthma"),
      ],
      timing: {
        doorwaySeconds: 60,
        encounterSeconds: 900,
        noteSeconds: 600,
        breakAfterStationOrders: [],
      },
      requiredTraceTags: [],
      requiredSafetyCriticalTraceTags: [],
    },
    scenarios: [
      approvedScenarioAtVersion(ED_SCENARIO, "ED chest pain", 3),
      approvedScenarioAtVersion(PEDS_SCENARIO, "Peds asthma", 5),
      approvedScenarioAtVersion(WARD_SCENARIO, "Ward delirium", 7),
    ],
  };
}
