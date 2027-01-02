import "@testing-library/jest-dom/vitest";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CaseAuthoringWorkbench } from "@openclinxr/ui-route-admin/case-authoring-workbench";
import { NewCaseFlow } from "@openclinxr/ui-route-admin/new-case-flow";

type CaseAuthoringApiClient = NonNullable<Parameters<typeof CaseAuthoringWorkbench>[0]["apiClient"]>;
import { buildNewCaseScenario } from "@ui-route-admin-lib/new-case";

const HIDDEN_MARKER = "CANARY-HIDDEN-FACT-47Q";

/**
 * Versioned fake store mirroring the real API: documents keyed by
 * scenarioId::version, get returns the latest version, save returns the
 * {saved, scenarioId, version} receipt the authoring route sends.
 */
function fakeClient(initial?: Scenario | Scenario[]): CaseAuthoringApiClient & {
  stored: () => Scenario | undefined;
  storedAt: (scenarioId: string, version: number) => Scenario | undefined;
} {
  const byKey = new Map<string, Scenario>();
  for (const scenario of initial === undefined ? [] : Array.isArray(initial) ? initial : [initial]) {
    byKey.set(`${scenario.scenarioId}::${scenario.version}`, scenario);
  }
  const latestOf = (scenarioId: string) =>
    [...byKey.values()]
      .filter((scenario) => scenario.scenarioId === scenarioId)
      .sort((a, b) => b.version - a.version)[0];
  return {
    stored: () =>
      [...byKey.values()].sort((a, b) => b.version - a.version)[0],
    storedAt: (scenarioId: string, version: number) => byKey.get(`${scenarioId}::${version}`),
    saveAuthoredScenario: vi.fn(async (scenario: Scenario) => {
      byKey.set(`${scenario.scenarioId}::${scenario.version}`, scenario);
      return { saved: true, scenarioId: scenario.scenarioId, version: scenario.version };
    }),
    listAuthoredScenarios: vi.fn(async () => ({ scenarios: [...byKey.values()] })),
    getAuthoredScenario: vi.fn(async (scenarioId: string) => ({ scenario: latestOf(scenarioId) })),
  };
}

async function selectDraftOption(optionText: RegExp) {
  const draftPicker = await screen.findByLabelText("Open a saved draft");
  fireEvent.mouseDown(draftPicker.closest(".ant-select-selector") ?? draftPicker);
  fireEvent.focus(draftPicker);
  fireEvent.keyDown(draftPicker, { key: "ArrowDown", code: "ArrowDown", keyCode: 40 });
  const option = await screen.findByText(optionText);
  fireEvent.click(option.closest(".ant-select-item-option") ?? option);
}

function renderFlow(client: CaseAuthoringApiClient, xrBaseUrl?: string) {
  return render(
    <MemoryRouter initialEntries={["/authoring/new"]}>
      <NewCaseFlow apiClient={client} {...(xrBaseUrl === undefined ? {} : { xrBaseUrl })} />
    </MemoryRouter>,
  );
}

async function chooseRoom() {
  const room = screen.getByLabelText("Room");
  fireEvent.mouseDown(room.closest(".ant-select-selector") ?? room);
  fireEvent.focus(room);
  fireEvent.keyDown(room, { key: "ArrowDown", code: "ArrowDown", keyCode: 40 });
  // The virtualised dropdown list is aria-hidden; wait for its visible label.
  const optionText = await screen.findByText("Emergency department exam bay");
  fireEvent.click(optionText.closest(".ant-select-item-option") ?? optionText);
}

