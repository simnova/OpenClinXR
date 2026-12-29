import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";
import { describe, expect, it } from "vitest";
import { ApiApplication } from "@openclinxr/rest";
import type { ApiCounterfactualAlternativeRecord, ApiPersistenceSink } from "@openclinxr/rest";
import { registerEncounterSessionRoutes } from "@openclinxr/rest";
import { registerReviewRoutes } from "@openclinxr/rest";
import { registerSessionRoutes } from "@openclinxr/rest";
import { signAuthToken } from "../../test/test-auth-token.js";

function memorySink(): ApiPersistenceSink & { records: ApiCounterfactualAlternativeRecord[] } {
  const records: ApiCounterfactualAlternativeRecord[] = [];
  return {
    records,
    saveCounterfactualAlternative: (record) => {
      records.push({ ...record, alternative: { ...record.alternative }, notEvidenceFor: [...record.notEvidenceFor] });
    },
    listCounterfactualAlternatives: (stationRunId) =>
      records
        .filter((record) => record.stationRunId === stationRunId)
        .map((record) => ({ ...record, alternative: { ...record.alternative }, notEvidenceFor: [...record.notEvidenceFor] })),
  };
}

function compose(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(createDefaultScenarioRuntime(), persistence)
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerSessionRoutes(app, ctx);
      registerEncounterSessionRoutes(app, ctx);
      registerReviewRoutes(app, ctx);
    })
    .build().app;
}

async function seededRun(app: ReturnType<typeof compose>): Promise<{ stationRunId: string; ecgSequence: number }> {
  const started = await app.request("/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ learnerId: "counterfactual-route-test", consentAccepted: true }),
  });
  expect(started.status).toBe(201);
  const { stationRunId } = (await started.json()) as { stationRunId: string };

  const encounter = await app.request(`/sessions/${stationRunId}/start-encounter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ atSecond: 60 }),
  });
  expect(encounter.status).toBe(200);

  for (const [tag, atSecond] of [["ecg_request", 83], ["team_communication", 140]] as const) {
    const appended = await app.request(`/sessions/${stationRunId}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventType: "learner.action", atSecond, tag, actorId: "patient_robert_hayes_v1" }),
    });
    expect(appended.status).toBe(201);
  }

  const packetResponse = await app.request(`/sessions/${stationRunId}/review-packet`);
  expect(packetResponse.status).toBe(200);
  const packet = (await packetResponse.json()) as { timeline: Array<{ sequence: number; tag?: string }> };
  const ecg = packet.timeline.find((entry) => entry.tag === "ecg_request");
  expect(ecg).toBeDefined();
  return { stationRunId, ecgSequence: ecg?.sequence ?? -1 };
}

function saveBody(sequence: number, consequence: string) {
  return JSON.stringify({
    sourceEventSequence: sequence,
    authorId: "faculty_dr_smith",
    toBranchId: "immediate_ecg_branch",
    hypotheticalConsequence: consequence,
  });
}

