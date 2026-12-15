import { describe, expect, it } from "vitest";
import { ApiApplication } from "./api-application.js";
import { registerAuthoringRoutes } from "./routes/authoring-routes.js";
import { registerCapabilityJobRoutes } from "./routes/capability-job-routes.js";

function createRepresentativeRoutes() {
  return ApiApplication.create()
    .withContext()
    .withCoreMiddleware()
    .withRoutes((app, context) => {
      registerAuthoringRoutes(app, context);
      registerCapabilityJobRoutes(app, context);
    })
    .build().app;
}

describe("shared JSON request body handling", () => {
  it.each([
    ["required-field route", "/scenarios"],
    ["all-optional route", "/internal/capabilities/character-generation/jobs"],
  ])("returns malformed_json for malformed JSON on a %s", async (_label, path) => {
    const response = await createRepresentativeRoutes().request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not-json",
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "malformed_json" });
  });

  it("preserves the existing empty-body behavior", async () => {
    const app = createRepresentativeRoutes();

    const required = await app.request("/scenarios", { method: "POST" });
    expect(required.status).toBe(400);
    await expect(required.json()).resolves.toMatchObject({ error: "invalid_scenario" });

    const optional = await app.request("/internal/capabilities/character-generation/jobs", {
      method: "POST",
    });
    expect(optional.status).toBe(201);
  });
});
