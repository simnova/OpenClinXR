import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocation } from "react-router";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CaseAuthoringWorkbench } from "./case-authoring-workbench.js";
import type { CaseAuthoringApiClient } from "./case-authoring-workbench.js";
import { buildNewCaseScenario } from "./new-case-model.js";
import { NewCaseFlow } from "./new-case-flow.js";

const HIDDEN_MARKER = "CANARY-HIDDEN-FACT-47Q";

function fakeClient(initialScenario?: ReturnType<typeof buildNewCaseScenario>): CaseAuthoringApiClient & {
  stored: () => ReturnType<typeof buildNewCaseScenario> | undefined;
} {
  let stored = initialScenario;
  return {
    stored: () => stored,
    saveAuthoredScenario: vi.fn(async (scenario: ReturnType<typeof buildNewCaseScenario>) => {
      stored = scenario;
      return { saved: true };
    }),
    listAuthoredScenarios: vi.fn(async () => ({
      scenarios: stored ? [{ scenarioId: stored.scenarioId, version: stored.version, title: stored.title }] : [],
    })),
    getAuthoredScenario: vi.fn(async () => ({ scenario: stored })),
  };
}

function renderFlow(client: CaseAuthoringApiClient) {
  return render(
    <MemoryRouter initialEntries={["/authoring/new"]}>
      <NewCaseFlow apiClient={client} />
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

    const stillNeeded = screen.getByLabelText("Still needed before this can run in VR");
    expect(within(stillNeeded).getByText(/draft/i)).toBeInTheDocument();
  }, 30_000);

  it("opens the advanced editor from Edit details with every value kept", async () => {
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

    fireEvent.click(screen.getByRole("link", { name: "Edit details" }));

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

    const draftPicker = await screen.findByLabelText("Open a saved draft");
    fireEvent.mouseDown(draftPicker.closest(".ant-select-selector") ?? draftPicker);
    fireEvent.focus(draftPicker);
    fireEvent.keyDown(draftPicker, { key: "ArrowDown", code: "ArrowDown", keyCode: 40 });
    const optionText = await screen.findByText("Kept draft title");
    fireEvent.click(optionText.closest(".ant-select-item-option") ?? optionText);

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
});