describe("counterfactual alternative routes", () => {
  it("saves a faculty alternative beside the chosen event and lists both paths side by side", async () => {
    const sink = memorySink();
    const app = compose(sink);
    const { stationRunId, ecgSequence } = await seededRun(app);
    const packetBefore = (await (await app.request(`/sessions/${stationRunId}/review-packet`)).json()) as {
      timeline: unknown[];
    };

    const saved = await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: saveBody(ecgSequence, "An immediate ECG would have shortened the time to escalation."),
    });
    expect(saved.status).toBe(201);
    const savedBody = (await saved.json()) as {
      record: ApiCounterfactualAlternativeRecord;
      checkpoint: {
        actualPath: { sourceEventTag: string; eventsBefore: unknown[]; eventsAfter: unknown[] };
        alternative: { hypotheticalConsequence: string; authorId: string };
        claimScope: string;
      } | null;
    };
    expect(savedBody.record.version).toBe(1);
    expect(savedBody.record.authorId).toBe("faculty_dr_smith");
    expect(savedBody.record.status).toBe("active");
    expect(savedBody.checkpoint?.actualPath.sourceEventTag).toBe("ecg_request");
    expect(savedBody.checkpoint?.actualPath.eventsBefore.length).toBeGreaterThan(0);
    expect(savedBody.checkpoint?.alternative.hypotheticalConsequence).toContain("immediate ECG");
    expect(savedBody.checkpoint?.claimScope).toBe("counterfactual_debrief_formative_not_score_use");
    // The recorded attempt itself is unchanged by the save.
    const packetAfter = (await (await app.request(`/sessions/${stationRunId}/review-packet`)).json()) as {
      timeline: unknown[];
    };
    expect(packetAfter.timeline).toHaveLength(packetBefore.timeline.length);

    const listed = await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`);
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as {
      checkpoints: Array<{ alternative: { hypotheticalConsequence: string } }>;
      refusals: unknown[];
    };
    expect(listedBody.checkpoints).toHaveLength(1);
    expect(listedBody.checkpoints[0]?.alternative.hypotheticalConsequence).toContain("immediate ECG");
    expect(listedBody.refusals).toHaveLength(0);
    expect(sink.records).toHaveLength(1);
  });

  it("a second save for the same event supersedes the first version", async () => {
    const sink = memorySink();
    const app = compose(sink);
    const { stationRunId, ecgSequence } = await seededRun(app);

    await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: saveBody(ecgSequence, "First version of the consequence."),
    });
    const second = await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: saveBody(ecgSequence, "Revised consequence after faculty discussion."),
    });
    expect(second.status).toBe(201);
    const secondBody = (await second.json()) as { record: ApiCounterfactualAlternativeRecord };
    expect(secondBody.record.version).toBe(2);

    const listed = (await (await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`)).json()) as {
      checkpoints: Array<{ alternative: { hypotheticalConsequence: string } }>;
    };
    expect(listed.checkpoints).toHaveLength(1);
    expect(listed.checkpoints[0]?.alternative.hypotheticalConsequence).toContain("Revised consequence");
  });

  it("withdrawing an alternative hides it from the list", async () => {
    const sink = memorySink();
    const app = compose(sink);
    const { stationRunId, ecgSequence } = await seededRun(app);

    const saved = await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: saveBody(ecgSequence, "A consequence that will be withdrawn."),
    });
    const savedBody = (await saved.json()) as { record: ApiCounterfactualAlternativeRecord };

    const withdrawn = await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        alternativeId: savedBody.record.alternativeId,
        status: "withdrawn",
        authorId: "faculty_dr_smith",
      }),
    });
    expect(withdrawn.status).toBe(200);
    const withdrawnBody = (await withdrawn.json()) as { record: ApiCounterfactualAlternativeRecord; checkpoint: unknown };
    expect(withdrawnBody.record.version).toBe(2);
    expect(withdrawnBody.record.status).toBe("withdrawn");
    expect(withdrawnBody.checkpoint).toBeNull();

    const listed = (await (await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`)).json()) as {
      checkpoints: unknown[];
    };
    expect(listed.checkpoints).toHaveLength(0);
  });

  it("refuses a learner identity on save and stores nothing", async () => {
    const sink = memorySink();
    const app = compose(sink);
    const { stationRunId, ecgSequence } = await seededRun(app);
    const learnerToken = signAuthToken({
      identity: { subject: "learner_001", role: "learner", learnerId: "learner_001" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    });

    const refused = await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${learnerToken}` },
      body: saveBody(ecgSequence, "A learner must not write this."),
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "forbidden", reason: "faculty_role_required" });
    expect(sink.records).toHaveLength(0);
  });

  it("refuses to show faculty notes to the learner who owns the attempt", async () => {
    const app = compose(memorySink());
    const { stationRunId, ecgSequence } = await seededRun(app);
    await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: saveBody(ecgSequence, "Faculty note the learner must not read."),
    });
    const ownerToken = signAuthToken({
      identity: { subject: "owner", role: "learner", learnerId: "counterfactual-route-test" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    });
    const headers = { authorization: `Bearer ${ownerToken}` };
    expect((await app.request(`/sessions/${stationRunId}/review-packet`, { headers })).status).toBe(200);

    const refused = await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, { headers });
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("Faculty note");
  });

  it("names the signed-in reviewer as author, whatever name the request gives", async () => {
    const sink = memorySink();
    const app = compose(sink);
    const { stationRunId, ecgSequence } = await seededRun(app);
    const facultyToken = signAuthToken({
      identity: { subject: "faculty_jones", role: "faculty" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    });
    const saved = await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${facultyToken}` },
      body: saveBody(ecgSequence, "Signed by the reviewer who is signed in."),
    });
    expect(saved.status).toBe(201);
    expect(sink.records[0]?.authorId).toBe("faculty_jones");
    expect(sink.records[0]?.alternative.authorId).toBe("faculty_jones");
  });

  it("refuses a source event that is not in the recorded timeline", async () => {
    const sink = memorySink();
    const app = compose(sink);
    const { stationRunId } = await seededRun(app);

    const refused = await app.request(`/sessions/${stationRunId}/counterfactual-alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: saveBody(9999, "This event never happened."),
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "counterfactual_refusal", reason: "source_event_out_of_range" });
    expect(sink.records).toHaveLength(0);
  });
});
