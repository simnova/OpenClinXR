import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  SCENARIO_REVIEW_RATIONALE_IS_CALLER_SUPPLIED,
  SCENARIO_REVIEW_RECORDABLE_DIMENSIONS,
  ScenarioReviewGatePanel,
} from "./scenario-review-gate-panel.js";
import type { AdminScenario } from "./admin-review-types.js";

beforeAll(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal("ResizeObserver", class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  });
});

const baseScenario = {
  scenarioId: "peds_asthma_parent_anxiety_v1",
  version: 1,
  title: "Pediatric Asthma With Parent Anxiety",
  status: "DRAFT",
  authoredContentIdentity: "serveridentity1",
  clinicalObjectives: [],
  requiredTraceTags: [],
  review: {
    clinical: "draft",
    psychometric: "draft",
    legal: "draft",
    simulationQa: "draft",
  },
  governance: {
    scoreUseLabel: "formative_local_only",
    syntheticCaseDisclosure: "Synthetic",
    validationStage: "stage_0_synthetic_draft",
    requiredReviewerRoles: ["pediatrician", "psychometrician", "legal", "simulation_qa"],
    sourceIds: [],
  },
  equipment: [],
  actors: [],
  assetNeeds: [],
} as unknown as AdminScenario;

describe("ScenarioReviewGatePanel", () => {
  afterEach(() => {
    cleanup();
  });

  it("exposes all four recordable dimensions with caller-supplied rationale capability", () => {
    expect([...SCENARIO_REVIEW_RECORDABLE_DIMENSIONS]).toEqual([
      "clinical",
      "psychometric",
      "legal",
      "simulationQa",
    ]);
    expect(SCENARIO_REVIEW_RATIONALE_IS_CALLER_SUPPLIED).toBe(true);
  });

  it("renders four dimension forms and submits caller-supplied rationales", async () => {
    const submitScenarioReview = vi.fn(async (input: {
      reviewerRole: string;
      comments: string;
      decision: string;
    }) => ({
      ...baseScenario,
      review: {
        ...baseScenario.review,
        [input.reviewerRole]: input.decision === "APPROVED" ? "approved" : "changes_requested",
      },
      status: "READY_FOR_REVIEW",
    }));
    const listScenarioReviewDecisions = vi.fn(async () => []);

    render(
      <ScenarioReviewGatePanel
        scenario={baseScenario}
        submitScenarioReview={submitScenarioReview as never}
        listScenarioReviewDecisions={listScenarioReviewDecisions}
      />,
    );

    // Clinical is first and expanded; the other three start collapsed with
    // one plain sentence each on what the reviewer judges.
    expect(screen.getByLabelText("Clinical review dimension")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Psychometric decision/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Legal decision/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Simulation QA decision/ })).toBeInTheDocument();
    expect(screen.getByText(/what is assessed matches the learning objectives/)).toBeInTheDocument();
    expect(screen.getByText(/legal, privacy or consent problem/)).toBeInTheDocument();
    expect(screen.getByText(/can run as a simulation/)).toBeInTheDocument();
    expect(screen.getByText("Clinical: pending")).toBeInTheDocument();
    expect(screen.queryByText(/simulationQa:/)).not.toBeInTheDocument();

    // The psychometric gate starts collapsed; open it before recording.
    fireEvent.click(screen.getByRole("button", { name: /Psychometric decision/ }));
    fireEvent.change(screen.getByLabelText("Psychometric rationale"), {
      target: { value: "Psychometric rationale from reviewer for local formative only." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit psychometric decision" }));

    await waitFor(() => {
      expect(submitScenarioReview).toHaveBeenCalledWith(
        expect.objectContaining({
          scenarioId: "peds_asthma_parent_anxiety_v1",
          version: 1,
          reviewerRole: "psychometric",
          comments: "Psychometric rationale from reviewer for local formative only.",
          decision: "APPROVED",
          evidenceRefs: expect.arrayContaining(["authoredContentIdentity:serveridentity1"]),
        }),
      );
    });
  });

  it("does not submit when rationale is empty", async () => {
    const submitScenarioReview = vi.fn();
    const listScenarioReviewDecisions = vi.fn(async () => []);

    render(
      <ScenarioReviewGatePanel
        scenario={baseScenario}
        submitScenarioReview={submitScenarioReview as never}
        listScenarioReviewDecisions={listScenarioReviewDecisions}
      />,
    );

    // The legal gate starts collapsed; open it, then try to submit empty.
    fireEvent.click(screen.getByRole("button", { name: /Legal decision/ }));
    fireEvent.click(screen.getByRole("button", { name: "Submit legal decision" }));
    expect(submitScenarioReview).not.toHaveBeenCalled();
  });

  it("disables every form with the reason when there is no server identity", async () => {
    const submitScenarioReview = vi.fn(async () => baseScenario);
    const withoutIdentity = { ...baseScenario, authoredContentIdentity: null } as unknown as AdminScenario;
    render(
      <ScenarioReviewGatePanel
        scenario={withoutIdentity}
        submitScenarioReview={submitScenarioReview as never}
        listScenarioReviewDecisions={vi.fn(async () => []) as never}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Legal decision/ }));
    for (const [formLabel, rationaleLabel] of [
      ["Clinical", "Clinical rationale"],
      ["Legal", "Legal rationale"],
    ] as const) {
      const form = screen.getByLabelText(`${formLabel} review dimension`);
      expect(within(form).getByText(/server identity/)).toBeInTheDocument();
      expect(screen.getByLabelText(rationaleLabel)).toBeDisabled();
    }
    fireEvent.change(screen.getByLabelText("Clinical rationale"), { target: { value: "Trying to record without a server identity." } });
    fireEvent.click(screen.getByRole("button", { name: "Submit clinical decision" }));
    expect(submitScenarioReview).not.toHaveBeenCalled();
  });

  it("says approvals came with the built-in case when gates are approved but no decision record exists", async () => {
    const builtIn = {
      ...baseScenario,
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
    } as unknown as AdminScenario;
    render(
      <ScenarioReviewGatePanel
        scenario={builtIn}
        submitScenarioReview={vi.fn() as never}
        listScenarioReviewDecisions={vi.fn(async () => []) as never}
      />,
    );

    expect(await screen.findByText(/These approvals came with the built-in case and have no recorded decision\. Record each decision before learners practise with it\./)).toBeInTheDocument();
    expect(screen.queryByText(/The case was edited after these decisions were recorded/)).not.toBeInTheDocument();
    expect(screen.getByText("Simulation QA: stale")).toBeInTheDocument();
  });

  it("says the case was edited only when decision records exist with a different identity", async () => {
    const edited = {
      ...baseScenario,
      authoredContentIdentity: "newidentity1",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
    } as unknown as AdminScenario;
    const history = vi.fn(async () => [{
      scenarioId: edited.scenarioId,
      version: 1,
      reviewerRole: "simulationQa",
      reviewerId: "admin_simulation_qa_reviewer",
      decision: "APPROVED",
      comments: "Approved the earlier wording.",
      evidenceRefs: ["authoredContentIdentity:oldidentity1"],
      reviewedAt: "2026-05-04T09:00:00.000Z",
    }]);
    render(
      <ScenarioReviewGatePanel
        scenario={edited}
        submitScenarioReview={vi.fn() as never}
        listScenarioReviewDecisions={history as never}
      />,
    );

    expect(await screen.findByText(/The case was edited after these decisions were recorded/)).toBeInTheDocument();
    expect(screen.queryByText(/These approvals came with the built-in case/)).not.toBeInTheDocument();
    expect(await screen.findByText(/Simulation QA: APPROVED — Approved the earlier wording\./)).toBeInTheDocument();
    expect(screen.queryByText(/simulationQa:/)).not.toBeInTheDocument();
  });
});
