import { ApiApplication, registerExamRoutes, type ApiPersistenceSink } from "@openclinxr/rest";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { findScenarioFixtureById } from "@openclinxr/scenario-fixtures/scenario-bank";
import { describe, expect, it, vi } from "vitest";

const ED_ID = "ed_chest_pain_priority_v1";
const PEDS_ID = "peds_asthma_parent_anxiety_v1";

function compose(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(undefined, persistence)
    .withCoreMiddleware()
    .withRoutes(registerExamRoutes)
    .build();
}

describe("POST /exam-forms/rehearsal", () => {
  it("returns the stations in order with their phase transitions, stores nothing, and creates no session", async () => {
    const saveExamForm = vi.fn();
    const getAuthoredScenario = vi.fn(async (scenarioId: string) =>
      scenarioId === ED_ID ? edChestPainScenario : undefined
    );
    const composed = compose({ getAuthoredScenario, saveExamForm });

    const response = await composed.app.request("/exam-forms/rehearsal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioIds: [ED_ID, PEDS_ID] }),
    });
    const body = await response.json() as {
      rehearsal: boolean;
      isExamResult: boolean;
      note: string;
      stations: Array<{
        scenarioId: string;
        stationOrder: number;
        stationRunId: string;
        phaseTransitions: Array<{ eventType: string }>;
      }>;
    };

    expect(response.status).toBe(200);
    expect(body.rehearsal).toBe(true);
    expect(body.isExamResult).toBe(false);
    expect(body.note).toContain("not an exam result");
    expect(body.stations.map((station) => station.scenarioId)).toEqual([ED_ID, PEDS_ID]);
    expect(body.stations.map((station) => station.stationOrder)).toEqual([1, 2]);
    // Dry-run bindings are deterministic (no session was started for them).
    expect(body.stations[0]?.stationRunId.endsWith(":station:1")).toBe(true);
    expect(body.stations[1]?.stationRunId.endsWith(":station:2")).toBe(true);
    for (const station of body.stations) {
      expect(station.phaseTransitions.map((event) => event.eventType)).toEqual([
        "encounter.started",
        "encounter.ended",
        "note.started",
        "note.submitted",
        "station.advanced",
      ]);
    }
    expect(getAuthoredScenario).toHaveBeenCalledWith(ED_ID);
    expect(saveExamForm).not.toHaveBeenCalled();
  });

  it("refuses an unknown scenario id by name (400) and an empty list", async () => {
    const composed = compose({});

    const unknown = await composed.app.request("/exam-forms/rehearsal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioIds: ["no_such_scenario_v9"] }),
    });
    const unknownBody = await unknown.json() as { error: string; scenarioId: string };
    expect(unknown.status).toBe(400);
    expect(unknownBody.error).toBe("unknown_scenario");
    expect(unknownBody.scenarioId).toBe("no_such_scenario_v9");

    const empty = await composed.app.request("/exam-forms/rehearsal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioIds: [] }),
    });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toBe("invalid_scenario_ids");
  });
});

describe("POST /exam-forms/version-drift", () => {
  const authored = { ...edChestPainScenario, scenarioId: "authored_case", status: "approved" as const, version: 3 };
  const stored = [
    authored,
    { ...authored, version: 4, status: "draft" as const },
    { ...authored, scenarioId: "retired_case", version: 1 },
    { ...authored, scenarioId: "retired_case", version: 1, status: "retired" as const },
  ];

  function check(form: unknown) {
    const { app } = compose({ listAuthoredScenarios: async () => stored });
    return app.request("/exam-forms/version-drift", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ form }),
    });
  }

  it("reports only stale and missing pins across fixture and authored stations", async () => {
    const peds = findScenarioFixtureById(PEDS_ID);
    if (!peds) throw new Error("Missing pediatric fixture");
    const response = await check({
      examFormId: "form_drift",
      stationRefs: [
        { order: 1, scenarioId: PEDS_ID, scenarioVersion: peds.version, title: peds.title },
        { order: 2, scenarioId: authored.scenarioId, scenarioVersion: 2, title: authored.title },
        { order: 3, scenarioId: "missing_case", scenarioVersion: 1, title: "Missing" },
        { order: 4, scenarioId: "retired_case", scenarioVersion: 1, title: "Retired" },
      ],
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { scenarioId: authored.scenarioId, lockedVersion: 2, currentVersion: 3 },
      { scenarioId: "missing_case", lockedVersion: 1, currentVersion: null },
      { scenarioId: "retired_case", lockedVersion: 1, currentVersion: null },
    ]);
  });

  it("rejects a malformed station reference", async () => {
    const response = await check({ examFormId: "form_drift", stationRefs: [{}] });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_exam_form" });
  });
});