async function fillStep1() {
  fireEvent.change(screen.getByLabelText("Case title"), {
    target: { value: "62-year-old man with chest pain" },
  });
  fireEvent.change(screen.getAllByLabelText("Objective")[0] as HTMLElement, {
    target: { value: "Take a focused chest pain history" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add another objective" }));
  fireEvent.change(screen.getAllByLabelText("Objective")[1] as HTMLElement, {
    target: { value: "Request an ECG promptly" },
  });
  await chooseRoom();
}

async function selectAppearanceOption(label: string, optionText: RegExp) {
  const select = screen.getByLabelText(label);
  fireEvent.mouseDown(select.closest(".ant-select-selector") ?? select);
  fireEvent.focus(select);
  fireEvent.keyDown(select, { key: "ArrowDown", code: "ArrowDown", keyCode: 40 });
  const option = await screen.findByText(optionText, {}, { timeout: 10_000 });
  fireEvent.click(option.closest(".ant-select-item-option") ?? option);
}

function fillStep2() {
  fireEvent.change(screen.getByLabelText("Patient name"), { target: { value: "Robert Hayes" } });
  fireEvent.change(screen.getByLabelText("Age"), { target: { value: "62" } });
  fireEvent.change(screen.getByLabelText("How they come across"), {
    target: { value: "anxious, protective of his chest" },
  });
  fireEvent.change(screen.getByLabelText("First sentence they say"), {
    target: { value: "It feels heavy, like someone is sitting on my chest." },
  });
  fireEvent.change(screen.getAllByLabelText("Hidden fact")[0] as HTMLElement, {
    target: { value: HIDDEN_MARKER },
  });
  const equipment = screen.getByLabelText("Equipment");
  fireEvent.change(equipment, { target: { value: "ECG machine" } });
  fireEvent.keyDown(equipment, { key: "Enter", code: "Enter", keyCode: 13 });
}

async function completeAllSteps() {
  await fillStep1();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fillStep2();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  // Clinical details step (U6): all optional, continue straight through.
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

describe("NewCaseFlow", () => {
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

  it("completes all steps, goes back, and keeps every entry", async () => {
    renderFlow(fakeClient());
    await completeAllSteps();

    const summary = screen.getByLabelText("Case summary");
    expect(within(summary).getByText("62-year-old man with chest pain")).toBeInTheDocument();
    expect(within(summary).getByText(/Robert Hayes/)).toBeInTheDocument();
    expect(within(summary).getByText(/sitting on my chest/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("History")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("First sentence they say")).toHaveValue(
      "It feels heavy, like someone is sitting on my chest.",
    );
    expect(screen.getByLabelText("Patient name")).toHaveValue("Robert Hayes");

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Case title")).toHaveValue("62-year-old man with chest pain");
    expect(screen.getAllByLabelText("Objective")[0]).toHaveValue("Take a focused chest pain history");
    expect(screen.getAllByLabelText("Objective")[1]).toHaveValue("Request an ECG promptly");
    expect(within(screen.getByLabelText("Room facts")).getByText(/Emergency department exam bay/)).toBeInTheDocument();
  }, 30_000);

  it("blocks Save while items are missing and links each one back to its field", async () => {
    const client = fakeClient();
    renderFlow(client);

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const missing = screen.getByLabelText("What is still missing");
    const saveButton = screen.getByRole("button", { name: "Save draft" });
    expect(saveButton).toBeDisabled();
    fireEvent.click(saveButton);
    expect(client.saveAuthoredScenario).not.toHaveBeenCalled();

    fireEvent.click(within(missing).getByRole("link", { name: /case title/i }));
    const titleInput = screen.getByLabelText("Case title");
    expect(titleInput).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(titleInput);
    });
    // The error also sits beside the field itself.
    expect(screen.getByText("Add a case title")).toBeInTheDocument();
  }, 30_000);

  it("keeps every entry and shows a lasting error when saving fails", async () => {
    const client = fakeClient();
    (client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("OpenClinXR admin API request failed: POST /admin/authored-scenarios 500 unknown_error"),
    );
    renderFlow(client);
    await completeAllSteps();

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText(/admin API request failed/)).toBeInTheDocument();
    expect(screen.getByLabelText("Case summary")).toHaveTextContent("62-year-old man with chest pain");

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("First sentence they say")).toHaveValue(
      "It feels heavy, like someone is sitting on my chest.",
    );
  }, 30_000);

  it("saves, reloads from the server, and keeps hidden facts out of the learner preview", async () => {
    const client = fakeClient();
    renderFlow(client);
    await completeAllSteps();

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.getByText(/62-year-old man with chest pain/)).toBeInTheDocument();
    expect(screen.getByText(/version 1/)).toBeInTheDocument();
    expect(client.getAuthoredScenario).toHaveBeenCalledWith(client.stored()?.scenarioId);

    const preview = screen.getByLabelText("Learner preview");
    expect(within(preview).getByText(/Emergency department exam bay/)).toBeInTheDocument();
    expect(within(preview).getByText(/Robert Hayes/)).toBeInTheDocument();
    expect(within(preview).getByText(/sitting on my chest/)).toBeInTheDocument();
    expect(within(preview).queryByText(new RegExp(HIDDEN_MARKER))).not.toBeInTheDocument();
    expect(screen.queryByText(new RegExp(HIDDEN_MARKER))).not.toBeInTheDocument();
    // Room dimensions stay beside the room picker; the saved view shows the room name only.
    expect(within(preview).queryByText(/m wide/)).not.toBeInTheDocument();
    expect(within(preview).getByText(/Kept out of the learner's view\./)).toBeInTheDocument();

    const nextSteps = screen.getByLabelText("Next steps for this case");
    expect(within(nextSteps).getByText(/draft/i)).toBeInTheDocument();
  }, 30_000);

  it("shows each equipment phrase as found, found but not placed, ambiguous, not available, or deliberately left out", async () => {
    const loaded: Scenario = {
      ...edChestPainScenario,
      scenarioId: "ui_equipment_binding_case_v1",
      equipment: ["12-lead ECG machine", "monitor", "wall clock", "defibrillator", "pulse oximeter"],
      assetNeeds: [],
      equipmentDecisions: { intentionallyAbsentEquipmentIds: ["wall_clock_equipment"] },
    };
    render(
      <MemoryRouter initialEntries={["/authoring/new"]}>
        <NewCaseFlow apiClient={fakeClient()} initialScenario={loaded} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByText("Saved")).toBeInTheDocument();
    const equipmentList = screen.getByLabelText("Equipment in the room");
    expect(equipmentList.textContent).toContain("12-lead ECG machine: found (ECG cart)");
    expect(equipmentList.textContent).toContain(
      "monitor: more than one possible item (Bedside monitor, Vital signs monitor, Wall monitor)",
    );
    expect(equipmentList.textContent).toContain("wall clock: deliberately left out");
    expect(equipmentList.textContent).toContain("defibrillator: not available");
    expect(equipmentList.textContent).toContain(
      "pulse oximeter: in the app, but this case does not add it to the room yet (Pulse oximeter)",
    );
    expect(equipmentList.textContent).not.toContain("_equipment");

    // The unresolved phrases are listed among the things to fix before approval.
    expect(screen.getByRole("link", { name: /no item we can show/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /more than one item/ })).toBeInTheDocument();
  }, 30_000);

  it("opens the advanced editor from Add more detail with every value kept", async () => {
    const client = fakeClient();
    function AdvancedEditorHarness() {
      const location = useLocation();
      const scenario = (location.state as { scenario?: ReturnType<typeof buildNewCaseScenario> } | null)?.scenario;
      return <CaseAuthoringWorkbench apiClient={client} {...(scenario ? { initialScenario: scenario } : {})} />;
    }
    render(
      <MemoryRouter initialEntries={["/authoring/new"]}>
        <Routes>
          <Route path="/authoring/new" element={<NewCaseFlow apiClient={client} />} />
          <Route path="/authoring" element={<AdvancedEditorHarness />} />
        </Routes>
      </MemoryRouter>,
    );
    await completeAllSteps();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Add more detail" }));

    expect(await screen.findByLabelText("Case title")).toHaveValue("62-year-old man with chest pain");
    const exportField = screen.getByLabelText<HTMLTextAreaElement>("Exported scenario JSON");
    expect(exportField.value).toContain("It feels heavy, like someone is sitting on my chest.");
    expect(exportField.value).toContain(HIDDEN_MARKER);
    expect(exportField.value).toContain("Request an ECG promptly");
  }, 60_000);

  it("opens a saved draft by its title", async () => {
    const saved = buildNewCaseScenario(
      {
        title: "Kept draft title",
        clinicalObjectives: ["Review the asthma action plan"],
        environmentId: "ed_exam_bay_v1",
        patientName: "Anna Hayes",
        openingSentence: "Her breathing sounds whistly tonight.",
      },
      { randomSuffix: "draft0001" },
    );
    const client = fakeClient(saved);
    renderFlow(client);

    await selectDraftOption(/Kept draft title/);

    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("Kept draft title");
    });
    expect(client.getAuthoredScenario).toHaveBeenCalledWith(saved.scenarioId);
  }, 30_000);

  it("warns before leaving with unsaved input", async () => {
    const client = fakeClient();
    render(
      <MemoryRouter initialEntries={["/authoring/new"]}>
        <nav>
          <a href="/elsewhere">Elsewhere</a>
        </nav>
        <Routes>
          <Route path="/authoring/new" element={<NewCaseFlow apiClient={client} />} />
          <Route path="/elsewhere" element={<p>Elsewhere page</p>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText("Case title"), { target: { value: "Unsaved work" } });
    fireEvent.click(screen.getByRole("link", { name: "Elsewhere" }));

    expect(await screen.findByText("Leave without saving?")).toBeInTheDocument();
    expect(screen.getByLabelText("Case title")).toHaveValue("Unsaved work");
    fireEvent.click(screen.getByRole("button", { name: "Leave without saving" }));
    expect(await screen.findByText("Elsewhere page")).toBeInTheDocument();
  }, 30_000);

  function loadedEdCase(overrides: Partial<Scenario> = {}): Scenario {
    const patient = edChestPainScenario.actors.find((actor) => actor.role === "patient");
    const nurse = edChestPainScenario.actors.find((actor) => actor.role === "nurse");
    const family = edChestPainScenario.actors.find((actor) => actor.role === "family");
    if (!patient || !nurse || !family) {
      throw new Error("ED fixture must carry patient, nurse and family actors");
    }
    return {
      ...edChestPainScenario,
      version: 2,
      status: "draft",
      review: { clinical: "draft", psychometric: "draft", legal: "rejected", simulationQa: "draft" },
      actors: [nurse, patient, family],
      ...overrides,
    };
  }

  function completeDraft(title: string, patientName: string, randomSuffix: string): Scenario {
    return buildNewCaseScenario(
      {
        title,
        clinicalObjectives: ["Review the follow-up plan with the patient"],
        environmentId: "ed_exam_bay_v1",
        patientName,
        openingSentence: "I wanted to check how the recovery is going.",
      },
      { randomSuffix },
    );
  }

  it("reopening a draft and changing only the title saves everything else unchanged", async () => {
    const loaded = loadedEdCase();
    const client = fakeClient([loaded]);
    renderFlow(client);

    await selectDraftOption(/ED Chest Pain With Nurse/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue(loaded.title);
    });

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    // The patient is the actor with role patient, even though the nurse is first.
    expect(screen.getByLabelText("Patient name")).toHaveValue("Robert Hayes");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    fireEvent.change(screen.getByLabelText("Case title"), {
      target: { value: "ED chest pain, retitled for teaching" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.getByText(/version 2/)).toBeInTheDocument();
    const sent = (client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Scenario;
    expect(sent).toEqual({ ...loaded, title: "ED chest pain, retitled for teaching" });
    expect(client.storedAt(loaded.scenarioId, 2)).toEqual(sent);
  });

  it("forks a new draft version instead of saving over an approved case", async () => {
    const reply = {
      actorId: edChestPainScenario.actors.find(actor => actor.role === "patient")!.actorId,
      seedId: "onset", expectedTraceTags: ["history_opqrst"], utterancePhrases: ["When?"],
      safetyExpectation: "responds_from_visible_facts" as const, caption: "Yesterday.",
    };
    const nurse = { ...reply, actorId: edChestPainScenario.actors.find(actor => actor.role === "nurse")!.actorId,
      seedId: "ecg", expectedTraceTags: ["ecg_request"], utterancePhrases: ["ECG?"], caption: "Right away." };
    const dialogue = {
      seeds: [nurse, reply], utteranceFallback: { line: "Pardon?", minSpeechConfidence: 0.7 },
    };
    const loaded = loadedEdCase({
      dialogue,
      version: 1,
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
    });
    const client = fakeClient([loaded]);
    renderFlow(client);

    await selectDraftOption(/ED Chest Pain With Nurse/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue(loaded.title);
    });
    fireEvent.change(screen.getByLabelText("Case title"), {
      target: { value: "ED chest pain, new draft from approved" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByLabelText("Patient reply")).toHaveValue("Yesterday.");
    fireEvent.change(screen.getByLabelText("Patient reply"), { target: { value: "This morning." } });
    fireEvent.change(screen.getByLabelText("Caption when no question matches"), {
      target: { value: "Say that again?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.getByText(/version 2/)).toBeInTheDocument();
    const sent = (client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Scenario;
    expect(sent).toEqual({
      ...loaded,
      dialogue: {
        seeds: [nurse, { ...reply, caption: "This morning." }],
        utteranceFallback: { line: "Say that again?", minSpeechConfidence: 0.7 },
      },
      title: "ED chest pain, new draft from approved",
      governance: { ...loaded.governance, validationStage: "stage_0_synthetic_draft" },
      version: 2,
      status: "draft",
      review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    });
    expect(client.storedAt(loaded.scenarioId, 1)).toEqual(loaded);
  });

  it("says why dialogue cannot be saved, and saves it once the author fixes it", async () => {
    const patient = edChestPainScenario.actors.find(actor => actor.role === "patient")!;
    const reply = (actorId: string, seedId: string, caption: string) => ({
      actorId, seedId, expectedTraceTags: [seedId], utterancePhrases: ["When?"],
      safetyExpectation: "responds_from_visible_facts" as const, caption,
    });
    const loaded = loadedEdCase({ dialogue: { seeds: [reply("actor_who_left", "old", "Goodbye."), reply(patient.actorId, "onset", "Yesterday.")] } });
    const client = fakeClient([loaded]);
    renderFlow(client);
    const save = client.saveAuthoredScenario as ReturnType<typeof vi.fn>;
    const trySaving = () => {
      for (let step = 0; step < 2; step++) fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    };
    const back = () => {
      for (let step = 0; step < 2; step++) fireEvent.click(screen.getByRole("button", { name: "Back" }));
    };
    await selectDraftOption(/ED Chest Pain With Nurse/);
    await waitFor(() => expect(screen.getByLabelText("Case title")).toHaveValue(loaded.title));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/This built-in case already has its own replies/)).toBeInTheDocument();
    expect(screen.getByText("Reply 1, from someone no longer in the case")).toBeInTheDocument();
    trySaving();
    expect(await screen.findByText(/someone who is no longer in the case/)).toBeInTheDocument();

    back();
    fireEvent.click(screen.getByRole("button", { name: "Remove reply 1" }));
    fireEvent.change(screen.getByLabelText("Patient reply"), { target: { value: patient.hiddenFacts![0] } });
    trySaving();
    expect(await screen.findByText(/says a fact the case keeps hidden/)).toBeInTheDocument();

    back();
    fireEvent.change(screen.getByLabelText("Patient reply"), { target: { value: " " } });
    trySaving();
    expect(await screen.findByText(/Add a question and a patient reply/)).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    back();
    fireEvent.change(screen.getByLabelText("Learner questions"), { target: { value: "When?\n\n  Since when? " } });
    fireEvent.change(screen.getByLabelText("Patient reply"), { target: { value: "This morning." } });
    trySaving();
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(save.mock.calls[0]?.[0].dialogue.seeds).toEqual([
      { ...reply(patient.actorId, "onset", "This morning."), utterancePhrases: ["When?", "Since when?"] },
    ]);
  }, 30_000);

  it("saves no dialogue once its last reply is removed", async () => {
    const patient = edChestPainScenario.actors.find(actor => actor.role === "patient")!;
    const loaded = loadedEdCase({ dialogue: { seeds: [{
      actorId: patient.actorId, seedId: "onset", expectedTraceTags: ["onset"], utterancePhrases: ["When?"],
      safetyExpectation: "responds_from_visible_facts", caption: "Yesterday.",
    }] } });
    const client = fakeClient([loaded]);
    renderFlow(client);
    await selectDraftOption(/ED Chest Pain With Nurse/);
    await waitFor(() => expect(screen.getByLabelText("Case title")).toHaveValue(loaded.title));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove reply 1" }));
    for (let step = 0; step < 2; step++) fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect((client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).not.toHaveProperty("dialogue");
  });

  it("shows a lasting error and keeps input when the server confirms a different case", async () => {
    const client = fakeClient();
    (client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mockResolvedValue({
      saved: true,
      scenarioId: "some_other_case_v1",
      version: 7,
    });
    renderFlow(client);
    await completeAllSteps();

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByText(/Saving was not confirmed/)).toBeInTheDocument();
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Case summary")).toHaveTextContent("62-year-old man with chest pain");

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("First sentence they say")).toHaveValue(
      "It feels heavy, like someone is sitting on my chest.",
    );
  });

  it("shows a lasting error and keeps input when the reloaded case differs from what was sent", async () => {
    const client = fakeClient();
    (client.getAuthoredScenario as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      const sent = (client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Scenario;
      return { scenario: { ...sent, title: "A different title on the server" } };
    });
    renderFlow(client);
    await completeAllSteps();

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByText(/does not match what was sent/)).toBeInTheDocument();
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Case summary")).toHaveTextContent("62-year-old man with chest pain");
  });

  it("disables Back and Save while a save is in flight", async () => {
    const client = fakeClient();
    let releaseSave: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const originalSave = client.saveAuthoredScenario;
    client.saveAuthoredScenario = vi.fn(async (scenario: Scenario) => {
      const receipt = await originalSave(scenario);
      await gate;
      return receipt;
    });
    renderFlow(client);
    await completeAllSteps();

    const saveButton = screen.getByRole("button", { name: "Save draft" });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    });
    expect(saveButton).toBeDisabled();

    releaseSave();
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("asks before opening another draft with unsaved entries and cancel keeps everything", async () => {
    const draftA = completeDraft("Asthma follow-up draft", "Anna Hayes", "switcha001");
    const draftB = completeDraft("Wound review draft", "Peter Ellis", "switchb002");
    const client = fakeClient([draftA, draftB]);
    renderFlow(client);
    await screen.findByLabelText("Open a saved draft");

    fireEvent.change(screen.getByLabelText("Case title"), { target: { value: "Unsaved title change" } });
    await selectDraftOption(/Wound review draft/);

    expect(await screen.findByText("Leave without saving?")).toBeInTheDocument();
    expect(screen.getByLabelText("Case title")).toHaveValue("Unsaved title change");

    fireEvent.click(screen.getByRole("button", { name: "Stay here" }));
    expect(screen.getByLabelText("Case title")).toHaveValue("Unsaved title change");

    await selectDraftOption(/Wound review draft/);
    fireEvent.click(await screen.findByRole("button", { name: "Leave without saving" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("Wound review draft");
    });
  });

  it("asks before New case with unsaved entries and cancel keeps everything", async () => {
    const draftA = completeDraft("Asthma follow-up draft", "Anna Hayes", "newcase001");
    const client = fakeClient([draftA]);
    renderFlow(client);

    await selectDraftOption(/Asthma follow-up draft/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("Asthma follow-up draft");
    });
    fireEvent.change(screen.getByLabelText("Case title"), { target: { value: "Edited draft title" } });

    fireEvent.click(screen.getByRole("button", { name: "New case" }));
    expect(await screen.findByText("Leave without saving?")).toBeInTheDocument();
    expect(screen.getByLabelText("Case title")).toHaveValue("Edited draft title");

    fireEvent.click(screen.getByRole("button", { name: "Stay here" }));
    expect(screen.getByLabelText("Case title")).toHaveValue("Edited draft title");

    fireEvent.click(screen.getByRole("button", { name: "New case" }));
    fireEvent.click(await screen.findByRole("button", { name: "Leave without saving" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("");
    });
  });

  it("keeps edits made while opening a draft and asks before discarding them", async () => {
    const draft = completeDraft("Asthma follow-up draft", "Anna Hayes", "slowedit1");
    const client = fakeClient(draft);
    let resolveDraft!: (value: { scenario: Scenario }) => void;
    const pending = new Promise<{ scenario: Scenario }>((resolve) => {
      resolveDraft = resolve;
    });
    vi.mocked(client.getAuthoredScenario).mockReturnValueOnce(pending);
    renderFlow(client);

    await selectDraftOption(/Asthma follow-up draft/);
    expect(client.getAuthoredScenario).toHaveBeenCalledWith(draft.scenarioId);
    fireEvent.change(screen.getByLabelText("Case title"), { target: { value: "Faculty edit" } });
    await act(async () => {
      resolveDraft({ scenario: draft });
      await pending;
    });
    expect(screen.getByLabelText("Case title")).toHaveValue("Faculty edit");

    await selectDraftOption(/Asthma follow-up draft/);
    expect(await screen.findByText("Leave without saving?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Leave without saving" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("Asthma follow-up draft");
    });
  });

  it("does not let a slow response for an earlier draft choice replace a later one", async () => {
    const draftA = completeDraft("Asthma follow-up draft", "Anna Hayes", "slowdraft1");
    const draftB = completeDraft("Wound review draft", "Peter Ellis", "fastdraft2");
    const client = fakeClient([draftA, draftB]);
    let resolveSlowA: (value: unknown) => void = () => undefined;
    const slowA = new Promise<unknown>((resolve) => {
      resolveSlowA = resolve;
    });
    client.getAuthoredScenario = vi.fn(async (scenarioId: string) =>
      scenarioId === draftA.scenarioId ? slowA : { scenario: draftB },
    );
    renderFlow(client);
    await screen.findByLabelText("Open a saved draft");

    await selectDraftOption(/Asthma follow-up draft/);
    await selectDraftOption(/Wound review draft/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("Wound review draft");
    });

    await act(async () => {
      resolveSlowA({ scenario: draftA });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByLabelText("Case title")).toHaveValue("Wound review draft");
  });

  it("can reopen the same draft again after New case", async () => {
    const draftA = completeDraft("Asthma follow-up draft", "Anna Hayes", "reopenagain1");
    renderFlow(fakeClient([draftA]));

    await selectDraftOption(/Asthma follow-up draft/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("Asthma follow-up draft");
    });

    fireEvent.click(screen.getByRole("button", { name: "New case" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("");
    });

    await selectDraftOption(/Asthma follow-up draft/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("Asthma follow-up draft");
    });
  });

  it("tells two drafts with the same title apart in the list", async () => {
    const first = completeDraft("Chest pain review", "Robert Hayes", "duptitle01");
    const second = completeDraft("Chest pain review", "Margaret Ellis", "duptitle02");
    const third = completeDraft("Chest pain review", "Robert Hayes", "duptitle03");
    renderFlow(fakeClient([first, second, third]));

    const draftPicker = await screen.findByLabelText("Open a saved draft");
    fireEvent.mouseDown(draftPicker.closest(".ant-select-selector") ?? draftPicker);
    fireEvent.focus(draftPicker);
    fireEvent.keyDown(draftPicker, { key: "ArrowDown", code: "ArrowDown", keyCode: 40 });
    expect(await screen.findAllByText(/Chest pain review — Robert Hayes/)).toHaveLength(2);
    expect(await screen.findByText(/Chest pain review — Margaret Ellis/)).toBeInTheDocument();

    const optionTexts = [...document.querySelectorAll(".ant-select-item-option-content")].map(
      (element) => element.textContent ?? "",
    );
    expect(optionTexts).toHaveLength(3);
    expect(new Set(optionTexts).size).toBe(3);
    expect(optionTexts.every((text) => text.includes("Chest pain review"))).toBe(true);
  });

  it("shows one small line under the heading and the draft picker only on step one", async () => {
    const saved = completeDraft("Kept draft title", "Anna Hayes", "smalline001");
    renderFlow(fakeClient([saved]));

    expect(screen.queryByText("About these cases")).not.toBeInTheDocument();
    expect(screen.getByText(/not validated for grading learners/)).toBeInTheDocument();
    expect(await screen.findByLabelText("Open a saved draft")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/not validated for grading learners/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Open a saved draft")).not.toBeInTheDocument();
  });

  it("hides Remove for a single empty line and shows a quiet text button otherwise", async () => {
    renderFlow(fakeClient());

    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();

    fireEvent.change(screen.getAllByLabelText("Objective")[0] as HTMLElement, {
      target: { value: "Take a focused history" },
    });
    const remove = screen.getByRole("button", { name: "Remove" });
    expect(remove.className).not.toContain("ant-btn-dangerous");

    fireEvent.click(screen.getByRole("button", { name: "Add another objective" }));
    expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2);
  });

  it("lists next steps with advanced-editor links and team items as plain text", async () => {
    const client = fakeClient();
    function DetailTarget() {
      const location = useLocation();
      return (
        <div data-testid="detail-target">
          {`${location.pathname}${location.search}${location.hash}`}
        </div>
      );
    }
    render(
      <MemoryRouter initialEntries={["/authoring/new"]}>
        <Routes>
          <Route path="/authoring/new" element={<NewCaseFlow apiClient={client} />} />
          <Route path="/scenarios/:scenarioId" element={<DetailTarget />} />
        </Routes>
      </MemoryRouter>,
    );
    await completeAllSteps();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    const nextSteps = screen.getByLabelText("Next steps for this case");
    expect(within(nextSteps).getByRole("link", { name: /other people/ })).toBeInTheDocument();
    expect(within(nextSteps).getByRole("link", { name: /what the patient says next/ })).toBeInTheDocument();
    expect(within(nextSteps).getByText("Done by the team later")).toBeInTheDocument();
    const reviewLink = within(nextSteps).getByRole("link", { name: "Send to faculty review" });
    expect(within(nextSteps).getByText(/needs faculty review and approval/)).toBeInTheDocument();
    // U8: the saved view says the order plainly.
    expect(within(nextSteps).getByText("Faculty review.")).toBeInTheDocument();
    expect(within(nextSteps).getByText("The team prepares the patient's appearance and the room.")).toBeInTheDocument();
    expect(within(nextSteps).getByText("Students can use it.")).toBeInTheDocument();
    expect(screen.queryByText(/Still needed before this can run in VR/)).not.toBeInTheDocument();

    const savedId = client.stored()?.scenarioId;
    expect(within(nextSteps).getByRole("link", { name: "Check the recipe" })).toHaveAttribute("href", `/recipe/${savedId}/check`);
    expect(reviewLink).toHaveAttribute("href", `/scenarios/${savedId}?version=1#faculty-review`);
    fireEvent.click(reviewLink);
    expect(await screen.findByTestId("detail-target")).toHaveTextContent(
      `/scenarios/${savedId}?version=1#faculty-review`,
    );
  });

  it("shows no room link for a new draft, only the line that it can be tried after faculty review", async () => {
    const client = fakeClient();
    renderFlow(client, "http://localhost:5173");
    await completeAllSteps();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    expect(screen.queryByRole("link", { name: "Try this case in the room" })).not.toBeInTheDocument();
    expect(screen.getByText("You can try this case in the room after faculty review.")).toBeInTheDocument();
    expect(client.stored()?.status).toBe("draft");
  }, 30_000);

  it("links to the room in the saved view when a reopened approved case is saved unchanged", async () => {
    const loaded = loadedEdCase({
      version: 1,
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
    });
    const client = fakeClient([loaded]);
    client.getExamRoom = async () => ({ enabled: true, wsUrl: "wss://api.example.org/exam-room" });
    renderFlow(client, "https://rooms.example.org/xr/");
    await selectDraftOption(/ED Chest Pain With Nurse/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue(loaded.title);
    });

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByText("Saved")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Try this case in the room" });
    expect(link).toHaveAttribute("href", `https://rooms.example.org/xr/?scenarioId=${loaded.scenarioId}&encounterSync=wss%3A%2F%2Fapi.example.org%2Fexam-room`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(screen.queryByText("You can try this case in the room after faculty review.")).not.toBeInTheDocument();
  }, 30_000);

  it("shows no room link when a reopened approved case is edited into a new draft", async () => {
    const loaded = loadedEdCase({
      version: 1,
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
    });
    const client = fakeClient([loaded]);
    renderFlow(client, "https://rooms.example.org/xr/");
    await selectDraftOption(/ED Chest Pain With Nurse/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue(loaded.title);
    });
    fireEvent.change(screen.getByLabelText("Case title"), {
      target: { value: "ED chest pain, changed draft" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Try this case in the room" })).not.toBeInTheDocument();
    expect(screen.getByText("You can try this case in the room after faculty review.")).toBeInTheDocument();
  }, 30_000);

  it("shows no room link in the saved view when no room address is set", async () => {
    const loaded = loadedEdCase({
      version: 1,
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
    });
    const client = fakeClient([loaded]);
    renderFlow(client);
    await selectDraftOption(/ED Chest Pain With Nurse/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue(loaded.title);
    });

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Try this case in the room" })).not.toBeInTheDocument();
    expect(screen.queryByText(/VITE_/)).not.toBeInTheDocument();
  }, 30_000);

  it("opens the advanced editor from a next-steps link", async () => {
    const client = fakeClient();
    function AdvancedTarget() {
      const location = useLocation();
      const state = location.state as { scenario?: Scenario; section?: string } | null;
      return (
        <div data-testid="advanced-target">
          {state?.scenario?.title ?? "none"}:{state?.section ?? "none"}
        </div>
      );
    }
    render(
      <MemoryRouter initialEntries={["/authoring/new"]}>
        <Routes>
          <Route path="/authoring/new" element={<NewCaseFlow apiClient={client} />} />
          <Route path="/authoring" element={<AdvancedTarget />} />
        </Routes>
      </MemoryRouter>,
    );
    await completeAllSteps();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    const nextSteps = screen.getByLabelText("Next steps for this case");
    const peopleLink = within(nextSteps).getByRole("link", { name: /other people/ });

    fireEvent.click(peopleLink);
    expect(await screen.findByTestId("advanced-target")).toHaveTextContent(
      "62-year-old man with chest pain:actors",
    );
  });

  it("shows the saved-cases error on step one even when no cases loaded", async () => {
    const client = fakeClient();
    (client.listAuthoredScenarios as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("list failed"));
    renderFlow(client);

    expect(await screen.findByText(/saved cases could not be loaded/i)).toBeInTheDocument();
  });

  it("does not let a list request from before a save replace the newer list", async () => {
    const client = fakeClient();
    let resolveEarlyList: (value: unknown) => void = () => undefined;
    const earlyList = new Promise<unknown>((resolve) => {
      resolveEarlyList = resolve;
    });
    let listCalls = 0;
    const realList = client.listAuthoredScenarios;
    client.listAuthoredScenarios = vi.fn(async () => {
      listCalls += 1;
      return listCalls === 1 ? earlyList : realList();
    });
    renderFlow(client);
    await completeAllSteps();

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New case" }));
    expect(await screen.findByLabelText("Open a saved draft")).toBeInTheDocument();

    await act(async () => {
      resolveEarlyList({ scenarios: [] });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByLabelText("Open a saved draft")).toBeInTheDocument();
  });

  it("asks before browser Back leaves with unsaved entries, as links do", async () => {
    window.history.pushState({}, "", "/elsewhere");
    window.history.pushState({}, "", "/authoring/new");
    const client = fakeClient();
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/authoring/new" element={<NewCaseFlow apiClient={client} />} />
          <Route path="/elsewhere" element={<p>Elsewhere page</p>} />
        </Routes>
      </BrowserRouter>,
    );

    fireEvent.change(screen.getByLabelText("Case title"), { target: { value: "Unsaved work" } });
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(await screen.findByText("Leave without saving?")).toBeInTheDocument();
    expect(screen.getByLabelText("Case title")).toHaveValue("Unsaved work");
    fireEvent.click(screen.getByRole("button", { name: "Stay here" }));
    expect(window.location.pathname).toBe("/authoring/new");
    expect(screen.getByLabelText("Case title")).toHaveValue("Unsaved work");

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(await screen.findByText("Leave without saving?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Leave without saving" }));
    expect(await screen.findByText("Elsewhere page")).toBeInTheDocument();
  });

  it("blocks Save when the room is cleared on a reopened case", async () => {
    const saved = completeDraft("Kept draft title", "Anna Hayes", "clearroom1");
    const client = fakeClient([saved]);
    renderFlow(client);

    await selectDraftOption(/Kept draft title/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("Kept draft title");
    });

    const room = screen.getByLabelText("Room");
    const clearIcon = room.closest(".ant-select")?.querySelector(".ant-select-clear");
    expect(clearIcon).not.toBeNull();
    fireEvent.mouseDown(clearIcon as Element);
    fireEvent.click(clearIcon as Element);

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const summary = screen.getByLabelText("Case summary");
    expect(within(summary).getByText("Not chosen yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
    expect(screen.getByLabelText("What is still missing")).toHaveTextContent(/room/i);
  });

  it("says in one plain sentence when a line with automatic scoring is removed (U6c)", async () => {
    const loaded = loadedEdCase({
      reviewRubric: [
        { rubricId: "ecg_row", label: "Request an ECG", requiredTraceTags: ["ecg_request"] },
        { rubricId: "explain_row", label: "Explain the plan", requiredTraceTags: ["explain_plan"] },
      ],
    });
    renderFlow(fakeClient([loaded]));

    await selectDraftOption(/ED Chest Pain With Nurse/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue(loaded.title);
    });
    expect(screen.queryByText(/automatic scoring was removed/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("What does a good performance include?"), {
      target: { value: "Explain the plan\nCheck inhaler technique" },
    });
    expect(screen.getByText("A line with automatic scoring was removed, so its marking tags are gone."))
      .toBeInTheDocument();
  }, 30_000);

  it("uses plain clinical words and no snake_case identifiers anywhere in the flow", async () => {
    renderFlow(fakeClient());
    await fillStep1();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fillStep2();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const text = document.body.textContent ?? "";
    for (const banned of [
      "schema",
      "trace tag",
      "governance",
      "blueprint",
      "promotion",
      "seed",
      "JSON",
      "emotion policy",
      "environmentId",
      "notEvidenceFor",
    ]) {
      expect(text.toLowerCase()).not.toContain(banned.toLowerCase());
    }
    expect(text).not.toMatch(/\b[a-z]+_[a-z]+_[a-z0-9_]+\b/);
  }, 30_000);

  it("writes the clinical details and good performance, lists them in the summary and the saved view, and keeps them out of the learner preview", async () => {
    const client = fakeClient();
    renderFlow(client);
    await fillStep1();

    fireEvent.change(screen.getByLabelText("What does a good performance include?"), {
      target: { value: "Asks about inhaler use and triggers\nRequests peak flow and acts on the result" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fillStep2();
    fireEvent.click(screen.getByRole("button", { name: "Add patient reply" }));
    fireEvent.change(screen.getByLabelText("Learner questions"), {
      target: { value: "When did it start?\nWhen did you notice it?" },
    });
    fireEvent.change(screen.getByLabelText("Patient reply"), { target: { value: "After breakfast." } });
    fireEvent.change(screen.getByLabelText("Caption when no question matches"), {
      target: { value: "Could you rephrase that?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    // The new Clinical details step, after the patient step.
    expect(screen.getByRole("heading", { name: "Clinical details" })).toBeInTheDocument();
    // U6c: the room does not show an authored case's vital signs yet, so the
    // step must not promise otherwise.
    expect(screen.getByText(/Learners do not see these details\./)).toBeInTheDocument();
    expect(screen.queryByText(/ready chart text/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("History"), {
      target: { value: "Wheeze overnight; blue inhaler not helping\nSecond history line" },
    });
    fireEvent.change(screen.getByLabelText("Medicines"), {
      target: { value: "Salbutamol reliever inhaler" },
    });
    fireEvent.change(screen.getByLabelText("Allergies"), {
      target: { value: "Penicillin — rash" },
    });
    fireEvent.change(screen.getByLabelText("Systolic blood pressure (mmHg)"), { target: { value: "138" } });
    fireEvent.change(screen.getByLabelText("Diastolic blood pressure (mmHg)"), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText("Heart rate (bpm)"), { target: { value: "112" } });
    fireEvent.change(screen.getByLabelText("Breathing rate (breaths/min)"), { target: { value: "26" } });
    fireEvent.change(screen.getByLabelText("Temperature (°C)"), { target: { value: "37.8" } });
    fireEvent.change(screen.getByLabelText("Oxygen saturation (%)"), { target: { value: "92" } });
    fireEvent.change(screen.getByLabelText("Examination findings"), {
      target: { value: "Fine crackles at both bases" },
    });
    fireEvent.change(screen.getByLabelText("Test results"), {
      target: { value: "ECG requested — sinus tachycardia" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const summary = screen.getByLabelText("Case summary");
    expect(within(summary).getByText("History")).toBeInTheDocument();
    expect(within(summary).getByText("Wheeze overnight; blue inhaler not helping")).toBeInTheDocument();
    expect(within(summary).getByText("Salbutamol reliever inhaler")).toBeInTheDocument();
    expect(within(summary).getByText("Penicillin — rash")).toBeInTheDocument();
    expect(within(summary).getByText(/138\/84 mmHg/)).toBeInTheDocument();
    expect(within(summary).getByText("Fine crackles at both bases")).toBeInTheDocument();
    expect(within(summary).getByText("ECG requested — sinus tachycardia")).toBeInTheDocument();
    expect(within(summary).getByText("Asks about inhaler use and triggers")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    const sent = (client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Scenario;
    expect(sent.dialogue).toEqual({
      seeds: [{
        actorId: sent.actors.find(actor => actor.role === "patient")?.actorId,
        seedId: expect.any(String), expectedTraceTags: [expect.any(String)],
        utterancePhrases: ["When did it start?", "When did you notice it?"],
        caption: "After breakfast.", safetyExpectation: "responds_from_visible_facts",
      }],
      utteranceFallback: { line: "Could you rephrase that?" },
    });
    expect(sent.clinical?.history).toEqual(["Wheeze overnight; blue inhaler not helping", "Second history line"]);
    expect(sent.clinical?.initialVitals).toEqual({
      systolicMmHg: 138, diastolicMmHg: 84, heartRateBpm: 112, respiratoryRateBpm: 26, temperatureC: 37.8, spo2Percent: 92,
    });
    const manualRows = sent.reviewRubric.filter((row) => row.rubricId.startsWith("good_performance_"));
    expect(manualRows.map((row) => row.label)).toEqual([
      "Asks about inhaler use and triggers",
      "Requests peak flow and acts on the result",
    ]);
    expect(manualRows.every((row) => row.requiredTraceTags.length === 0)).toBe(true);

    // Save view lists the new parts for the author...
    const authorView = screen.getByLabelText("Clinical details and good performance");
    expect(within(authorView).getByText("Wheeze overnight; blue inhaler not helping")).toBeInTheDocument();
    expect(within(authorView).getByText(/138\/84 mmHg/)).toBeInTheDocument();
    // ...and the learner preview carries none of it.
    const learnerPreview = screen.getByLabelText("Learner preview");
    expect(within(learnerPreview).queryByText(/Wheeze overnight/)).not.toBeInTheDocument();
    expect(within(learnerPreview).queryByText(/138\/84/)).not.toBeInTheDocument();
    expect(within(learnerPreview).queryByText(/Asks about inhaler/)).not.toBeInTheDocument();
  }, 30_000);

  it("fills the rest from the case seed, saves a factory-ready phenotype, and keeps the random note out of the learner preview (U9)", async () => {
    const client = fakeClient();
    renderFlow(client);
    await fillStep1();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fillStep2();

    // The author answers one question by hand; the rest stay open.
    await selectAppearanceOption("Sex", /^Female$/);
    fireEvent.click(screen.getByRole("button", { name: "Choose the rest for me" }));

    // The filled answers are visible before saving, including the random note.
    expect(screen.getByLabelText("Sex").closest(".ant-select")).toHaveTextContent("Female");
    expect(screen.getByLabelText("Build").closest(".ant-select")).not.toHaveTextContent("Not described yet");
    expect(
      screen.getByText(
        "Chosen at random: skin tone, build, hair colour, hair style, height, clothes. You can change them.",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const summary = screen.getByLabelText("Case summary");
    expect(within(summary).getByText(/What the patient looks like/)).toBeInTheDocument();
    expect(within(summary).getByText(/Skin tone: .*warm/)).toBeInTheDocument();
    expect(within(summary).getByText(/Height: \d+ cm/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    const sent = (client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Scenario;
    const phenotype = sent.actors.find((actor) => actor.role === "patient")?.phenotype as unknown as Record<
      string,
      unknown
    >;
    expect(phenotype["gender_presentation"]).toBe("adult_female");
    expect(["warm_light", "warm_medium", "medium_warm", "deep_warm"]).toContain(phenotype["skin_tone"]);
    expect(phenotype["skin_tone_selection_seed"]).toBe(sent.scenarioId);
    expect(phenotype["skin_tone_selection_note"]).toBe("chosen at random");
    expect(phenotype["height_cm"]).toBeGreaterThan(0);
    expect(phenotype["clothing_style"]).toBeTruthy();
    expect(phenotype["age"]).toBe(62);

    const authorView = screen.getByLabelText("What the patient looks like");
    expect(within(authorView).getByText(/Sex: Female/)).toBeInTheDocument();
    expect(within(authorView).getByText(/Skin tone was chosen at random\./)).toBeInTheDocument();

    const nextSteps = screen.getByLabelText("Next steps for this case");
    expect(
      within(nextSteps).getByText("The patient's appearance is described; the team still has to build it"),
    ).toBeInTheDocument();

    const learnerPreview = screen.getByLabelText("Learner preview");
    expect(within(learnerPreview).queryByText(/chosen at random/)).not.toBeInTheDocument();
  }, 60_000);

  it("changing the age across the border clears answers that no longer fit, both ways (U9b)", async () => {
    renderFlow(fakeClient());
    await fillStep1();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fillStep2();

    await selectAppearanceOption("Sex", /^Female$/);
    await selectAppearanceOption("Build", /^Average$/);
    await selectAppearanceOption("Clothes", /hospital gown/);
    await selectAppearanceOption("Hair style", /^High ponytail$/);
    await selectAppearanceOption("Skin tone", /^Medium warm$/);
    fireEvent.change(screen.getByLabelText("Height"), { target: { value: "168" } });
    expect(screen.queryByText("Some answers were cleared because the age changed.")).not.toBeInTheDocument();

    // 62 -> 8: sex and build plain answers stay; clothes, height, skin tone
    // and the adult high ponytail no longer fit a child and are cleared.
    // Retyping passes through "6": nothing is cleared until the field is left.
    fireEvent.change(screen.getByLabelText("Age"), { target: { value: "6" } });
    fireEvent.change(screen.getByLabelText("Age"), { target: { value: "61" } });
    fireEvent.blur(screen.getByLabelText("Age"));
    expect(screen.queryByText("Some answers were cleared because the age changed.")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Height")).toHaveValue("168");
    expect(screen.getByLabelText("Clothes").closest(".ant-select")).toHaveTextContent("hospital gown");

    fireEvent.change(screen.getByLabelText("Age"), { target: { value: "8" } });
    fireEvent.blur(screen.getByLabelText("Age"));
    expect(screen.getByText("Some answers were cleared because the age changed.")).toBeInTheDocument();
    expect(screen.getByLabelText("Sex").closest(".ant-select")).toHaveTextContent("Female");
    expect(screen.getByLabelText("Build").closest(".ant-select")).toHaveTextContent("Average");
    expect(screen.getByLabelText("Clothes").closest(".ant-select")).not.toHaveTextContent("hospital gown");
    expect(screen.getByLabelText("Height")).toHaveValue("");

    // Child answers entered at 8, then 8 -> 62 clears the child-only ones.
    fireEvent.change(screen.getByLabelText("Height"), { target: { value: "125" } });
    await selectAppearanceOption("Clothes", /exam t-shirt/);
    fireEvent.change(screen.getByLabelText("Age"), { target: { value: "62" } });
    fireEvent.blur(screen.getByLabelText("Age"));
    expect(screen.getByText("Some answers were cleared because the age changed.")).toBeInTheDocument();
    expect(screen.getByLabelText("Sex").closest(".ant-select")).toHaveTextContent("Female");
    expect(screen.getByLabelText("Height")).toHaveValue("");
    expect(screen.getByLabelText("Clothes").closest(".ant-select")).not.toHaveTextContent("exam t-shirt");

    // A height that cannot be saved for this age says so instead of vanishing.
    fireEvent.change(screen.getByLabelText("Height"), { target: { value: "125" } });
    expect(screen.getByText("This height does not fit the age, so it will not be saved.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Height"), { target: { value: "170" } });
    expect(screen.queryByText(/does not fit the age/)).not.toBeInTheDocument();
  }, 60_000);

  it("remembers every field the button picked this session, and a hand change leaves the list (U9b)", async () => {
    const client = fakeClient();
    renderFlow(client);
    await fillStep1();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fillStep2();
    await selectAppearanceOption("Sex", /^Female$/);
    fireEvent.click(screen.getByRole("button", { name: "Choose the rest for me" }));

    // Sex was hand-picked, so the button picked the other six fields.
    const line = screen.getByText(/Chosen at random:.*You can change them\./);
    expect(line).toHaveTextContent(
      "Chosen at random: skin tone, build, hair colour, hair style, height, clothes. You can change them.",
    );

    // Changing build by hand (clearing it) removes build (only) from the list.
    const buildSelect = screen.getByLabelText("Build").closest(".ant-select");
    const buildClear = buildSelect?.querySelector(".ant-select-clear");
    expect(buildClear).not.toBeNull();
    fireEvent.mouseDown(buildClear as Element);
    fireEvent.click(buildClear as Element);
    expect(screen.getByText(/Chosen at random:/)).toHaveTextContent(
      "Chosen at random: skin tone, hair colour, hair style, height, clothes. You can change them.",
    );

    // Clearing the skin tone removes it from the list and from the save.
    const skinSelect = screen.getByLabelText("Skin tone").closest(".ant-select");
    const clearIcon = skinSelect?.querySelector(".ant-select-clear");
    expect(clearIcon).not.toBeNull();
    fireEvent.mouseDown(clearIcon as Element);
    fireEvent.click(clearIcon as Element);
    expect(screen.getByText(/Chosen at random:/)).toHaveTextContent(
      "Chosen at random: hair colour, hair style, height, clothes. You can change them.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    const sent = (client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Scenario;
    const phenotype = sent.actors.find((actor) => actor.role === "patient")?.phenotype as unknown as Record<
      string,
      unknown
    >;
    expect(phenotype["skin_tone"]).toBeUndefined();
    expect(phenotype["skin_tone_selection_seed"]).toBeUndefined();
    expect(phenotype["skin_tone_selection_note"]).toBeUndefined();
  }, 60_000);

  it("after reload only the stored skin-tone random record is said (U9b)", async () => {
    const loaded = buildNewCaseScenario(
      {
        title: "Random skin draft",
        clinicalObjectives: ["Review the follow-up"],
        environmentId: "ed_exam_bay_v1",
        patientName: "Anna Hayes",
        age: 40,
        openingSentence: "I wanted to check how it is going.",
        appearance: {
          sex: "female",
          build: "average",
          skinTone: "warm_medium",
          hairColor: "black",
          hairStyle: "toigo_blunt_bob",
          heightCm: 168,
          clothes: "gown",
          skinToneChosenAtRandom: true,
        },
      },
      { scenarioId: "random_skin_draft_v1" },
    );
    renderFlow(fakeClient([loaded]));

    await selectDraftOption(/Random skin draft/);
    await waitFor(() => {
      expect(screen.getByLabelText("Case title")).toHaveValue("Random skin draft");
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      screen.getByText("Chosen at random: skin tone. You can change them."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Chosen at random: skin tone, build/)).not.toBeInTheDocument();
  }, 60_000);

  // U9b item 6: the patient's name is in the form when the button is clicked
  // (passed into the choosing function through the form) and changes nothing.
  it("the name in the form does not change what Choose the rest for me picks (U9b)", async () => {
    const filledAnswersForName = async (patientName: string) => {
      const loaded = buildNewCaseScenario(
        {
          title: "Seeded choice name check",
          clinicalObjectives: ["Review the follow-up"],
          environmentId: "ed_exam_bay_v1",
          patientName,
          age: 40,
          openingSentence: "I wanted to check how it is going.",
        },
        { scenarioId: "seed_name_case_v1" },
      );
      render(
        <MemoryRouter initialEntries={["/authoring/new"]}>
          <NewCaseFlow apiClient={fakeClient()} initialScenario={loaded} />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(screen.getByLabelText("Patient name")).toHaveValue(patientName);
      fireEvent.click(screen.getByRole("button", { name: "Choose the rest for me" }));
      const selectText = (label: string) =>
        screen.getByLabelText(label).closest(".ant-select")?.textContent ?? "";
      const picked = {
        sex: selectText("Sex"),
        build: selectText("Build"),
        skinTone: selectText("Skin tone"),
        hairColour: selectText("Hair colour"),
        hairStyle: selectText("Hair style"),
        height: (screen.getByLabelText("Height") as HTMLInputElement).value,
        clothes: selectText("Clothes"),
      };
      cleanup();
      return picked;
    };

    const robert = await filledAnswersForName("Robert Hayes");
    const aisha = await filledAnswersForName("Aisha Khan");
    expect(aisha).toEqual(robert);
    expect(robert.build).not.toBe("Not described yet");
    expect(robert.height).not.toBe("");
  }, 60_000);

  it("saving with appearance left open still works and names what is missing (U9)", async () => {
    const client = fakeClient();
    renderFlow(client);
    await completeAllSteps();

    const summary = screen.getByLabelText("Case summary");
    expect(within(summary).getByText(/Skin tone: Not described yet/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();

    const nextSteps = screen.getByLabelText("Next steps for this case");
    expect(within(nextSteps).getByText(/still needs to be described: missing/)).toBeInTheDocument();
    expect(within(nextSteps).getByText(/a height/)).toBeInTheDocument();
    expect(within(nextSteps).getByText(/the patient's sex/)).toBeInTheDocument();
    expect(within(nextSteps).getByText(/clothes/)).toBeInTheDocument();
  }, 60_000);

  it("shows Not written yet for empty clinical parts in the summary and the saved view, and still saves", async () => {
    const client = fakeClient();
    renderFlow(client);
    await completeAllSteps();

    const summary = screen.getByLabelText("Case summary");
    expect(within(summary).getAllByText("Not written yet").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    const authorView = screen.getByLabelText("Clinical details and good performance");
    expect(within(authorView).getAllByText("Not written yet").length).toBeGreaterThan(0);
    const sent = (client.saveAuthoredScenario as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Scenario;
    expect(sent.clinical).toBeUndefined();
  }, 30_000);
});
