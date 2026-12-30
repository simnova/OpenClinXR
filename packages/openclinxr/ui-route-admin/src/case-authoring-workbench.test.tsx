import "@testing-library/jest-dom/vitest";
import { assertSafeClaimLanguage } from "@openclinxr/domain/claim-language";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import { validateScenario } from "@openclinxr/shared-schemas";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Form } from "antd";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ActorPhenotypeFields } from "@ui-route-admin-lib/authoring";
import {
  exportScenarioJson,
  mergeFormValuesIntoScenario,
  parseScenarioJson,
  type ScenarioFormValues,
  scenarioToFormValues,
} from "@openclinxr/case-authoring";
import { CaseAuthoringWorkbench } from "@openclinxr/ui-route-admin/case-authoring-workbench";

function PhenotypeExportHarness() {
  const initialValues = scenarioToFormValues(edChestPainScenario);
  const [exportJson, setExportJson] = useState(() => exportScenarioJson(edChestPainScenario));

  return (
    <>
      <Form<ScenarioFormValues>
        initialValues={initialValues}
        onValuesChange={(_changedValues, values) => {
          const completeValues: ScenarioFormValues = {
            ...initialValues,
            actors: initialValues.actors.map((actor, index) => ({
              ...actor,
              ...values.actors?.[index],
              phenotype: {
                ...actor.phenotype,
                ...values.actors?.[index]?.phenotype,
              },
            })),
          };
          setExportJson(
            exportScenarioJson(mergeFormValuesIntoScenario(edChestPainScenario, completeValues)),
          );
        }}
      >
        <Form.List name="actors">{() => <ActorPhenotypeFields fieldName={0} />}</Form.List>
      </Form>
      <textarea aria-label="Exported scenario JSON" readOnly value={exportJson} />
    </>
  );
}

