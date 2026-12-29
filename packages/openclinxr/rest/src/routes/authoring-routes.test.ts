import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { signAuthToken } from "../../test/test-auth-token.js";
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

  it("start-new-version: forks an approved case into the next draft version and the approved version stays playable", async () => {
    const persistence = memoryAuthored();
    const approved: Scenario = { ...edChestPainScenario, scenarioId: "fork_case_v1" };
    persistence.stored.set(`${approved.scenarioId}::${approved.version}`, approved);
    const app = createApp(persistence);
    const path = routeById("start-new-scenario-version").path
      .replace(":scenarioId", encodeURIComponent(approved.scenarioId))
      .replace(":version", String(approved.version));

    const response = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    const body = (await response.json()) as { started: boolean; version: number; parentVersion: number; status: string; recordedBy: string; recordedAt: string };
    expect(body).toMatchObject({ started: true, version: 2, parentVersion: 1, status: "draft", recordedBy: "dev_admin" });
    expect(Date.parse(body.recordedAt)).not.toBeNaN();

    const sealed = persistence.stored.get("fork_case_v1::1");
    expect(sealed?.status).toBe("approved");
    const draft = persistence.stored.get("fork_case_v1::2");
    expect(draft?.status).toBe("draft");
    expect(draft?.review).toEqual({ clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" });
    expect(draft?.governance.validationStage).toBe("stage_0_synthetic_draft");
    expect(draft?.title).toBe(approved.title);
    expect(draft?.governance.sourceIds.some((id) => id.startsWith(`lifecycle_fork_draft:dev_admin@`))).toBe(true);

    const learnerView = await app.request(`/scenarios/${approved.scenarioId}`);
    expect(learnerView.status).toBe(200);
  });

  it("start-new-version: refuses without confirmation, on a draft version, and for a learner identity", async () => {
    const persistence = memoryAuthored();
    const approved: Scenario = { ...edChestPainScenario, scenarioId: "fork_refused_v1" };
    persistence.stored.set(`${approved.scenarioId}::${approved.version}`, approved);
    const draft: Scenario = { ...approved, scenarioId: "fork_draft_v1", status: "draft" };
    persistence.stored.set(`${draft.scenarioId}::${draft.version}`, draft);
    const app = createApp(persistence);
    const pathFor = (scenarioId: string, version: number) =>
      routeById("start-new-scenario-version").path
        .replace(":scenarioId", encodeURIComponent(scenarioId))
        .replace(":version", String(version));

    const unconfirmed = await app.request(pathFor(approved.scenarioId, approved.version), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unconfirmed.status).toBe(400);
    await expect(unconfirmed.json()).resolves.toMatchObject({ error: "confirmation_required" });

    const onDraft = await app.request(pathFor(draft.scenarioId, draft.version), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(onDraft.status).toBe(409);
    await expect(onDraft.json()).resolves.toMatchObject({ error: "invalid_lifecycle_transition" });

    const learnerToken = signAuthToken({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: { subject: "learner_9", role: "learner", learnerId: "learner_9" },
    });
    const asLearner = await app.request(pathFor(approved.scenarioId, approved.version), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${learnerToken}` },
      body: JSON.stringify({ confirm: true }),
    });
    expect(asLearner.status).toBe(403);
    expect(persistence.stored.has("fork_refused_v1::2")).toBe(false);
  });

  it("retire: retiring an approved case takes it out for new exams and keeps its record", async () => {
    const persistence = memoryAuthored();
    const approved: Scenario = { ...edChestPainScenario, scenarioId: "retire_case_v1" };
    persistence.stored.set(`${approved.scenarioId}::${approved.version}`, approved);
    const app = createApp(persistence);
    const path = routeById("retire-scenario-version").path
      .replace(":scenarioId", encodeURIComponent(approved.scenarioId))
      .replace(":version", String(approved.version));

    const before = await app.request(`/scenarios/${approved.scenarioId}`);
    expect(before.status).toBe(200);

    const response = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = (await response.json()) as { retired: boolean; status: string; recordedBy: string; recordedAt: string };
    expect(body).toMatchObject({ retired: true, status: "retired", recordedBy: "dev_admin" });
    expect(Date.parse(body.recordedAt)).not.toBeNaN();

    const stored = persistence.stored.get("retire_case_v1::1");
    expect(stored?.status).toBe("retired");
    expect(stored?.governance.sourceIds.some((id) => id.startsWith("lifecycle_retire_version:dev_admin@"))).toBe(true);
    expect(persistence.stored.size).toBe(1);

    const after = await app.request(`/scenarios/${approved.scenarioId}`);
    expect(after.status).toBe(404);
    await expect(after.json()).resolves.toMatchObject({ reason: "not_approved" });

    const listed = await app.request(routeById("list-authored-scenarios").path);
    const listedBody = (await listed.json()) as { scenarios: Scenario[] };
    expect(listedBody.scenarios.map((scenario) => [scenario.scenarioId, scenario.status])).toEqual([
      ["retire_case_v1", "retired"],
    ]);
  });

  it("retire: refuses without confirmation, on a draft version, and for a learner identity", async () => {
    const persistence = memoryAuthored();
    const approved: Scenario = { ...edChestPainScenario, scenarioId: "retire_refused_v1" };
    persistence.stored.set(`${approved.scenarioId}::${approved.version}`, approved);
    const draft: Scenario = { ...approved, scenarioId: "retire_draft_v1", status: "draft" };
    persistence.stored.set(`${draft.scenarioId}::${draft.version}`, draft);
    const app = createApp(persistence);
    const pathFor = (scenarioId: string, version: number) =>
      routeById("retire-scenario-version").path
        .replace(":scenarioId", encodeURIComponent(scenarioId))
        .replace(":version", String(version));

    const unconfirmed = await app.request(pathFor(approved.scenarioId, approved.version), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unconfirmed.status).toBe(400);
    await expect(unconfirmed.json()).resolves.toMatchObject({ error: "confirmation_required" });

    const onDraft = await app.request(pathFor(draft.scenarioId, draft.version), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(onDraft.status).toBe(409);
    await expect(onDraft.json()).resolves.toMatchObject({ error: "invalid_lifecycle_transition" });

    const learnerToken = signAuthToken({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: { subject: "learner_9", role: "learner", learnerId: "learner_9" },
    });
    const asLearner = await app.request(pathFor(approved.scenarioId, approved.version), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${learnerToken}` },
      body: JSON.stringify({ confirm: true }),
    });
    expect(asLearner.status).toBe(403);
    expect(persistence.stored.get("retire_refused_v1::1")?.status).toBe("approved");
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
