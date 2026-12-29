/**
 * The equipment binding reaches a person through the running API: the
 * factory planning route carries one row per authored equipment phrase for
 * every shipped case. A shipped case's unresolved phrases are warnings,
 * not blockers, so no shipped case is retro-blocked by this route.
 */
import { describe, expect, it } from "vitest";
import {
  ApiApplication,
  registerRuntimeEvidenceRoutes,
  type ApiPersistenceSink,
} from "@openclinxr/rest";
import { routeById } from "@openclinxr/rest/route-catalog";

const PLANNING_PATH = routeById("scenario-bank-dynamic-encounter-factory-planning").path;

type PlanningScenario = {
  scenarioId: string;
  factoryPlanningMetadataBlockers: string[];
  equipmentBindingRows?: Array<{
    authoredPhrase: string;
    status: string;
    boundEquipmentId: string | null;
    candidateEquipmentIds: string[];
  }>;
  equipmentBindingWarnings?: string[];
};

function compose() {
  const persistence: ApiPersistenceSink = {
    saveAuthoredScenario: () => undefined,
    listAuthoredScenarios: () => [],
    getAuthoredScenario: () => undefined,
  };
  return ApiApplication.create()
    .withContext(undefined, persistence, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerRuntimeEvidenceRoutes(app, ctx);
    })
    .build().app;
}

describe("equipment binding on the factory planning route", () => {
  it("(1) serves one binding row per authored phrase, with the item named when found", async () => {
    const app = compose();
    const response = await app.request(PLANNING_PATH);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { scenarios: PlanningScenario[] };

    const ed = body.scenarios.find((s) => s.scenarioId === "ed_chest_pain_priority_v1")!;
    expect(ed.equipmentBindingRows).toHaveLength(6);
    const byPhrase = new Map((ed.equipmentBindingRows ?? []).map((row) => [row.authoredPhrase, row]));
    expect(byPhrase.get("12-lead ECG machine")?.boundEquipmentId).toBe("ecg_cart_equipment");
    expect(byPhrase.get("12-lead ECG machine")?.status).toBe("found");
    expect(byPhrase.get("oxygen nasal cannula")?.status).toBe("found_not_placed");

    const stepdown = body.scenarios.find((s) => s.scenarioId === "stepdown_sepsis_nurse_escalation_v1")!;
    const monitor = (stepdown.equipmentBindingRows ?? []).find((row) => row.authoredPhrase === "monitor");
    expect(monitor?.status).toBe("ambiguous");
    expect(monitor?.candidateEquipmentIds).toEqual([
      "bedside_monitor_equipment",
      "vital_signs_monitor_equipment",
      "monitor_equipment",
    ]);
  });

  it("(2) COUNTERWEIGHT: a shipped case is warned, never blocked, by its unresolved phrases", async () => {
    const app = compose();
    const response = await app.request(PLANNING_PATH);
    const body = (await response.json()) as { scenarios: PlanningScenario[] };

    for (const scenario of body.scenarios) {
      expect(scenario.factoryPlanningMetadataBlockers).not.toContain("equipment_unavailable");
      expect(scenario.factoryPlanningMetadataBlockers).not.toContain("equipment_ambiguous");
    }
    const ed = body.scenarios.find((s) => s.scenarioId === "ed_chest_pain_priority_v1")!;
    expect(ed.equipmentBindingWarnings).not.toContain("oxygen nasal cannula");
    const ward = body.scenarios.find((s) => s.scenarioId === "ward_delirium_med_rec_v1")!;
    expect(ward.equipmentBindingWarnings).toContain("EHR laptop");
  });

  it("(3) refuses a write on a read-only planning route", async () => {
    const app = compose();
    const response = await app.request(PLANNING_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
  });
});
