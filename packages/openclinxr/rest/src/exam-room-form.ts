import { scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { buildExamAssemblyScenarioPool } from "@rest-lib/exam-assembly";
import { parseApprovedForm } from "./api-route-support.js";
import type { ApiPersistenceSink } from "./api-types.js";

export async function resolveExamRoomForm(persistence: ApiPersistenceSink, id: string) {
  const stored = await persistence.getExamForm?.(id);
  if (!stored || stored.examFormId !== id) throw new Error("exam-room-form-not-found");
  const form = parseApprovedForm(stored);
  if (!form) throw new Error("exam-room-form-not-ready");
  const blueprint = form.blueprint;
  if (!blueprint || blueprint.blueprintId !== form.blueprintId) throw new Error("exam-room-form-invalid-blueprint");
  const slots = [...blueprint.stationSlots].sort((a, b) => a.order - b.order);
  if (slots.length !== form.stationRefs.length) throw new Error("exam-room-form-slot-mismatch");
  const pool = await buildExamAssemblyScenarioPool(persistence);
  const scenarios = [...form.stationRefs].sort((a, b) => a.order - b.order).map((ref, index) => {
    if (slots[index]?.order !== ref.order) throw new Error("exam-room-form-slot-mismatch");
    const scenario = pool.find((candidate) => candidate.scenarioId === ref.scenarioId
      && candidate.version === ref.scenarioVersion && candidate.status === "approved");
    if (!scenario) throw new Error("exam-room-form-scenario-unavailable");
    return scenario;
  });
  // Short pilot forms inherit the full twelve-station break schedule.
  const timing = blueprint.timing;
  const breakAfterStationOrders = timing.breakAfterStationOrders.filter((order) => slots.some((slot) => slot.order === order));
  return {
    examBlueprint: { ...blueprint, timing: { ...timing, breakAfterStationOrders } },
    scenarios,
    dialogueSeeds: scenarioDialogueSeedBank,
  };
}
