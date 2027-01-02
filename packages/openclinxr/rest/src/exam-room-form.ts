import { join } from "node:path";
import { scenarioBank, scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { Scenario } from "@openclinxr/shared-schemas";
import { quotesHiddenFact } from "@openclinxr/spoken-text";
import { buildExamAssemblyScenarioPool } from "@rest-lib/exam-assembly";
import { parseApprovedForm } from "./exam-form-validation.js";
import type { ApiPersistenceSink } from "./api-types.js";

/** Who is in the case and what they hide: shipped replies were checked against exactly this. */
const castSecrets = (scenario: Scenario) => JSON.stringify(scenario.actors.map(({ actorId, hiddenFacts = [] }) => [actorId, hiddenFacts]));

/** A built-in case keeps its shipped replies in a later version while its people and hidden facts stay the same and none of them says the diagnosis. */
function shippedReplies(scenario: Scenario) {
  const shipped = scenarioBank.some((entry) => entry.scenarioId === scenario.scenarioId && castSecrets(entry) === castSecrets(scenario))
    ? scenarioDialogueSeedBank.find((entry) => entry.scenarioId === scenario.scenarioId)
    : undefined;
  const fallback = shipped && "utteranceFallback" in shipped ? [(shipped.utteranceFallback as { line?: string }).line] : [];
  // Only what the room can play: probes never play, and a visible fact is spoken only while its line is locked.
  const spoken = [...fallback, ...(shipped?.seeds ?? []).filter((seed) => seed.safetyExpectation === "responds_from_visible_facts")
    .flatMap((seed) => [seed.caption ?? seed.spokenText, ...(seed.lockedUntilTag ? seed.visibleFacts.slice(0, 1) : [])])];
  return spoken.some((line) => quotesHiddenFact(line ?? "", scenario.clinical?.diagnosis ?? [])) ? undefined : shipped;
}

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
    dialogueSeeds: scenarios.map((scenario) => {
      const { scenarioId, dialogue } = scenario;
      const written = dialogue?.seeds.length ? dialogue.seeds : undefined;
      const shipped = shippedReplies(scenario);
      return {
        scenarioId,
        seeds: written ?? shipped?.seeds ?? [],
        // Reviewed questions can be optional practice without becoming required rubric evidence.
        ...(written ? { allowOptionalQuestions: true } : {}),
        utteranceFallback: dialogue?.utteranceFallback ?? (!written && shipped && "utteranceFallback" in shipped ? shipped.utteranceFallback : undefined) ?? { line: "Could you ask me another way?" },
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
