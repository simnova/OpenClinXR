import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdminControlPlaneClient } from "@ui-route-admin-lib/review-promotion";
import { ScenarioDetailWorkbenchProvider, ScenarioDetailWorkbenchUI } from "@openclinxr/ui-route-admin";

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
        {
          actorId: "actor_nurse_1_v1",
          role: "nurse",
          displayName: "Priya Shah",
          demeanor: "calm and brisk",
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

function facultyCase() {
  return {
    scenarioId: FRESH_ID,
    version: 1,
    title: "74-year-old woman with a wheeze that will not settle",
    authoredContentIdentity: "a1b2c3d4",
    builtBundleIdentity: null,
    hasFactoryRecipe: false,
    dialogue: {
      seeds: [{ actorId: "actor_patient_1_v1", utterancePhrases: ["When did it start?"], caption: "After dinner." }],
      utteranceFallback: { line: "Could you repeat that?" },
    },
    clinicalObjectives: ["Assess breathlessness and ask about triggers, inhalers and allergy history"],
    equipment: ["peak flow meter"],
    actors: [
      {
        actorId: "actor_patient_1_v1",
        role: "patient",
        displayName: "Margaret Ellis",
        demeanor: "anxious, speaking in short sentences",
        age: 74,
        openingUtterance: "I have been wheezing all night and my blue inhaler is not touching it.",
        hiddenFacts: ["She stopped her preventer inhaler two weeks ago."],
        touchResponses: [
          { region: "chest_R", responseKind: "guarding", emotion: "pain", dialogueLine: "Careful — that side is tight.", traceTag: "clinical_touch_guard_chest_r" },
          { region: "abdomen_rlq", responseKind: "guarding", emotion: "pain", dialogueLine: "Ow — do not press there.", traceTag: "clinical_touch_guard_abdomen_rlq" },
        ],
        appearance: {
          genderPresentation: "adult_female",
          bodyProfile: "adult_standard",
          build: "average_adult",
          skinTone: "deep_warm",
          hairColor: "black",
          hairStyle: "toigo_blunt_bob",
          heightCm: 170,
          clothingStyle: "clinical_exam_tshirt_chest_pain",
          garmentLayers: ["hospital_gown"],
          skinToneChosenAtRandom: true,
        },
      },
      {
        actorId: "actor_nurse_1_v1",
        role: "nurse",
        displayName: "Priya Shah",
        demeanor: "calm and brisk",
        age: null,
        openingUtterance: null,
        hiddenFacts: ["She has already called for a nebuliser."],
        touchResponses: [],
        appearance: null,
      },
    ],
    reviewRubric: [
      { rubricId: "recognise_severity", label: "Recognise severe asthma", requiredTraceTags: ["peak_flow_request"] },
    ],
    eventSchedule: [
      { eventId: "nurse_update", atSecond: 420, actorId: "actor_nurse_1_v1", tag: "vitals_review" },
    ],
    clinical: {
      history: ["Wheeze worsening over three nights"],
      medications: ["Salbutamol reliever inhaler"],
      allergies: ["Penicillin — rash"],
      initialVitals: {
        systolicMmHg: 138,
        diastolicMmHg: 84,
        heartRateBpm: 112,
        respiratoryRateBpm: 26,
        temperatureC: 37.8,
        spo2Percent: 92,
      },
      examination: ["Audible wheeze, speaking in short phrases"],
      investigations: ["Peak flow requested"],
      diagnosis: ["Acute severe asthma"],
    },
  };
}

function fakeClient() {
  return {
    getScenarioDetail: vi.fn(async () => notPreparedDetail()),
    getFacultyScenarioCase: vi.fn(async () => facultyCase()),
    listScenarioReviewDecisions: vi.fn(async () => []),
    submitScenarioReview: vi.fn(async () => notPreparedDetail().scenario),
    getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
  } as unknown as AdminControlPlaneClient;
}

function renderDetail(client: AdminControlPlaneClient, scenarioId: string = FRESH_ID) {
  return render(
    <MemoryRouter initialEntries={[`/scenarios/${scenarioId}?version=1#faculty-review`]}>
      <Routes>
        <Route
          path="/scenarios/:scenarioId"
          element={
            <ScenarioDetailWorkbenchProvider controlPlaneClient={client}>
              <ScenarioDetailWorkbenchUI />
            </ScenarioDetailWorkbenchProvider>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

function clientWithFaculty(
  getFacultyScenarioCase: AdminControlPlaneClient["getFacultyScenarioCase"],
  detail: () => unknown = notPreparedDetail,
  submitScenarioReview?: AdminControlPlaneClient["submitScenarioReview"],
) {
  return {
    getScenarioDetail: vi.fn(async () => detail()),
    getFacultyScenarioCase,
    listScenarioReviewDecisions: vi.fn(async () => []),
    submitScenarioReview: submitScenarioReview ?? (vi.fn(async () => notPreparedDetail().scenario) as unknown as AdminControlPlaneClient["submitScenarioReview"]),
    getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
  } as unknown as AdminControlPlaneClient;
}

function openGate(dimensionLabel: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`${dimensionLabel} decision`) }));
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
    // jsdom has no scrollIntoView; the #faculty-review effect calls it.
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the whole case above the decisions, in plain words, with technical detail closed at the bottom", async () => {
    const { container } = render(
      <MemoryRouter initialEntries={[`/scenarios/${FRESH_ID}?version=1#faculty-review`]}>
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
    // Plain-word chrome: none of the old generated/governance labels remain.
    expect(screen.queryByText(/Generated ScenarioDetail/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Governance posture")).not.toBeInTheDocument();
    expect(screen.queryByText(/Compile\/learner-use readiness/i)).not.toBeInTheDocument();
    // Claim limits stay visible in plain words.
    expect(screen.getByText(/formative practice only/i)).toBeInTheDocument();
    expect(screen.getByText(/not for grading/i)).toBeInTheDocument();

    // "The case" carries the whole case and is where #faculty-review lands.
    const theCase = screen.getByLabelText("The case");
    expect(document.getElementById("faculty-review")).toBe(theCase);
    expect(within(theCase).getByText(/Assess breathlessness and ask about triggers/)).toBeInTheDocument();
    expect(within(theCase).getByText(/Patient:/)).toBeInTheDocument();
    expect(within(theCase).getByText(/Margaret Ellis, age 74/)).toBeInTheDocument();
    expect(within(theCase).getByText(/age 74 — anxious, speaking in short sentences/)).toBeInTheDocument();
    expect(within(theCase).getByText(/Room: Emergency department exam bay/)).toBeInTheDocument();
    expect(within(theCase).getByText(/I have been wheezing all night/)).toBeInTheDocument();
    expect(within(theCase).getByText(/She stopped her preventer inhaler two weeks ago/)).toBeInTheDocument();
    // U9: what the patient looks like, in the same plain words as the author flow.
    expect(within(theCase).getByText("What the patient looks like")).toBeInTheDocument();
    expect(within(theCase).getByText(/Sex: Female/)).toBeInTheDocument();
    expect(within(theCase).getByText(/Build: Average/)).toBeInTheDocument();
    expect(within(theCase).getByText(/Skin tone: Deep warm/)).toBeInTheDocument();
    expect(within(theCase).getByText(/Skin tone chosen at random\./)).toBeInTheDocument();
    expect(within(theCase).getByText(/Height: 170 cm/)).toBeInTheDocument();
    expect(within(theCase).getByText(/Facts the patient tells only when asked \(not shown to learners\)/)).toBeInTheDocument();
    expect(within(theCase).getByRole("link", { name: "Check the recipe" })).toHaveAttribute("href", `/recipe/${FRESH_ID}/check`);
    // The clinician's clinical block follows the patient's words and facts.
    expect(within(theCase).getByText("History")).toBeInTheDocument();
    expect(within(theCase).getByText(/Wheeze worsening over three nights/)).toBeInTheDocument();
    expect(within(theCase).getByText("Medicines")).toBeInTheDocument();
    expect(within(theCase).getByText(/Salbutamol reliever inhaler/)).toBeInTheDocument();
    expect(within(theCase).getByText("Allergies")).toBeInTheDocument();
    expect(within(theCase).getByText(/Penicillin — rash/)).toBeInTheDocument();
    expect(within(theCase).getByText("First vital signs")).toBeInTheDocument();
    expect(within(theCase).getByText(/138\/84 mmHg/)).toBeInTheDocument();
    expect(within(theCase).getByText(/112 bpm/)).toBeInTheDocument();
    expect(within(theCase).getByText(/37\.8 °C/)).toBeInTheDocument();
    expect(within(theCase).getByText(/92%/)).toBeInTheDocument();
    expect(within(theCase).getByText("Examination findings")).toBeInTheDocument();
    expect(within(theCase).getByText(/Audible wheeze, speaking in short phrases/)).toBeInTheDocument();
    expect(within(theCase).getByText("Test results")).toBeInTheDocument();
    expect(within(theCase).getByText(/Peak flow requested/)).toBeInTheDocument();
    expect(within(theCase).getByText("Acute severe asthma")).toBeInTheDocument();
    // ...and they sit after the asked-only facts, before the other people.
    const historyPosition = within(theCase).getByText(/Wheeze worsening over three nights/).compareDocumentPosition(within(theCase).getByText(/She has already called for a nebuliser/));
    expect(historyPosition & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(theCase).getByText(/Priya Shah \(nurse\)/)).toBeInTheDocument();
    expect(within(theCase).getByText(/She has already called for a nebuliser/)).toBeInTheDocument();
    expect(within(theCase).getByText(/peak flow meter/)).toBeInTheDocument();
    expect(within(theCase).getByText(/Recognise severe asthma/)).toBeInTheDocument();
    expect(within(theCase).getByText(/Vitals review/)).toBeInTheDocument();
    expect(within(theCase).queryByText(/vitals_review/)).not.toBeInTheDocument();
    expect(within(theCase).getByText(/Careful — that side is tight/)).toBeInTheDocument();
    expect(within(theCase).getByText(/chest, right/)).toBeInTheDocument();
    expect(within(theCase).getByText(/abdomen, lower right/)).toBeInTheDocument();
    expect(within(theCase).queryByText(/abdomen rlq/)).not.toBeInTheDocument();
    expect(within(theCase).getByText(/What you should do:/)).toBeInTheDocument();
    expect(screen.getAllByText(/draft/i).length).toBeGreaterThan(0);
    // No prepared assets exist for this case: plain words, not invented readiness.
    expect(screen.getAllByText(/patient's appearance has not been prepared yet/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/room has not been prepared yet/i).length).toBeGreaterThan(0);

    // The case sits above the decision forms; clinical is first and expanded.
    expect(theCase.compareDocumentPosition(screen.getByLabelText("Scenario review decision panel")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText("Clinical rationale")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit clinical decision" })).toBeInTheDocument();
    // The legal gate follows collapsed, with its plain guidance sentence.
    expect(screen.getByRole("button", { name: /Legal decision/ })).toBeInTheDocument();
    expect(screen.getByText(/legal, privacy or consent problem/)).toBeInTheDocument();

    // Technical cards live in one closed section at the bottom.
    const technical = container.querySelector("details.technical-details");
    expect(technical).not.toBeNull();
    expect(technical?.querySelector("summary")?.textContent).toContain("Technical details");
    expect(technical?.hasAttribute("open")).toBe(false);
    expect(within(technical as HTMLElement).getByText("Asset Needs")).toBeInTheDocument();
  });

  it("shows a clear error with Try again and disables every decision form when the full case fails to load", async () => {
    const submitScenarioReview = vi.fn(async () => notPreparedDetail().scenario);
    renderDetail(clientWithFaculty(
      vi.fn(async () => { throw new Error("network down"); }),
      notPreparedDetail,
      submitScenarioReview as never,
    ));

    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    const theCase = screen.getByLabelText("The case");
    expect(within(theCase).getAllByText(/full case could not be read/i).length).toBeGreaterThan(0);
    expect(within(theCase).queryByText(/Not written yet/)).not.toBeInTheDocument();

    openGate("Psychometric");
    openGate("Legal");
    openGate("Simulation QA");
    for (const [formLabel, rationaleLabel] of [
      ["Clinical", "Clinical rationale"],
      ["Psychometric", "Psychometric rationale"],
      ["Legal", "Legal rationale"],
      ["Simulation QA", "Simulation QA rationale"],
    ] as const) {
      const form = screen.getByLabelText(`${formLabel} review dimension`);
      expect(within(form).getByText(/could not be read, so decisions cannot be recorded/)).toBeInTheDocument();
      expect(screen.getByLabelText(rationaleLabel)).toBeDisabled();
      expect(within(form).getByRole("button", { name: "Approve" })).toBeDisabled();
      expect(within(form).getByRole("button", { name: new RegExp(`Submit ${formLabel.toLowerCase()} decision`, "i") })).toBeDisabled();
    }
    expect(submitScenarioReview).not.toHaveBeenCalled();
  });

  it("reads Only faculty reviewers can read the full case for a 403 author role", async () => {
    renderDetail(clientWithFaculty(
      vi.fn(async () => { throw new Error("OpenClinXR admin API request failed: POST http://x/admin/graphql 403 forbidden"); }),
    ));

    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    const theCase = screen.getByLabelText("The case");
    expect(within(theCase).getAllByText("Only faculty reviewers can read the full case.").length).toBeGreaterThan(0);
    const clinicalForm = screen.getByLabelText("Clinical review dimension");
    expect(within(clinicalForm).getByText("Only faculty reviewers can read the full case.")).toBeInTheDocument();
    expect(screen.getByLabelText("Clinical rationale")).toBeDisabled();
  });

  it("shows the error and disables forms when the full case loads as null", async () => {
    renderDetail(clientWithFaculty(vi.fn(async () => null)));

    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    const theCase = screen.getByLabelText("The case");
    expect(within(theCase).queryByText(/Not written yet/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Clinical rationale")).toBeDisabled();
    expect(within(screen.getByLabelText("Clinical review dimension")).getByText(/could not be read, so decisions cannot be recorded/)).toBeInTheDocument();
  });

  it("shows the error and disables forms when the full case identity differs from the detail identity", async () => {
    renderDetail(clientWithFaculty(
      vi.fn(async () => ({ ...facultyCase(), authoredContentIdentity: "different999" })),
    ));

    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    const theCase = screen.getByLabelText("The case");
    expect(within(theCase).queryByText(/Not written yet/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Clinical rationale")).toBeDisabled();
    expect(within(screen.getByLabelText("Clinical review dimension")).getByText(/does not match this case, so decisions cannot be recorded/)).toBeInTheDocument();
  });

  it("loads the full case on Try again and then approves with the server identity", async () => {
    const submitScenarioReview = vi.fn(async () => notPreparedDetail().scenario);
    const getFacultyScenarioCase = vi.fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(facultyCase());
    renderDetail(clientWithFaculty(getFacultyScenarioCase as never, notPreparedDetail, submitScenarioReview as never));

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/She stopped her preventer inhaler two weeks ago/)).toBeInTheDocument();
    expect(screen.getByLabelText("Clinical rationale")).not.toBeDisabled();

    fireEvent.change(screen.getByLabelText("Clinical rationale"), { target: { value: "Read in full and safe for formative practice." } });
    fireEvent.change(screen.getByLabelText("Clinical reviewer specialty"), { target: { value: "clinician" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit clinical decision" }));
    await waitFor(() => {
      expect(submitScenarioReview).toHaveBeenCalledWith(expect.objectContaining({
        reviewerRole: "clinical",
        reviewerSpecialty: "clinician",
        evidenceRefs: expect.arrayContaining(["authoredContentIdentity:a1b2c3d4"]),
      }));
    });
  });

  it("says age not given when no age is stored, never an age taken from the title", async () => {
    const title = "5-year-old child with a wheeze that will not settle";
    const detail = () => {
      const base = notPreparedDetail();
      return { ...base, scenario: { ...base.scenario, title } };
    };
    const faculty = () => ({
      ...facultyCase(),
      title,
      actors: facultyCase().actors.map((actor) => actor.role === "patient" ? { ...actor, age: null } : actor),
    });
    renderDetail(clientWithFaculty(vi.fn(async () => faculty()) as never, detail));

    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    const theCase = await screen.findByLabelText("The case");
    expect(within(theCase).getByText(/age not given/)).toBeInTheDocument();
    expect((theCase.textContent ?? "")).not.toContain("age 5");
  });

  it("always gives other people a demeanor line and a facts line, label above facts, no leading dash", async () => {
    const faculty = () => ({
      ...facultyCase(),
      actors: [
        ...facultyCase().actors,
        {
          actorId: "actor_relative_1_v1",
          role: "relative",
          displayName: "Tom Ellis",
          demeanor: null,
          age: null,
          openingUtterance: null,
          hiddenFacts: [],
          touchResponses: [],
        },
      ],
    });
    renderDetail(clientWithFaculty(vi.fn(async () => faculty()) as never));

    expect(await screen.findByText(/She stopped her preventer inhaler/)).toBeInTheDocument();
    const theCase = screen.getByLabelText("The case");
    const nurseItem = within(theCase).getByText(/Priya Shah \(nurse\)/).closest("li") as HTMLElement;
    expect(within(nurseItem).getByText("calm and brisk")).toBeInTheDocument();
    const factsLabel = within(nurseItem).getByText("Facts they tell only when asked (not shown to learners)");
    const factsLine = within(nurseItem).getByText(/She has already called for a nebuliser/);
    expect(factsLabel.compareDocumentPosition(factsLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const tomItem = within(theCase).getByText(/Tom Ellis \(relative\)/).closest("li") as HTMLElement;
    expect(within(tomItem).getByText("Facts they tell only when asked (not shown to learners)")).toBeInTheDocument();
    expect(within(tomItem).getAllByText("Not written yet").length).toBeGreaterThanOrEqual(2);
  });

  it("shows Readiness could not be read for a prepared case with a null ladder and null blocker list", async () => {
    const preparedUnreadable = () => {
      const base = notPreparedDetail();
      return {
        ...base,
        assetReadiness: {
          scenarioId: FRESH_ID,
          preparationStatus: "prepared",
          devReady: false,
          productionReady: false,
          missingRequiredAssetIds: null,
          blockedAssets: null,
          productionBlockedAssets: null,
          productionReadinessLadder: null,
        },
      };
    };
    renderDetail(clientWithFaculty(vi.fn(async () => facultyCase()) as never, preparedUnreadable));

    expect(await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" })).toBeInTheDocument();
    expect(screen.getAllByText(/Readiness could not be read/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/has not been prepared yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Assets not prepared yet/)).not.toBeInTheDocument();
    expect(screen.queryByText("No production blockers recorded.")).not.toBeInTheDocument();
  });

  it("P3: a complete build for this exact case reads Built in the tag and body, never Readiness could not be read", async () => {
    const builtDetail = () => {
      const base = notPreparedDetail();
      return {
        ...base,
        assetReadiness: {
          scenarioId: FRESH_ID,
          preparationStatus: "prepared",
          devReady: null,
          productionReady: null,
          missingRequiredAssetIds: null,
          blockedAssets: null,
          productionBlockedAssets: null,
          productionReadinessLadder: null,
        },
      };
    };
    const faculty = {
      ...facultyCase(),
      builtBundleIdentity: "3ff7af8c49af453fe310708e39d9a7797ab41153e40e59231a4eec5f9796b06d",
      hasFactoryRecipe: true,
    };
    renderDetail(clientWithFaculty(vi.fn(async () => faculty) as never, builtDetail));

    expect(await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" })).toBeInTheDocument();
    expect(screen.getAllByText("Built").length).toBeGreaterThan(0);
    expect(within(screen.getByLabelText("The case")).getByText("The patient and room for this case are built.")).toBeInTheDocument();
    expect(screen.queryAllByText(/Readiness could not be read/)).toHaveLength(0);
    // The gate panel still names the exact build being approved.
    expect(screen.getByText(/Build being approved: 3ff7af8c/u)).toBeInTheDocument();
  });

  it("P3: prepared with every value null and no named build is a read failure, never Built", async () => {
    const unnamed = () => {
      const base = notPreparedDetail();
      return {
        ...base,
        assetReadiness: {
          scenarioId: FRESH_ID,
          preparationStatus: "prepared",
          devReady: null,
          productionReady: null,
          missingRequiredAssetIds: null,
          blockedAssets: null,
          productionBlockedAssets: null,
          productionReadinessLadder: null,
        },
      };
    };
    const faculty = { ...facultyCase(), builtBundleIdentity: null, hasFactoryRecipe: true };
    renderDetail(clientWithFaculty(vi.fn(async () => faculty) as never, unnamed));

    expect(await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" })).toBeInTheDocument();
    expect(screen.getAllByText(/Readiness could not be read/).length).toBeGreaterThan(0);
    expect(screen.queryByText("Built")).not.toBeInTheDocument();
    expect(screen.queryByText("The patient and room for this case are built.")).not.toBeInTheDocument();
  });

  it("P3: no complete build for a case with a recipe reads Not built yet, never Readiness could not be read", async () => {
    const faculty = { ...facultyCase(), builtBundleIdentity: null, hasFactoryRecipe: true };
    renderDetail(clientWithFaculty(vi.fn(async () => faculty) as never));

    expect(await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" })).toBeInTheDocument();
    expect(screen.getAllByText("Not built yet").length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/Readiness could not be read/)).toHaveLength(0);
    expect(screen.queryByText("Built")).not.toBeInTheDocument();
  });

  it("draft case: Submit for review asks for confirmation, then records who submitted it and when", async () => {
    const submitScenarioForReview = vi.fn(async () => ({
      submitted: true,
      action: "submit_for_review" as const,
      scenarioId: FRESH_ID,
      version: 1,
      status: "draft",
      recordedBy: "faculty_1",
      recordedAt: "2026-12-29T10:00:00.000Z",
    }));
    const client = {
      getScenarioDetail: vi.fn(async () => notPreparedDetail()),
      getFacultyScenarioCase: vi.fn(async () => facultyCase()),
      listScenarioReviewDecisions: vi.fn(async () => []),
      submitScenarioReview: vi.fn(async () => notPreparedDetail().scenario),
      getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
      submitScenarioForReview,
    } as unknown as AdminControlPlaneClient;
    renderDetail(client);

    expect(await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
    expect(screen.getByText(/Margaret Ellis · When did it start\? → After dinner/)).toBeInTheDocument();
    expect(screen.getByText(/No match → Could you repeat that/)).toBeInTheDocument();
    expect(screen.getByText("Submit version 1 for review?")).toBeInTheDocument();
    expect(submitScenarioForReview).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirm submit for review" }));
    expect(await screen.findByText(/Submitted for review by faculty_1 at 2026-12-29T10:00:00.000Z/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing is approved by submitting/)).toBeInTheDocument();
    expect(submitScenarioForReview).toHaveBeenCalledWith({ scenarioId: FRESH_ID, version: 1 });
  });

  it("draft case: a case already submitted shows who submitted it and when", async () => {
    const base = notPreparedDetail();
    const submittedDetail = {
      ...base,
      scenario: {
        ...base.scenario,
        governance: {
          ...base.scenario.governance,
          sourceIds: [
            ...base.scenario.governance.sourceIds,
            "lifecycle_submit_for_review:faculty_2@2026-12-28T09:30:00.000Z",
          ],
        },
      },
    };
    const client = {
      getScenarioDetail: vi.fn(async () => submittedDetail),
      getFacultyScenarioCase: vi.fn(async () => facultyCase()),
      listScenarioReviewDecisions: vi.fn(async () => []),
      submitScenarioReview: vi.fn(async () => submittedDetail.scenario),
      getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
      submitScenarioForReview: vi.fn(async () => ({})),
    } as unknown as AdminControlPlaneClient;
    renderDetail(client);

    expect(await screen.findByText("Submitted for review by faculty_2 at 2026-12-28T09:30:00.000Z.")).toBeInTheDocument();
  });

  it("approved case: Start a new version asks for confirmation, then records who started it and when", async () => {
    const approvedDetail = () => {
      const base = notPreparedDetail();
      return {
        ...base,
        scenario: {
          ...base.scenario,
          status: "APPROVED",
          review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
        },
      };
    };
    const startNewScenarioVersion = vi.fn(async () => ({
      started: true,
      action: "start_new_version" as const,
      scenarioId: FRESH_ID,
      version: 2,
      parentVersion: 1,
      status: "draft",
      recordedBy: "faculty_1",
      recordedAt: "2026-12-29T10:00:00.000Z",
    }));
    const client = {
      getScenarioDetail: vi.fn(async () => approvedDetail()),
      getFacultyScenarioCase: vi.fn(async () => facultyCase()),
      listScenarioReviewDecisions: vi.fn(async () => []),
      submitScenarioReview: vi.fn(async () => approvedDetail().scenario),
      getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
      startNewScenarioVersion,
    } as unknown as AdminControlPlaneClient;
    renderDetail(client);

    expect(await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start a new version" }));
    expect(screen.getByText("Start a new draft version from this approved version?")).toBeInTheDocument();
    expect(startNewScenarioVersion).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirm start new version" }));
    expect(await screen.findByText(/Started version 2 as a new draft from version 1/)).toBeInTheDocument();
    expect(screen.getByText(/Recorded by faculty_1 at 2026-12-29T10:00:00.000Z/)).toBeInTheDocument();
    expect(startNewScenarioVersion).toHaveBeenCalledWith({ scenarioId: FRESH_ID, version: 1 });
  });

  it("approved case: cancelling Start a new version calls nothing; a draft case shows no such action", async () => {
    const approvedDetail = () => {
      const base = notPreparedDetail();
      return {
        ...base,
        scenario: {
          ...base.scenario,
          status: "APPROVED",
          review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
        },
      };
    };
    const startNewScenarioVersion = vi.fn(async () => ({}));
    const client = {
      getScenarioDetail: vi.fn(async () => approvedDetail()),
      getFacultyScenarioCase: vi.fn(async () => facultyCase()),
      listScenarioReviewDecisions: vi.fn(async () => []),
      submitScenarioReview: vi.fn(async () => approvedDetail().scenario),
      getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
      startNewScenarioVersion,
    } as unknown as AdminControlPlaneClient;
    const approvedView = renderDetail(client);
    await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" });
    fireEvent.click(screen.getByRole("button", { name: "Start a new version" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(startNewScenarioVersion).not.toHaveBeenCalled();
    expect(screen.queryByText(/Start version 2 as a new draft/)).not.toBeInTheDocument();
    approvedView.unmount();

    renderDetail(fakeClient());
    await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" });
    expect(screen.queryByRole("button", { name: "Start a new version" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retire this version" })).not.toBeInTheDocument();
  });

  it("approved case: Retire this version asks for confirmation, then records who retired it and when", async () => {
    const approvedDetail = () => {
      const base = notPreparedDetail();
      return {
        ...base,
        scenario: {
          ...base.scenario,
          status: "APPROVED",
          review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
        },
      };
    };
    const retireScenarioVersion = vi.fn(async () => ({
      retired: true,
      action: "retire_version" as const,
      scenarioId: FRESH_ID,
      version: 1,
      alsoRetired: [],
      status: "retired",
      recordedBy: "faculty_1",
      recordedAt: "2026-12-29T11:00:00.000Z",
    }));
    const client = {
      getScenarioDetail: vi.fn(async () => approvedDetail()),
      getFacultyScenarioCase: vi.fn(async () => facultyCase()),
      listScenarioReviewDecisions: vi.fn(async () => []),
      submitScenarioReview: vi.fn(async () => approvedDetail().scenario),
      getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
      retireScenarioVersion,
    } as unknown as AdminControlPlaneClient;
    renderDetail(client);

    await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" });
    fireEvent.click(screen.getByRole("button", { name: "Retire this version" }));
    expect(screen.getByText("Retire version 1 and every earlier version? The case will no longer be offered for new exams.")).toBeInTheDocument();
    expect(retireScenarioVersion).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirm retire" }));
    expect(await screen.findByText(/Retired version 1/)).toBeInTheDocument();
    expect(screen.getByText(/Recorded by faculty_1 at 2026-12-29T11:00:00.000Z/)).toBeInTheDocument();
    expect(retireScenarioVersion).toHaveBeenCalledWith({ scenarioId: FRESH_ID, version: 1 });
    expect(screen.queryByRole("button", { name: "Retire this version" })).not.toBeInTheDocument();
  });

  it("approved case: the retire notice names every earlier version that was also retired", async () => {
    const approvedDetail = () => {
      const base = notPreparedDetail();
      return {
        ...base,
        scenario: {
          ...base.scenario,
          version: 2,
          status: "APPROVED",
          review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
        },
      };
    };
    const retireScenarioVersion = vi.fn(async () => ({
      retired: true,
      action: "retire_version" as const,
      scenarioId: FRESH_ID,
      version: 2,
      alsoRetired: [1],
      status: "retired",
      recordedBy: "faculty_1",
      recordedAt: "2026-12-29T11:00:00.000Z",
    }));
    const client = {
      getScenarioDetail: vi.fn(async () => approvedDetail()),
      getFacultyScenarioCase: vi.fn(async () => ({ ...facultyCase(), version: 2 })),
      listScenarioReviewDecisions: vi.fn(async () => []),
      submitScenarioReview: vi.fn(async () => approvedDetail().scenario),
      getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
      retireScenarioVersion,
    } as unknown as AdminControlPlaneClient;
    renderDetail(client);

    await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" });
    fireEvent.click(screen.getByRole("button", { name: "Retire this version" }));
    expect(screen.getByText("Retire version 2 and every earlier version? The case will no longer be offered for new exams.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm retire" }));
    expect(await screen.findByText(/Retired version 2 and every earlier version \(version 1\)/)).toBeInTheDocument();
    expect(screen.getByText(/no longer be offered for new exams/)).toBeInTheDocument();
  });

  it("retired case: Start a new version is offered without the Retire button, and the notice names the started number", async () => {
    const archivedDetail = () => {
      const base = notPreparedDetail();
      return {
        ...base,
        scenario: {
          ...base.scenario,
          status: "ARCHIVED",
          review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
        },
      };
    };
    const startNewScenarioVersion = vi.fn(async () => ({
      started: true,
      action: "start_new_version" as const,
      scenarioId: FRESH_ID,
      version: 4,
      parentVersion: 1,
      status: "draft",
      recordedBy: "faculty_1",
      recordedAt: "2026-12-29T12:00:00.000Z",
    }));
    const client = {
      getScenarioDetail: vi.fn(async () => archivedDetail()),
      getFacultyScenarioCase: vi.fn(async () => facultyCase()),
      listScenarioReviewDecisions: vi.fn(async () => []),
      submitScenarioReview: vi.fn(async () => archivedDetail().scenario),
      getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
      startNewScenarioVersion,
      retireScenarioVersion: vi.fn(async () => ({})),
    } as unknown as AdminControlPlaneClient;
    renderDetail(client);

    await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" });
    expect(screen.queryByRole("button", { name: "Retire this version" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start a new version" }));
    expect(screen.getByText("Start a new draft version from this retired version?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm start new version" }));
    expect(await screen.findByText(/Started version 4 as a new draft from version 1/)).toBeInTheDocument();
    expect(startNewScenarioVersion).toHaveBeenCalledWith({ scenarioId: FRESH_ID, version: 1 });
  });

  it("lifecycle errors reach the person as one plain sentence, never as an error code", async () => {
    const approvedDetail = () => {
      const base = notPreparedDetail();
      return {
        ...base,
        scenario: {
          ...base.scenario,
          status: "APPROVED",
          review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
        },
      };
    };
    const startNewScenarioVersion = vi.fn(async () => {
      throw new Error("OpenClinXR admin API request failed: POST http://x/admin/authored-scenarios/fresh_wheeze_review_v1/versions/1/start-new-version 409 scenario_version_already_exists");
    });
    const client = {
      getScenarioDetail: vi.fn(async () => approvedDetail()),
      getFacultyScenarioCase: vi.fn(async () => facultyCase()),
      listScenarioReviewDecisions: vi.fn(async () => []),
      submitScenarioReview: vi.fn(async () => approvedDetail().scenario),
      getEdChestPainPublicationReadiness: vi.fn(async () => undefined),
      startNewScenarioVersion,
    } as unknown as AdminControlPlaneClient;
    renderDetail(client);

    await screen.findByRole("heading", { name: "74-year-old woman with a wheeze that will not settle" });
    fireEvent.click(screen.getByRole("button", { name: "Start a new version" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm start new version" }));
    expect(await screen.findByText("That version number already exists. Start again and the next free number will be used.")).toBeInTheDocument();
    expect(screen.queryByText(/scenario_version_already_exists/)).not.toBeInTheDocument();
  });
});
