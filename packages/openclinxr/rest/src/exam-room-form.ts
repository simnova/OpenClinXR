import { join } from "node:path";
import { scenarioBank, scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { buildExamAssemblyScenarioPool } from "@rest-lib/exam-assembly";
import { parseApprovedForm } from "./exam-form-validation.js";
import type { ApiPersistenceSink } from "./api-types.js";

async function resolveExamRoomForm(persistence: ApiPersistenceSink, id: string) {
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
    if (scenario?.review?.clinical !== "approved" || scenario.review.psychometric !== "approved"
      || scenario.review.legal !== "approved" || scenario.review.simulationQa !== "approved") throw new Error("exam-room-form-scenario-unavailable");
    return scenario;
  });
  // Short pilot forms inherit the full twelve-station break schedule.
  const timing = blueprint.timing;
  const breakAfterStationOrders = timing.breakAfterStationOrders.filter((order) => slots.some((slot) => slot.order === order));
  return {
    examBlueprint: { ...blueprint, timing: { ...timing, breakAfterStationOrders } },
    scenarios,
    dialogueSeeds: scenarios.map(({ scenarioId, version, dialogue }) => {
      // Fixture seeds have no version field. Bind them only to their shipped version.
      const script = dialogue ?? (scenarioBank.some(entry => entry.scenarioId === scenarioId && entry.version === version)
        ? scenarioDialogueSeedBank.find(entry => entry.scenarioId === scenarioId)
        : undefined);
      return {
        scenarioId,
        seeds: script?.seeds ?? [],
        // Reviewed questions can be optional practice without becoming required rubric evidence.
        ...(dialogue ? { allowOptionalQuestions: true } : {}),
        utteranceFallback: (script && "utteranceFallback" in script ? script.utteranceFallback : undefined) ?? { line: "Could you ask me another way?" },
      };
    }),
  };
}

/** Checkpoint folder: the setting when given, else exam-room-checkpoints under the working directory; hosted mode requires the setting. */
function checkpointFolder(environment: Readonly<Record<string, string | undefined>>, cwd: string, hosted: boolean): string {
  const configured = environment["OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR"]?.trim();
  if (hosted && !configured) throw new Error("Hosted mode requires OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR to name a folder that survives deployment.");
  return configured || join(cwd, "exam-room-checkpoints");
}

/**
 * Create the form via POST /exam-forms, then restart against the same MongoDB
 * database with OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID set. Memory forms disappear
 * on restart. Older forms without a blueprint snapshot require reassembly.
 * Leave both form settings unset to run the brief room.
 */
export async function examRoomOptions(environment: Readonly<Record<string, string | undefined>>, persistence: ApiPersistenceSink, hosted: boolean, cwd: string) {
  const checkpointDir = checkpointFolder(environment, cwd, hosted);
  const id = environment["OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID"];
  const traceDir = environment["OPENCLINXR_EXAM_ROOM_TRACE_DIR"]?.trim();
  if (id === undefined && traceDir === undefined) return { checkpointDir };
  if (!id?.trim()) throw new Error("Missing OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID");
  if (hosted && !traceDir) throw new Error("Hosted mode requires OPENCLINXR_EXAM_ROOM_TRACE_DIR");
  return {
    checkpointDir,
    traceDir: traceDir || join(cwd, "exam-room-traces"),
    ...await resolveExamRoomForm(persistence, id.trim()),
  };
}
