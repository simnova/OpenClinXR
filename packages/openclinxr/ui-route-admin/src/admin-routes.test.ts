import { describe, expect, it } from "vitest";
import { adminPublicationGates, adminWorkbenchRoutes } from "@openclinxr/ui-route-admin";

describe("admin route manifest", () => {
  it("keeps the admin workbench routes outside the SPA app shell", () => {
    expect(adminWorkbenchRoutes.map((route) => route.path)).toEqual([
      "/",
      "/authoring",
      "/scenarios",
      "/scenarios/:scenarioId",
      "/reviews",
      "/exam-forms",
      "/exam-codes",
      "/faculty-review",
      "/recipe",
    ]);
    expect(adminWorkbenchRoutes.map((route) => route.id)).toEqual([
      "workbench-overview",
      "case-authoring",
      "scenario-bank",
      "scenario-detail",
      "review-packet-replay",
      "exam-form-workbench",
      "exam-codes",
      "faculty-review",
      "recipe-graph",
    ]);
    expect(adminWorkbenchRoutes.find((route) => route.path === "/reviews")?.label).toBe("Review Replay");
    expect(adminWorkbenchRoutes.find((route) => route.path === "/authoring")?.label).toBe("Case Authoring");
  });

  it("keeps publication gates in the expected review order", () => {
    expect(adminPublicationGates).toEqual([
      "Clinical review",
      "Psychometric review",
      "Legal review",
      "Simulation QA",
    ]);
  });
});
