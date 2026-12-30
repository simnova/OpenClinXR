import { assembleExamForm } from "../assembly.js";
import type {
  AssembleExamFormInput,
  ExamForm,
  ExamStationSlot,
} from "@exam-assembly-lib/exam-form-types";
import { pinExamStationEncounterBundles } from "@exam-assembly-lib/encounter-bundle-pins";
import type {
  ExamStationBundlePinTarget,
  PinExamStationEncounterBundlesRefusal,
  PinExamStationEncounterBundlesSuccess,
  PromotedEncounterBundleCatalogEntry,
} from "@exam-assembly-lib/encounter-bundle-pins";
import {
  examStationEncounterBundlePinClaimScope,
  examStationEncounterBundlePinNotEvidenceFor,
} from "@exam-assembly-lib/encounter-bundle-pins";

export type AssembleExamFormWithPinnedEncounterBundlesInput = AssembleExamFormInput & {
  catalog: readonly PromotedEncounterBundleCatalogEntry[];
};

export type AssembleExamFormWithPinnedEncounterBundlesSuccess = PinExamStationEncounterBundlesSuccess & {
  assembled: true;
  form: ExamForm;
};

export type AssembleExamFormWithPinnedEncounterBundlesRefusal = PinExamStationEncounterBundlesRefusal & {
  assembled: false;
  form: ExamForm;
};

export type AssembleExamFormWithPinnedEncounterBundlesResult =
  | AssembleExamFormWithPinnedEncounterBundlesSuccess
  | AssembleExamFormWithPinnedEncounterBundlesRefusal;

export function assembleExamFormWithPinnedEncounterBundles(
  input: AssembleExamFormWithPinnedEncounterBundlesInput,
): AssembleExamFormWithPinnedEncounterBundlesResult {
  const form = assembleExamForm({
    examFormId: input.examFormId,
    blueprint: input.blueprint,
    scenarios: input.scenarios,
  });
  if (form.status !== "ready_for_review") {
    return {
      assembled: false,
      form,
      pinned: false,
      examFormId: form.examFormId,
      pins: [],
      blockers: [
        `form:${form.examFormId}:assembly_not_ready:${form.status}`,
        ...form.assemblyIssues.map((issue) => `form:${form.examFormId}:assembly_issue:${issue}`),
      ],
      claimScope: examStationEncounterBundlePinClaimScope,
      notEvidenceFor: examStationEncounterBundlePinNotEvidenceFor,
    };
  }
  const pinned = pinExamStationEncounterBundles({
    examFormId: form.examFormId,
    stations: pinTargetsFromAssembledForm(input, form),
    catalog: input.catalog,
  });
  if (!pinned.pinned) {
    return {
      assembled: false,
      form,
      ...pinned,
    };
  }
  return {
    assembled: true,
    form,
    ...pinned,
  };
}

export function pinTargetsFromAssembledForm(
  input: AssembleExamFormInput,
  form: ExamForm,
): ExamStationBundlePinTarget[] {
  // Two slots claiming one order would make the order map silently keep only one of them,
  // so ambiguous blueprints are refused before any target is built. Detection runs on the
  // sorted slots so the reported pair is the same regardless of input array order.
  const slotsByOrder = new Map<number, ExamStationSlot>();
  for (const slot of [...input.blueprint.stationSlots].sort(
    (left, right) => left.order - right.order || left.slotId.localeCompare(right.slotId),
  )) {
    const conflictingSlot = slotsByOrder.get(slot.order);
    if (conflictingSlot) {
      throw new Error(
        `blueprint station order ${slot.order} is shared by slots ${conflictingSlot.slotId} and ${slot.slotId}: refusing ambiguous bundle pin targets`,
      );
    }
    slotsByOrder.set(slot.order, slot);
  }
  return form.stationRefs.map((ref) => {
    const slot = slotsByOrder.get(ref.order);
    if (!slot) {
      throw new Error(`assembled station order ${ref.order} has no blueprint slot`);
    }
    return {
      stationOrder: ref.order,
      slotId: slot.slotId,
      scenarioId: ref.scenarioId,
      scenarioVersion: ref.scenarioVersion,
    };
  });
}

export const assembledExamFormWithPinnedBundlesClaimScope = examStationEncounterBundlePinClaimScope;
export const assembledExamFormWithPinnedBundlesNotEvidenceFor = examStationEncounterBundlePinNotEvidenceFor;
