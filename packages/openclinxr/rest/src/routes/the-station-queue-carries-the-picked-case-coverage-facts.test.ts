import {
  createStep2CsStyleSeedBlueprint,
  evaluateBlueprintScenarioReadiness,
  selectExamStationScenarios,
} from "@openclinxr/exam-assembly";
import { ApiApplication, registerExamRoutes, type ApiPersistenceSink } from "@openclinxr/rest";
import { routeById } from "@openclinxr/rest/route-catalog";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";

const QUEUE_PATH = routeById("step2cs-seed-station-run-queue").path;

type QueueStation = {
  stationOrder: number;
  scenarioId: string | null;
  coverageFacts?: {
    environmentId: string | null;
    safetyCriticalTraceTags: string[];
    requiredTraceTags: string[];
    actorRoles: string[];
  } | null;
};

function compose(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(undefined, persistence)
    .withCoreMiddleware()
    .withRoutes(registerExamRoutes)
    .build();
}

async function stationQueue(persistence: ApiPersistenceSink): Promise<QueueStation[]> {
  const composed = compose(persistence);
  const response = await composed.app.request(QUEUE_PATH);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { stationQueue: QueueStation[] };
  return body.stationQueue;
}

describe("GET station run queue coverage facts", () => {
  it("serves and saves the selected cases in blueprint order when an authored case displaces a draft", async () => {
    const authored: Scenario = {
      ...edChestPainScenario,
      scenarioId: "authored_queue_case",
      title: "Authored queue case",
      version: 7,
    };
    const pool = [...scenarioBank, authored];
    const selected = selectExamStationScenarios(pool);
    expect(selected).toHaveLength(12);
    expect(selected).toContain(authored);
    expect(pool.slice(0, 12).some((item) => item.status === "draft" && !selected.includes(item))).toBe(true);

    const blueprint = createStep2CsStyleSeedBlueprint(pool);
    const readiness = evaluateBlueprintScenarioReadiness(blueprint, selected);
    const saved: unknown[] = [];
    const { app } = compose({
      listAuthoredScenarios: () => [authored],
      saveStationRunQueueSnapshot: (record) => {
        saved.push(record.queue);
      },
    });
    const live = await app.request(QUEUE_PATH);
    expect(live.status).toBe(200);
    const queue = await live.json();
    expect(queue).toMatchObject({
      canStartLearnerExam: readiness.canAssembleReadyForm,
      coverage: { picked: { candidateCount: pool.length }, library: { stationCount: pool.length } },
      stationQueue: selected.map((item, index) => ({
        slotId: blueprint.stationSlots[index]?.slotId,
        scenarioId: item.scenarioId,
        scenarioVersion: item.version,
        label: item.title,
        status: readiness.activationEligibleScenarioIds.includes(item.scenarioId)
          ? "activation_ready"
          : item.status === "approved" ? "governance_blocked" : "draft_blocked",
      })),
    });

    const snapshot = await app.request(routeById("create-step2cs-seed-station-run-queue-snapshot").path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ snapshotId: "selected_cases" }),
    });
    expect(snapshot.status).toBe(201);
    expect(await snapshot.json()).toMatchObject({ queue });
    expect(saved).toEqual([queue]);
  });

  it("keeps short pools in fixture order and blocks startup for a remaining draft", async () => {
    const remaining = scenarioBank.slice(0, 2);
    const retired = scenarioBank.slice(2).map((item): Scenario => ({ ...item, status: "retired" }));
    const { app } = compose({ listAuthoredScenarios: () => retired });
    const response = await app.request(QUEUE_PATH);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      canStartLearnerExam: false,
      stationQueue: remaining.map((item) => ({
        scenarioId: item.scenarioId,
        label: item.title,
        status: item.status === "draft" ? "draft_blocked" : "activation_ready",
      })),
    });
  });

  it("carries the shipped station 1 case's own facts, copied from its record", async () => {
    const stations = await stationQueue({});

    expect(stations[0]?.scenarioId).toBe(edChestPainScenario.scenarioId);
    expect(stations[0]?.coverageFacts).toEqual({
      environmentId: edChestPainScenario.environment?.environmentId,
      safetyCriticalTraceTags: edChestPainScenario.governance.safetyCriticalTraceTags,
      requiredTraceTags: edChestPainScenario.requiredTraceTags,
      actorRoles: ["patient", "family", "nurse"],
    });
  });

  it("does not offer a retired built-in case in the station queue", async () => {
    const retiredBuiltIn: Scenario = { ...edChestPainScenario, status: "retired" };
    const stations = await stationQueue({ listAuthoredScenarios: () => [retiredBuiltIn] });
    expect(stations.map((station) => station.scenarioId)).not.toContain(edChestPainScenario.scenarioId);
  });

  it("refuses facts for a draft authored case and invents no setting for an approved case without one", async () => {
    const draftCase: Scenario = {
      ...edChestPainScenario,
      scenarioId: "draft_facts_case_v1",
      status: "draft",
    };
    const { environment: omittedEnvironment, ...approvedWithoutSetting } = edChestPainScenario;
    void omittedEnvironment;
    const stations = await stationQueue({
      listAuthoredScenarios: () => [draftCase, approvedWithoutSetting],
    });

    expect(stations.map((station) => station.scenarioId)).not.toContain("draft_facts_case_v1");
    expect(stations[0]?.scenarioId).toBe(edChestPainScenario.scenarioId);
    expect(stations[0]?.coverageFacts?.environmentId).toBeNull();
    expect(stations[0]?.coverageFacts?.safetyCriticalTraceTags).toEqual(
      edChestPainScenario.governance.safetyCriticalTraceTags,
    );
  });
});
