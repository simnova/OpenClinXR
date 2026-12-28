import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { ApiApplication } from "@openclinxr/rest";
import type { ApiPersistenceSink } from "@openclinxr/rest";
import { routeById } from "@openclinxr/rest/route-catalog";
import { registerAuthoringRoutes } from "@openclinxr/rest";

function memoryAuthored(): ApiPersistenceSink & { stored: Map<string, Scenario> } {
  const stored = new Map<string, Scenario>();
  return {
    stored,
    saveAuthoredScenario: (scenario) => {
      stored.set(`${scenario.scenarioId}::${scenario.version}`, scenario);
    },
    listAuthoredScenarios: () => [...stored.values()],
    getAuthoredScenario: (scenarioId) => [...stored.values()].find((scenario) => scenario.scenarioId === scenarioId),
  };
}

function createApp(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(undefined, persistence, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((app, context) => {
      registerAuthoringRoutes(app, context);
    })
    .build().app;
}

describe("authoring routes", () => {
  it("CH6: a copy of the shipped child case saves with clothes picks, and a recorded gown still refuses them", async () => {
    // The shipped case's own clothing words are not garments the recipe can use,
    // so they must not block the picks that are.
    const save = async (garments: Record<string, string>, layers?: string[]) => {
      const scenario = structuredClone(pediatricAsthmaScenario) as unknown as Record<string, unknown> & { actors: Array<Record<string, unknown>> };
      scenario["scenarioId"] = "peds_asthma_clothes_picks_v1";
      const child = scenario.actors.find((actor) => actor["role"] === "patient") as Record<string, unknown>;
      if (layers !== undefined) child["phenotype"] = { ...(child["phenotype"] as object), garmentLayers: layers };
      scenario["factoryRecipe"] = {
        version: 1,
        picks: Object.entries(garments).map(([param, value]) => ({
          targetId: child["actorId"], stepId: "mpfb_bake", param, value, source: "person", kept: true,
        })),
      };
      return createApp(memoryAuthored()).request(routeById("save-authored-scenario").path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scenario }),
      });
    };
    const picks = { upper_mhclo: "toigo_basic_tucked_t-shirt", lower_mhclo: "elvs_jeans_straight_leg", shoe_mhclo: "toigo_mj_cloth_shoes" };
    const saved = await save(picks);
    expect(saved.status, await saved.clone().text()).toBe(201);

    const gown = await save(picks, ["hospital_gown"]);
    expect(gown.status).toBe(400);
    expect(await gown.text()).toContain("garmentLayers");
  });

  it("serves authored scenarios under the dedicated /admin/authored-scenarios prefix", async () => {
    expect(routeById("save-authored-scenario").path).toBe("/admin/authored-scenarios");
    expect(routeById("list-authored-scenarios").path).toBe("/admin/authored-scenarios");
    expect(routeById("get-authored-scenario").path).toBe("/admin/authored-scenarios/:scenarioId");

    const persistence = memoryAuthored();
    const app = createApp(persistence);

    const saved = await app.request(routeById("save-authored-scenario").path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: edChestPainScenario }),
    });
    expect(saved.status).toBe(201);
    await expect(saved.json()).resolves.toMatchObject({
      saved: true,
      scenarioId: edChestPainScenario.scenarioId,
      version: edChestPainScenario.version,
    });

    const listed = await app.request(routeById("list-authored-scenarios").path);
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { scenarios: Scenario[] };
    expect(listedBody.scenarios.map((scenario) => scenario.scenarioId)).toEqual([edChestPainScenario.scenarioId]);

    const fetched = await app.request(
      routeById("get-authored-scenario").path.replace(":scenarioId", encodeURIComponent(edChestPainScenario.scenarioId)),
    );
    expect(fetched.status).toBe(200);
    const fetchedBody = (await fetched.json()) as { scenario: Scenario };
    expect(fetchedBody.scenario.scenarioId).toBe(edChestPainScenario.scenarioId);
    expect(fetchedBody.scenario.title).toBe(edChestPainScenario.title);
  });

  it("keeps the legacy /scenarios mount working for existing API consumers", async () => {
    const persistence = memoryAuthored();
    const app = createApp(persistence);
    const secondScenario: Scenario = {
      ...edChestPainScenario,
      scenarioId: "legacy_mounted_case_v1",
      title: "Legacy Mounted Case",
    };

    const saved = await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: secondScenario }),
    });
    expect(saved.status).toBe(201);

    const listed = await app.request("/scenarios");
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { scenarios: Scenario[] };
    expect(listedBody.scenarios.map((scenario) => scenario.scenarioId)).toEqual(["legacy_mounted_case_v1"]);

    // U7: the saved case is coerced to a draft on write, so the learner
    // single address refuses it not_approved; the admin address (latest
    // version, full case) is where a saved draft is read back.
    const learnerFetched = await app.request("/scenarios/legacy_mounted_case_v1");
    expect(learnerFetched.status).toBe(404);
    await expect(learnerFetched.json()).resolves.toMatchObject({ reason: "not_approved" });

    const fetched = await app.request(
      routeById("get-authored-scenario").path.replace(":scenarioId", encodeURIComponent("legacy_mounted_case_v1")),
    );
    expect(fetched.status).toBe(200);
    const fetchedBody = (await fetched.json()) as { scenario: Scenario };
    expect(fetchedBody.scenario.title).toBe("Legacy Mounted Case");
  });

  it("stores two cases with distinct ids without overwriting the first", async () => {
    const persistence = memoryAuthored();
    const app = createApp(persistence);
    const first: Scenario = { ...edChestPainScenario, scenarioId: "proof_case_one_v1", title: "Proof Case One" };
    const second: Scenario = { ...edChestPainScenario, scenarioId: "proof_case_two_v1", title: "Proof Case Two" };

    for (const scenario of [first, second]) {
      const response = await app.request(routeById("save-authored-scenario").path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scenario }),
      });
      expect(response.status).toBe(201);
    }

    const listed = await app.request(routeById("list-authored-scenarios").path);
    const listedBody = (await listed.json()) as { scenarios: Scenario[] };
    expect(listedBody.scenarios.map((scenario) => scenario.scenarioId).sort()).toEqual([
      "proof_case_one_v1",
      "proof_case_two_v1",
    ]);
    expect(persistence.stored.size).toBe(2);
  });

  it("CH1: saving a child case succeeds with child-safety warnings; an adult case warns nothing", async () => {
    const persistence = memoryAuthored();
    const app = createApp(persistence);

    const childSave = await app.request(routeById("save-authored-scenario").path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: pediatricAsthmaScenario }),
    });
    expect(childSave.status).toBe(201);
    const childBody = (await childSave.json()) as { saved: boolean; warnings: string[] };
    expect(childBody.saved).toBe(true);
    expect(childBody.warnings.join(" ")).toContain("[CH1.R3]");
    expect(childBody.warnings.join(" ")).toContain("[CH1.R8]");
    // Saving is not blocked: the draft lands so the author can fix it.
    expect(persistence.stored.size).toBe(1);

    const adultSave = await app.request(routeById("save-authored-scenario").path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: { ...edChestPainScenario, scenarioId: "adult_warn_case_v1" } }),
    });
    expect(adultSave.status).toBe(201);
    const adultBody = (await adultSave.json()) as { warnings: string[] };
    expect(adultBody.warnings).toEqual([]);
  });
});
