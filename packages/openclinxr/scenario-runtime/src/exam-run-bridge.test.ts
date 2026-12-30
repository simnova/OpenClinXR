import { approvedExam } from "./approved-exam.fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAssembledExam, ScenarioRuntime } from "@openclinxr/scenario-runtime";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("assembled exam runs its stations through the runtime", () => {
  it("runs two different scenarios in the assembled order, one session each", async () => {
    const start = vi.spyOn(ScenarioRuntime.prototype, "startSession");
    const result = await runAssembledExam({
      learnerId: "learner_001",
      ...approvedExam(),
    });

    expect(start).toHaveBeenCalledTimes(2);
    expect(result.stations).toHaveLength(2);
    // Order is the assembly's, not the fixture registry's.
    expect(result.stations.map((s) => s.scenarioId)).toEqual([
      "peds_asthma_parent_anxiety_v1",
      "ed_chest_pain_priority_v1",
    ]);
    // Each station is a real session, not a placeholder: distinct run ids, real trace events.
    const runIds = result.stations.map((s) => s.stationRunId);
    expect(new Set(runIds).size).toBe(2);
    for (const station of result.stations) {
      expect(station.traceEventTypes).toContain("station.started");
    }
  });

  it.each([
    ["draft", "Cannot assemble unapproved scenario: ed_chest_pain_priority_v1"],
    ["stage zero", "synthetic_draft_validation_stage"],
    ["unapproved", "clinical_review_draft"],
    ["missing", "legal_review_missing"],
  ])("blocks a %s second station before starting any session", async (kind, blocker) => {
    const exam = approvedExam();
    const second = exam.catalog.getAuthoredScenario("ed_chest_pain_priority_v1");
    if (kind === "draft") second.status = "draft";
    if (kind === "stage zero") second.governance.validationStage = "stage_0_synthetic_draft";
    if (kind === "unapproved") second.review.clinical = "draft";
    if (kind === "missing") Reflect.deleteProperty(second.review, "legal");

    const start = vi.spyOn(ScenarioRuntime.prototype, "startSession");
    await expect(runAssembledExam({ learnerId: "l1", ...exam })).rejects.toThrow(blocker);
    expect(start).not.toHaveBeenCalled();
  });

  it("rehearses drafts without sessions or changing their approval", async () => {
    const exam = approvedExam();
    const second = exam.catalog.getAuthoredScenario("ed_chest_pain_priority_v1");
    second.status = "draft";
    const start = vi.spyOn(ScenarioRuntime.prototype, "startSession");
    const result = await runAssembledExam({ learnerId: "l1", ...exam, dryRun: true });
    expect(result.stations.map((station) => station.scenarioId)).toEqual(exam.scenarioIds);
    expect(second.status).toBe("draft");
    expect(start).not.toHaveBeenCalled();
  });

  it("refuses an unknown scenario id instead of silently falling back to the default", async () => {
    await expect(
      runAssembledExam({ learnerId: "l1", scenarioIds: ["no_such_scenario_v9"] }),
    ).rejects.toThrow(/no_such_scenario_v9/);
  });
});
