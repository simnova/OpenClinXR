import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdminControlPlaneClient } from "./admin-review-types.js";
import { ScenarioDetailWorkbenchProvider, ScenarioDetailWorkbenchUI } from "./scenario-detail-workbench.js";

const FRESH_ID = "fresh_wheeze_review_v1";

function notPreparedDetail() {
  return {
    scenario: {
      scenarioId: FRESH_ID,
      version: 1,
      title: "74-year-old woman with a wheeze that will not settle",
      status: "DRAFT",
      authoredContentIdentity: "a1b2c3d4",
      clinicalObjectives: ["Assess breathlessness and ask about triggers, inhalers and allergy history"],
      requiredTraceTags: ["encounter_opening"],
      review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
      governance: {
        scoreUseLabel: "formative_local_only",
        syntheticCaseDisclosure: "Synthetic local training scenario authored for faculty review; formative local practice only.",
        validationStage: "stage_0_synthetic_draft",
        requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
        sourceIds: ["src-local-authoring-draft", "catalog_source:authored"],
      },
      environment: {
        environmentId: "ed_exam_bay_v1",
        name: "Emergency department exam bay",
        description: "Curtained ED bay with stretcher and monitor.",
      },
      equipment: ["peak flow meter"],
      actors: [
        {
          actorId: "actor_patient_1_v1",
          role: "patient",
          displayName: "Margaret Ellis",
          demeanor: "anxious, speaking in short sentences",
          communicationProfile: null,
        },
      ],
      assetNeeds: [],
    },
    assetReadiness: {
      scenarioId: FRESH_ID,
      preparationStatus: "not_prepared",
      devReady: null,
      productionReady: null,
      missingRequiredAssetIds: null,
      blockedAssets: null,
      productionBlockedAssets: null,
      productionReadinessLadder: null,
    },
  };
}

function fakeClient() {
  return {
    getScenarioDetail: vi.fn(async () => notPreparedDetail()),
    listScenarioReviewDecisions: vi.fn(async () => []),
    submitScenarioReview: vi.fn(async () => notPreparedDetail().scenario),
    getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
  } as unknown as AdminControlPlaneClient;
}

describe("ScenarioDetailWorkbenchUI for a newly saved case", () => {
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

  afterEach(() => {
    cleanup();
  });

  it("shows the saved case, its status, the not-prepared assets in plain words, and the review form", async () => {
    render(
      <MemoryRouter initialEntries={[`/scenarios/${FRESH_ID}?version=1`]}>
        <Routes>
          <Route
            path="/scenarios/:scenarioId"
            element={
              <ScenarioDetailWorkbenchProvider controlPlaneClient={fakeClient()}>
                <ScenarioDetailWorkbenchUI />
              </ScenarioDetailWorkbenchProvider>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" }),
    ).toBeInTheDocument();
    // The top of the page says what the case is and what the reviewer should do.
    const summary = screen.getByLabelText("Case summary for reviewer");
    expect(within(summary).getByText(/Patient: Margaret Ellis/)).toBeInTheDocument();
    expect(within(summary).getByText(/Room: Emergency department exam bay/)).toBeInTheDocument();
    expect(within(summary).getByText(/What you should do:/)).toBeInTheDocument();
    expect(screen.getAllByText(/draft/i).length).toBeGreaterThan(0);
    // No prepared assets exist for this case: plain words, not invented readiness.
    expect(screen.getAllByText(/patient's appearance has not been prepared yet/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/room has not been prepared yet/i).length).toBeGreaterThan(0);
    // The review form renders for this exact version.
    expect(screen.getByLabelText("Clinical rationale")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit clinical decision" })).toBeInTheDocument();
    expect(screen.getByLabelText("Legal review dimension")).toBeInTheDocument();
  });
});