describe("CaseAuthoringWorkbench", () => {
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

  it("renders the authoring surface with a safe claim boundary and empty-draft validity", () => {
    render(<CaseAuthoringWorkbench />);

    expect(screen.getByRole("heading", { name: "Encounter Case Authoring" })).toBeInTheDocument();
    expect(screen.getByLabelText("Authoring claim boundary")).toHaveTextContent("clinical_validity");
    expect(screen.getByLabelText("Authoring claim boundary")).toHaveTextContent("learner_readiness");
    expect(screen.getByLabelText("Case validation status")).toHaveTextContent("valid against ScenarioSchema");

    const region = screen.getByLabelText("Encounter case authoring");
    expect(assertSafeClaimLanguage(region.textContent ?? "")).toBe(region.textContent ?? "");
  });

  it("CH1: a breaking child case shows its child-safety problems in the validation list", () => {
    render(<CaseAuthoringWorkbench initialScenario={pediatricAsthmaScenario} />);

    const list = screen.getByLabelText("Validation errors");
    expect(list).toHaveTextContent("[CH1.R3]");
    expect(list).toHaveTextContent("[CH1.R8]");
    expect(list).toHaveTextContent("Fix:");
  });

  it("focuses the requested section when opened from the guided flow", async () => {
    render(<CaseAuthoringWorkbench initialScenario={edChestPainScenario} initialSection="equipment" />);

    const section = document.getElementById("authoring-section-equipment");
    expect(section).not.toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(section);
    });
  });

  it("opens with a fresh identity in each session, never the shared placeholder", () => {
    render(<CaseAuthoringWorkbench />);
    const firstId = screen.getByLabelText<HTMLInputElement>("Scenario ID").value;
    cleanup();

    render(<CaseAuthoringWorkbench />);
    const secondId = screen.getByLabelText<HTMLInputElement>("Scenario ID").value;

    expect(firstId).not.toBe("new_case_v1");
    expect(secondId).not.toBe("new_case_v1");
    expect(secondId).not.toBe(firstId);
  });

  it("exports the initial case as scenario-bank-shaped JSON that re-validates", () => {
    render(<CaseAuthoringWorkbench initialScenario={edChestPainScenario} />);

    const exportField = screen.getByLabelText<HTMLTextAreaElement>("Exported scenario JSON");
    const parsed = parseScenarioJson(exportField.value);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.scenario.scenarioId).toBe("ed_chest_pain_priority_v1");
      expect(validateScenario(parsed.scenario)).toEqual({ ok: true });
    }
  });

  it("edits the title and reflects it in the exported JSON", () => {
    render(<CaseAuthoringWorkbench initialScenario={edChestPainScenario} />);

    const titleInput = screen.getByLabelText<HTMLInputElement>("Case title");
    fireEvent.change(titleInput, { target: { value: "Edited Title In UI" } });

    const exportField = screen.getByLabelText<HTMLTextAreaElement>("Exported scenario JSON");
    const parsed = parseScenarioJson(exportField.value);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.scenario.title).toBe("Edited Title In UI");
      expect(validateScenario(parsed.scenario)).toEqual({ ok: true });
    }
  });

  it("keeps form edits intact and shows a readable error when server save fails", async () => {
    let shouldFail = true;
    const saveAuthoredScenario = vi.fn(async () => {
      if (shouldFail) {
        throw new Error("OpenClinXR admin API request failed: POST /admin/authored-scenarios 500 unknown_error");
      }
      return {};
    });
    render(
      <CaseAuthoringWorkbench
        apiClient={{
          saveAuthoredScenario,
          listAuthoredScenarios: async () => ({ scenarios: [] }),
          getAuthoredScenario: async () => ({ scenario: undefined }),
        }}
      />,
    );

    const titleInput = screen.getByLabelText<HTMLInputElement>("Case title");
    fireEvent.change(titleInput, { target: { value: "Unsaved Proof Title" } });
    fireEvent.click(screen.getByRole("button", { name: "Save to server" }));

    expect(await screen.findByText(/admin API request failed/)).toBeInTheDocument();
    // The error lives on the page itself (inside the workbench section), not
    // only in a transient toast, and stays until the next save attempt.
    expect(
      within(screen.getByLabelText("Encounter case authoring")).getByText(/admin API request failed/),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(saveAuthoredScenario).toHaveBeenCalledTimes(1);
    });
    expect(titleInput).toHaveValue("Unsaved Proof Title");

    shouldFail = false;
    // After one loading cycle the button's accessible name gains an icon
    // prefix, so target the visible label for the second save.
    fireEvent.click(await screen.findByText("Save to server"));
    await waitFor(() => {
      expect(saveAuthoredScenario).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(/admin API request failed/)).not.toBeInTheDocument();
    });
    const exportField = screen.getByLabelText<HTMLTextAreaElement>("Exported scenario JSON");
    expect(exportField.value).toContain("Unsaved Proof Title");

    // The confirmation belongs to this page: one that outlives it renders into the next page.
    expect(await screen.findByText(/^Saved .* to server$/)).toBeInTheDocument();
    cleanup();
    expect(screen.queryByText(/^Saved .* to server$/)).not.toBeInTheDocument();
  });

  it("surfaces authored touch-response trace tags for review", () => {
    render(<CaseAuthoringWorkbench initialScenario={edChestPainScenario} />);
    const tagRegion = screen.getByLabelText("Touch response trace tags");
    expect(within(tagRegion).getByText("clinical_touch_guard_rlq")).toBeInTheDocument();
  });

  it("adds an equipment name to the string list and reflects it in the exported JSON", async () => {
    render(<CaseAuthoringWorkbench initialScenario={edChestPainScenario} />);

    // The tags-mode Select is the equipment list; type a name and press Enter to add.
    const equipmentInput = screen.getByRole("combobox", { name: /equipment/i }) as HTMLInputElement;
    fireEvent.change(equipmentInput, { target: { value: "cardiac monitor" } });
    fireEvent.keyDown(equipmentInput, { key: "Enter", code: "Enter", keyCode: 13 });

    const exportField = screen.getByLabelText<HTMLTextAreaElement>("Exported scenario JSON");
    const parsed = parseScenarioJson(exportField.value);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.scenario.equipment).toContain("cardiac monitor");
      expect(validateScenario(parsed.scenario)).toEqual({ ok: true });
    }
  });

  /**
   * PLANTED CONTRACT (#69) — a case author picks a room and is never shown one.
   *
   * THE SINGLE `it.fails` BELOW FLIPS. Every other test in this file is LIVE and must keep passing.
   * This comment is THE RECORD, not scratch — flip it, append a `## FIXED (#69)` note, and leave the
   * measurement intact.
   *
   * MEASURED: `grep -n "environment" apps/ui-admin/src/case-authoring-workbench.tsx` returns NOTHING.
   * The workbench edits a scenario whose `environment.environmentId` is a required schema field
   * (`shared-schemas/src/schemas.ts:218`) and never surfaces it, so an author choosing
   * `behavioral_health_private_room_v1` over `oncology_consult_room_v1` is choosing between two
   * strings.
   *
   * #44 made that field real: it now resolves to a shell descriptor
   * (`asset-registry/src/environment-descriptors.ts`) that drives both the runtime room and the
   * factory's spatial-zone plan. Fourteen shipped environments have their own dimensions and floor
   * colour. None of that reaches the person authoring the case.
   *
   * WHAT THIS IS NOT: a 3D preview. Rendering the room in the admin app is a much larger slice and is
   * NOT what this contract asks for. Shell FACTS — which room, how big, what it looks like in
   * summary — are enough for an author to tell two settings apart, and they are what the descriptor
   * already carries.
   *
   * THE CONTRACT PULLS BOTH WAYS. It requires the ED bay's real dimensions to appear for the ED
   * scenario, so a hardcoded panel fails; and it requires them to CHANGE when the environment does,
   * so a static "Environment: <id>" label fails too. Together they require the descriptor to be read.
   *
   * SIGNATURE IS THE IMPLEMENTER'S CHOICE — where the panel lives, what it is labelled, and whether
   * it reads the descriptor directly or through a helper. What must not change: the author sees
   * facts about the room, and the facts follow the environment.
   *
   * SCOPE: the authoring surface. The runtime capture half of #69 is contracted separately in
   * `packages/openclinxr/stations/staging-evidence/src/staging/ui-xr-environment-room-capture.test.ts`; both are required and neither
   * closes the issue alone.
   *
   * ## FIXED (#69)
   * - `CaseAuthoringWorkbench` renders an "Encounter environment" panel (aria-label) driven by
   *   `baseDraft.environment.environmentId` + `ENVIRONMENT_SHELL_DESCRIPTORS` (displayName, width,
   *   depth, height, floor colour). Facts change when the loaded case's environmentId changes.
   * - Not a 3D preview. Measured absence (`grep environment` was empty) is the pre-fix record above.
   */
  it("the authoring workbench shows which room the selected environment is", async () => {
    const { ENVIRONMENT_SHELL_DESCRIPTORS } = await import("@openclinxr/asset-registry");
    const descriptors = ENVIRONMENT_SHELL_DESCRIPTORS as Record<string, { roomDepthMeters: number; roomWidthMeters: number }>;

    expect(edChestPainScenario.environment, "ED fixture must carry environment").toBeDefined();
    const edEnvironment = edChestPainScenario.environment!;
    const edEnvironmentId = edEnvironment.environmentId;
    const edShell = descriptors[edEnvironmentId];
    expect(edShell, `no descriptor for ${edEnvironmentId} — fixture drifted`).toBeDefined();

    render(<CaseAuthoringWorkbench initialScenario={edChestPainScenario} />);

    const panel = await screen.findByLabelText("Encounter environment");
    // The id alone is not "showing which room it is" — the author must see something about the space.
    expect(within(panel).getByText(new RegExp(edEnvironmentId, "i"))).toBeInTheDocument();
    expect(
      within(panel).getByText(new RegExp(String(edShell!.roomWidthMeters))),
      "the author must see the room's real dimensions, not a hardcoded blurb",
    ).toBeInTheDocument();

    // And it must follow the environment, or a static panel about the ED bay passes the above.
    cleanup();
    const homeVisit = {
      ...edChestPainScenario,
      environment: { ...edEnvironment, environmentId: "telehealth_home_visit_v1" },
    };
    const homeShell = descriptors["telehealth_home_visit_v1"];
    expect(homeShell).toBeDefined();

    render(<CaseAuthoringWorkbench initialScenario={homeVisit as typeof edChestPainScenario} />);
    const homePanel = await screen.findByLabelText("Encounter environment");
    expect(within(homePanel).getByText(/telehealth_home_visit_v1/i)).toBeInTheDocument();
    expect(within(homePanel).getByText(new RegExp(String(homeShell!.roomWidthMeters)))).toBeInTheDocument();
  });

  it("captures phenotype fields (garmentLayers, eye_color, clothing_style) into the exported JSON", async () => {
    render(<PhenotypeExportHarness />);

    // Change eye color to another known authored value.
    fireEvent.mouseDown(screen.getByLabelText("Phenotype eye color"));
    const greenOption = (await screen.findAllByRole("option")).find((option) => option.textContent === "green");
    expect(greenOption).toBeDefined();
    fireEvent.click(greenOption as HTMLElement);

    // Change clothing style.
    fireEvent.mouseDown(screen.getByLabelText("Phenotype clothing style"));
    const scrubsOption = (await screen.findAllByRole("option")).find(
      (option) => option.textContent === "teal_clinical_scrubs_with_name_badge",
    );
    expect(scrubsOption).toBeDefined();
    fireEvent.click(scrubsOption as HTMLElement);

    // Add a garment layer tag from the known vocabulary.
    fireEvent.mouseDown(screen.getByLabelText("Phenotype garment layers"));
    const scrubShirtOption = (await screen.findAllByRole("option")).find((option) => option.textContent === "scrub_shirt");
    expect(scrubShirtOption).toBeDefined();
    fireEvent.click(scrubShirtOption as HTMLElement);

    // The exported JSON carries the phenotype edits through the form.
    const exportField = screen.getByLabelText<HTMLTextAreaElement>("Exported scenario JSON");
    const parsed = parseScenarioJson(exportField.value);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const patient = parsed.scenario.actors.find((actor) => actor.actorId === "patient_robert_hayes_v1");
      expect(patient?.phenotype?.eye_color).toBe("green");
      expect(patient?.phenotype?.clothing_style).toBe("teal_clinical_scrubs_with_name_badge");
      expect(patient?.phenotype?.garmentLayers).toContain("hospital_gown");
      expect(patient?.phenotype?.garmentLayers).toContain("scrub_shirt");
      expect(validateScenario(parsed.scenario)).toEqual({ ok: true });
    }
  }, 60_000);

});
