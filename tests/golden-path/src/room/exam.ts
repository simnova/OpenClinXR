import assert from "node:assert/strict";
import { facultyAuthHeader } from "../../../../tests/openclinxr/helpers/local-auth.js";
import { CallTheApi } from "../support/cast.js";
import { chestPainCase } from "../support/chest-pain-case.js";

// The same fields as a draft saved by Casey in GP-01, plus private history.
function draft(title: string) {
  return {
    scenarioId: "new_case_golden_chest_v1", version: 1, title, status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    clinicalObjectives: [chestPainCase.objective],
    actors: [{
      actorId: "actor_patient_1_v1", role: "patient", displayName: chestPainCase.patient,
      openingUtterance: chestPainCase.opening, phenotype: { age: Number(chestPainCase.age) },
      hiddenFacts: ["My father had a heart attack at 47.", "My sister had bypass surgery at 52."],
    }],
    requiredTraceTags: ["encounter_opening"], eventSchedule: [],
    reviewRubric: [{ rubricId: "encounter_opening", label: "Patient opening", requiredTraceTags: ["encounter_opening"] }],
    governance: {
      scoreUseLabel: "formative_local_only",
      syntheticCaseDisclosure: "Synthetic local training scenario authored for faculty review; formative local practice only.",
      validationStage: "stage_0_synthetic_draft",
      validationLimitations: ["Authoring draft only; no learner-outcome, reliability, fairness, or consequence-validity evidence exists."],
      requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
      sourceIds: ["src-local-authoring-draft"],
      safetyCriticalTraceTags: ["encounter_opening"],
      hiddenFactPolicy: {"learnerView": "redact_hidden_facts", "disclosureRequiresTrigger": true},
    },
    environment: { environmentId: "ed_exam_bay_v1", name: chestPainCase.room, description: chestPainCase.room },
    clinical: { history: [chestPainCase.history] },
  };
}

type Scenario = ReturnType<typeof draft>;
type Form = { examFormId: string; blueprintId: string; status: string; coverage: unknown; stationRefs: unknown[] };

async function request<T = unknown>(api: CallTheApi, path: string, body?: unknown) {
  const response = await api.request(path, body ? { method: "POST", body: JSON.stringify(body) } : {});
  const result = await response.json() as T & { error?: string; errors?: { message: string }[] };
  assert(response.ok, `${path} failed: ${response.status} ${result.error}`);
  assert(!result.errors, result.errors?.[0]?.message);
  return result;
}

export async function saveExam(origin: string, title: string) {
  const author = new CallTheApi(origin, facultyAuthHeader("Casey"));
  const scenario = draft(title);
  const { scenarioId, version } = scenario;
  const path = "/admin/authored-scenarios/" + scenarioId;
  await request(author, "/admin/authored-scenarios", { scenario });
  assert.deepEqual((await request<{ scenario: Scenario }>(author, path)).scenario, scenario);
  const submitted = await request<{ submitted: boolean; recordedBy: string; recordedAt: string }>(author, path + "/versions/1/submit-for-review", { confirm: true });
  assert(submitted.submitted && submitted.recordedBy === "Casey");
  for (const reviewerRole of Object.keys(scenario.review)) {
    const reviewerId = "faculty_" + reviewerRole;
    const reviewer = new CallTheApi(origin, facultyAuthHeader(reviewerId));
    const detail = await request<{ data: { scenario: { authoredContentIdentity: string } } }>(reviewer, "/admin/graphql", {
      query: "query ScenarioDetail($id: ID!) { scenario(scenarioId: $id, version: 1) { authoredContentIdentity } }",
      variables: { id: scenarioId },
    });
    const identity = detail.data.scenario.authoredContentIdentity;
    assert(identity);
    const input = { scenarioId, version, reviewerRole, reviewerId, decision: "APPROVED",
      comments: "Reviewed synthetic case", evidenceRefs: ["authoredContentIdentity:" + identity] };
    await request(reviewer, "/admin/graphql", {
      query: "mutation SubmitScenarioReview($input: ScenarioReviewDecisionInput!) { submitScenarioReview(input: $input) { status } }",
      variables: { input },
    });
  }
  const approved = (await request<{ scenario: Scenario }>(author, path)).scenario;
  assert.partialDeepStrictEqual(approved, {
    ...scenario,
    status: "approved",
    review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
    governance: {
      ...scenario.governance,
      validationStage: "stage_1_expert_reviewed",
      sourceIds: [...scenario.governance.sourceIds, "lifecycle_submit_for_review:Casey@" + submitted.recordedAt],
    },
  });
  const examFormId = "golden_exam";
  const form = await request<Form>(author, "/exam-forms", {
    examFormId, scenarioIds: [scenarioId],
    // A short doorway; the encounter and note keep their usual length.
    timing: { doorwaySeconds: 5, encounterSeconds: 900, noteSeconds: 600 },
  });
  assert.deepEqual(form.stationRefs, [{ order: 1, scenarioId, scenarioVersion: version, title }]);
  return { scenario: approved, form };
}

export async function verifyStored(origin: string, saved: Awaited<ReturnType<typeof saveExam>>) {
  const api = new CallTheApi(origin, facultyAuthHeader("Casey"));
  const { form, scenario } = saved;
  const read = await request<{ data: { examForm: Form } }>(api, "/admin/graphql", {
    query: "query ExamForm($id: ID!) { examForm(examFormId: $id) { examFormId blueprintId status coverage stationRefs { order scenarioId scenarioVersion title } } }",
    variables: { id: form.examFormId },
  });
  const { examFormId, blueprintId, status, coverage, stationRefs } = form;
  assert.deepEqual(read.data.examForm, { examFormId, blueprintId, status, coverage, stationRefs });
  const stored = (await request<{ scenario: Scenario }>(api, "/admin/authored-scenarios/" + scenario.scenarioId)).scenario;
  assert.equal(stored.status, "approved");
  assert.deepEqual(stored, scenario);
  return scenario.actors.flatMap(actor => actor.hiddenFacts);
}
