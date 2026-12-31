import "@testing-library/jest-dom/vitest";
import { assertSafeClaimLanguage } from "@openclinxr/domain/claim-language";
import type { FacultyCompileLockClient } from "@openclinxr/ui-route-admin/faculty-compile-lock-types";
import type { AdminControlPlaneClient } from "@openclinxr/ui-route-shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AdminApp } from "./app.js";

// The exam forms page is so large that every search by role or label takes up to
// a second on a CI runner; these find the same single element at once.
const labelled = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>("[aria-label]")].filter((element) => element.getAttribute("aria-label") === name);
  expect(found, `elements labelled "${name}"`).toHaveLength(1);
  return found[0] as HTMLElement;
};
const headingNamed = (name: string) => screen.getByText(name, { selector: "h1, h2, h3, h4, h5, h6" });
const buttonNamed = (name: string) => screen.getByText(name, { selector: "button, button *" }).closest("button") as HTMLButtonElement;

describe("AdminApp", () => {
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

  it("renders the scenario governance workbench routes and GraphQL contract status", () => {
    render(<AdminApp />);

    expect(screen.getByRole("heading", { name: "OpenClinXR Admin" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Scenario Bank" })).toHaveAttribute("href", "/scenarios");
    expect(screen.getByRole("link", { name: "Review Replay" })).toHaveAttribute("href", "/reviews");
    expect(screen.getByRole("link", { name: "Exam Forms" })).toHaveAttribute("href", "/exam-forms");
    expect(screen.getByText("GraphQL Codegen")).toBeInTheDocument();
    expect(screen.getByText("Apollo Client")).toBeInTheDocument();
    expect(screen.getByText("ProComponents v3")).toBeInTheDocument();
    expect(screen.getByText("Clinical, psychometric, legal, and simulation QA gates")).toBeInTheDocument();
  });

  it("renders seed exam readiness on the exam forms route", async () => {
    const client = fakeControlPlaneClient();
    const getScenarioBankEnvironmentWorkOrderQueue = vi.fn(client.getScenarioBankEnvironmentWorkOrderQueue);
    client.getScenarioBankEnvironmentWorkOrderQueue = getScenarioBankEnvironmentWorkOrderQueue;
    const getScenarioBankSceneGenerationPipelineQueue = vi.fn(client.getScenarioBankSceneGenerationPipelineQueue);
    client.getScenarioBankSceneGenerationPipelineQueue = getScenarioBankSceneGenerationPipelineQueue;
    const listScenarioSceneGenerationRequests = vi.fn(client.listScenarioSceneGenerationRequests);
    client.listScenarioSceneGenerationRequests = listScenarioSceneGenerationRequests;
    const getRuntimeSelectionReviewPacket = vi.fn(client.getRuntimeSelectionReviewPacket);
    client.getRuntimeSelectionReviewPacket = getRuntimeSelectionReviewPacket;
    const submitRuntimeVisualEvidenceAttachment = vi.fn(client.submitRuntimeVisualEvidenceAttachment);
    client.submitRuntimeVisualEvidenceAttachment = submitRuntimeVisualEvidenceAttachment;
    const getDynamicEncounterFactoryPlanning = vi.fn(client.getDynamicEncounterFactoryPlanning);
    client.getDynamicEncounterFactoryPlanning = getDynamicEncounterFactoryPlanning;
    const createScenarioSceneGenerationRequest = vi.fn(client.createScenarioSceneGenerationRequest);
    client.createScenarioSceneGenerationRequest = createScenarioSceneGenerationRequest;
    const submitScenarioSceneGenerationRequestReview = vi.fn(client.submitScenarioSceneGenerationRequestReview);
    client.submitScenarioSceneGenerationRequestReview = submitScenarioSceneGenerationRequestReview;
    const getScenarioSceneGenerationRequestPublicationReadiness = vi.fn(client.getScenarioSceneGenerationRequestPublicationReadiness);
    client.getScenarioSceneGenerationRequestPublicationReadiness = getScenarioSceneGenerationRequestPublicationReadiness;

    render(<AdminApp initialPath="/exam-forms" controlPlaneClient={client} />);

    expect(await screen.findByText("12 stations")).toBeInTheDocument();
    expect(headingNamed("Seed Exam Readiness")).toBeInTheDocument();
    expect(screen.getByText("1 activation ready")).toBeInTheDocument();
    expect(screen.getByText("11 blocked drafts")).toBeInTheDocument();
    expect(screen.getByText("5h 12m total")).toBeInTheDocument();
    expect(screen.getByText("Breaks after stations 3, 6, 9")).toBeInTheDocument();
    expect(screen.getByText("12 dev-ready scenes")).toBeInTheDocument();
    expect(screen.getByText("0 production-ready scenes")).toBeInTheDocument();
    expect(screen.getAllByText("Learner launch blocked").length).toBeGreaterThan(0);
    expect(screen.getByText("10 draft, 1 governance blocked")).toBeInTheDocument();
    expect(getRuntimeSelectionReviewPacket).toHaveBeenCalledOnce();
    expect(getDynamicEncounterFactoryPlanning).toHaveBeenCalledOnce();
    expect(headingNamed("Dynamic Encounter Factory Planning")).toBeInTheDocument();
    expect(labelled("Dynamic encounter factory planning")).toHaveTextContent("review_gated_factory_metadata_only");
    expect(labelled("Dynamic encounter factory planning metrics")).toHaveTextContent("provider false; runtime false; Quest false");
    expect(labelled("Dynamic encounter factory candidate summaries")).toHaveTextContent("ed_chest_pain_priority_v1");
    expect(labelled("Dynamic encounter factory candidate summaries")).toHaveTextContent("humanoid behavior contract actors 3; locomotion 3; expression 3; gaze 3; lip-sync 3; interactivity 3; emotion states 9; viseme mapping true; case_definition_humanoid_performance_metadata_only");
    expect(labelled("Operator review readiness metrics")).toHaveTextContent("not_ready_for_operator_review");
    expect(labelled("Operator review required actions")).toHaveTextContent("materialize_or_attach_generated_assets_before_guarded_runtime_wiring");
    expect(headingNamed("Seed Exam Readiness Boundary")).toBeInTheDocument();
    expect(labelled("Seed exam readiness boundary")).toHaveTextContent("Development placeholder scenes support local review only");
    expect(labelled("Seed exam readiness boundary")).toHaveTextContent("Runtime and provider readiness are not attached to this seed exam launch gate");
    expect(screen.getByText("Provider gate source: capability-routing-matrix; local-development deterministic replay is ready and live provider readiness is not ready.")).toBeInTheDocument();
    expect(screen.getByText("Runtime protocol posture: bun-hono primary with node-hono fallback; WebSocket is contract_ready until api_bun_websocket_runtime_not_verified clears.")).toBeInTheDocument();
    expect(screen.getByText("Realtime voice posture: websocket-media selected, Python proxy not_configured, cloud APIs used: no.")).toBeInTheDocument();
    expect(screen.getByText("12 development placeholder scenes")).toBeInTheDocument();
    expect(screen.getByText("12 production-blocked scenes")).toBeInTheDocument();
    expect(screen.getByText("11 station queue blockers")).toBeInTheDocument();
    expect(screen.getByText("1 deterministic replay profiles")).toBeInTheDocument();
    expect(screen.getByText("0 live-provider profiles ready")).toBeInTheDocument();
    expect(screen.getByText("2 runtime-ready protocols")).toBeInTheDocument();
    expect(screen.getByText("1 evidence-gated media lanes")).toBeInTheDocument();
    expect(headingNamed("Runtime Selection Review Packet")).toBeInTheDocument();
    expect(labelled("Runtime selection review packet")).toHaveTextContent("Provider-disabled review bundle");
    expect(labelled("Runtime selection review packet")).toHaveTextContent("read-only guarded runtime handoff");
    expect(labelled("Runtime selection review packet")).toHaveTextContent("runtime_selection_review_packet_not_runtime_execution");
    expect(labelled("Runtime selection reviewer checklist")).toHaveTextContent("confirm_selector_guard_remains_disabled");
    expect(labelled("Publication materialization metrics")).toHaveTextContent("materialized 0/8");
    expect(labelled("Publication materialization metrics")).toHaveTextContent("humanoids patient, family, nurse");
    expect(labelled("Publication materialization metrics")).toHaveTextContent("humanoid-realism-gate, runtime-realism-evidence-check, visual-qa-evidence-check");
    expect(labelled("Publication realism evidence trace")).toHaveTextContent("encounter-publication-realism://scenario/request/humanoid-realism-gate/3-actors");
    expect(labelled("Publication materialization blockers")).toHaveTextContent("humanoid_realism_requirement_actor_missing:family");
    expect(labelled("Prepare local XR handoff metrics")).toHaveTextContent("actor/equipment materialization evidence required");
    expect(labelled("Actor equipment materialization metrics")).toHaveTextContent("runtime selection blocked: true");
    expect(labelled("Actor equipment materialization metrics")).toHaveTextContent("shared_neutral_humanoid_reuse_blocks_actor_specific_asset_readiness");
    expect(labelled("Actor equipment materialization metrics")).toHaveTextContent("generic_equipment_reuse_blocks_equipment_specific_asset_readiness");
    expect(labelled("Actor equipment materialization caveats")).toHaveTextContent("attach_actor_specific_humanoid_materialization_evidence");
    expect(labelled("Actor equipment materialization caveats")).toHaveTextContent("attach_equipment_specific_materialization_evidence");
    expect(labelled("Worker materialization input review decision metrics")).toHaveTextContent("2 materialization input decisions");
    expect(labelled("Worker materialization input review decision metrics")).toHaveTextContent("reviewed 1; held 1");
    expect(labelled("Worker materialization input review decision metrics")).toHaveTextContent("metadata_only_materialization_input_review_decisions");
    expect(labelled("Worker materialization input review decision metrics")).toHaveTextContent("provider false; runtime false; learner false; Quest false");
    expect(labelled("Worker materialization input review decision details")).toHaveTextContent("review_actor_materialization_inputs: reviewed_metadata_only");
    expect(labelled("Worker materialization input review decision details")).toHaveTextContent("hold_equipment_materialization_inputs: held_metadata_only");
    expect(labelled("Worker materialization attachment plan metrics")).toHaveTextContent("36 missing attachment slots");
    expect(labelled("Worker materialization attachment plan metrics")).toHaveTextContent("12 actor slots; 24 equipment slots");
    expect(labelled("Worker materialization attachment plan metrics")).toHaveTextContent("metadata_only_materialization_attachment_plan");
    expect(labelled("Worker materialization attachment plan metrics")).toHaveTextContent("provider false; runtime false; learner false; Quest false");
    expect(labelled("Worker materialization attachment plan metrics")).toHaveTextContent("actor_specific_body_profile_required");
    expect(labelled("Worker materialization attachment plan metrics")).toHaveTextContent("clinical_affordance_evidence");
    expect(labelled("Worker materialization attachment blockers")).toHaveTextContent("actor_materialization_attachment_missing:patient_ed_chest_pain_v1:actor_specific_body_profile_required");
    expect(labelled("Worker materialization attachment blockers")).toHaveTextContent("equipment_materialization_attachment_missing:exam_room_ecg_cart:clinical_affordance_evidence");
    expect(labelled("Worker materialization evidence attachment metrics")).toHaveTextContent("36/36 attachment slots satisfied");
    expect(labelled("Worker materialization evidence attachment metrics")).toHaveTextContent("0 missing; 0 held or invalid");
    expect(labelled("Worker materialization evidence attachment metrics")).toHaveTextContent("metadata_only_materialization_evidence_attachment_summary");
    expect(labelled("Worker materialization evidence attachment metrics")).toHaveTextContent("all slots satisfied true; runtime false; learner false; Quest false");
    expect(labelled("Worker materialization evidence attachment blockers")).toHaveTextContent("materialization_evidence_attachment_missing:actor-materialization-attachment:patient_ed_chest_pain_v1:actor_specific_clothing_required");
    expect(buttonNamed("Submit metadata-only runtime evidence ref")).toBeEnabled();
    fireEvent.click(buttonNamed("Submit metadata-only runtime evidence ref"));
    expect(submitRuntimeVisualEvidenceAttachment).toHaveBeenCalledWith(expect.objectContaining({
      scenarioId: "ed_chest_pain_priority_v1",
      attachments: [
        expect.objectContaining({
          actionId: "attach_runtime_realism_evidence_refs",
          inputId: "runtime-realism-evidence-input:patient_ed_chest_pain_v1",
          inputKind: "runtime_realism_signal_input",
          evidenceRef: "runtime-realism-evidence-input://patient",
          attachmentStatus: "attached_metadata_only",
        }),
      ],
    }));
    expect(await screen.findByText("1 metadata-only runtime visual evidence attachment ref accepted; launch gates remain blocked.")).toBeInTheDocument();
    expect(getRuntimeSelectionReviewPacket).toHaveBeenCalledTimes(2);
    expect(labelled("Runtime selection blockers")).toHaveTextContent("runtime_selector_disabled_guard_not_wired");
    expect(labelled("Runtime selection blockers")).toHaveTextContent("publication_payload_not_materialized");
    expect(screen.getAllByText("12 environment packets").length).toBeGreaterThan(0);
    expect(screen.getByText("12 generation-review blocked")).toBeInTheDocument();
    expect(screen.getAllByText("attach_environment_generation_evidence: 12").length).toBeGreaterThan(0);
    expect(headingNamed("3D Environment Generation Queue")).toBeInTheDocument();
    expect(screen.getByText("60 pending authoring tasks")).toBeInTheDocument();
    expect(screen.getByText("work_order_queue_not_asset_production")).toBeInTheDocument();
    expect(screen.getByText("108 pending pipeline stages")).toBeInTheDocument();
    expect(screen.getByText("scene_generation_pipeline_queue_not_asset_production")).toBeInTheDocument();
    expect(screen.getByText("0 scene generation requests")).toBeInTheDocument();
    expect(screen.getByText("scene_generation_request_queue_not_asset_production")).toBeInTheDocument();
    expect(screen.getByText("Scene pipeline: ed_chest_pain_priority_v1")).toBeInTheDocument();
    expect(getScenarioBankEnvironmentWorkOrderQueue).toHaveBeenCalledWith();
    expect(getScenarioBankSceneGenerationPipelineQueue).toHaveBeenCalledWith();
    expect(listScenarioSceneGenerationRequests).toHaveBeenCalledWith();
    fireEvent.click(buttonNamed("Initiate scene generation request"));
    expect(createScenarioSceneGenerationRequest).toHaveBeenCalledWith({ scenarioId: "ed_chest_pain_priority_v1" });
    expect(await screen.findByText("Scene generation request created")).toBeInTheDocument();
    expect(screen.getByText("scene_generation_request:ed_chest_pain_priority_v1:local-admin")).toBeInTheDocument();
    expect(screen.getByText("1 scene generation requests")).toBeInTheDocument();
    fireEvent.click(buttonNamed("Attach local runtime review decisions"));
    expect(submitScenarioSceneGenerationRequestReview).toHaveBeenCalledWith(expect.objectContaining({
      requestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
    }));
    expect(await screen.findByText("runtime_asset_review_attached")).toBeInTheDocument();
    expect(getScenarioSceneGenerationRequestPublicationReadiness).toHaveBeenCalledWith({
      requestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
    });
    expect(await screen.findByText("Publication gate: ready to run generated bundle publisher")).toBeInTheDocument();
    expect(screen.getByText("Materialization evidence attachments: 36/36 slots attached; missing 0; held or invalid 0; all slots satisfied true; blockers 2; runtime false; learner false; Quest false; metadata_only_materialization_evidence_attachment_summary")).toBeInTheDocument();
    fireEvent.click(buttonNamed("Check publication readiness"));
    expect(getScenarioSceneGenerationRequestPublicationReadiness).toHaveBeenCalledTimes(2);
    expect(screen.getByText("websocket-media")).toBeInTheDocument();
    expect(screen.getByText("1 voice lanes rejected")).toBeInTheDocument();
    expect(screen.getByText("Clinical-skills seed form")).toBeInTheDocument();
    expect(screen.getByText("Formative local practice.")).toBeInTheDocument();
    expect(screen.getByText("Dialogue replay seeds not ready")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Station Run Queue" })).getByText("Station 9")).toBeInTheDocument();
    expect(screen.getAllByText("draft_blocked").length).toBe(10);
    expect(screen.getByText("governance_blocked")).toBeInTheDocument();
    expect(screen.getByText("Blocker IDs: dialogue_seed_replay_not_ready")).toBeInTheDocument();
    expect(screen.getAllByText("clinic_abdominal_pain_interpreter_v1").length).toBeGreaterThan(0);

    const governanceNotice = labelled("Seed exam governance notice");
    expect(assertSafeClaimLanguage(governanceNotice.textContent ?? "")).toBe(governanceNotice.textContent ?? "");
  });

  it("wires the control-plane client into case authoring save", async () => {
    const client = fakeControlPlaneClient();
    const saveAuthoredScenario = vi.fn(client.saveAuthoredScenario);
    client.saveAuthoredScenario = saveAuthoredScenario;

    render(<AdminApp initialPath="/authoring" controlPlaneClient={client} />);

    expect(await screen.findByRole("heading", { name: "Encounter Case Authoring" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save to server" }));

    await waitFor(() => {
      expect(saveAuthoredScenario).toHaveBeenCalledTimes(1);
    });
    expect(saveAuthoredScenario.mock.calls[0]?.[0]).toMatchObject({
      scenarioId: expect.any(String),
      version: 1,
      status: "draft",
    });
  });

  it("keeps the technology badges and pilot header on the overview page only", async () => {
    render(<AdminApp initialPath="/authoring/new" controlPlaneClient={fakeControlPlaneClient()} />);

    expect(await screen.findByRole("heading", { name: "New case" })).toBeInTheDocument();
    expect(screen.queryByText("GraphQL Codegen")).not.toBeInTheDocument();
    expect(screen.queryByText("Single-user pilot control plane")).not.toBeInTheDocument();
    expect(screen.queryByText("Scenario governance workbench")).not.toBeInTheDocument();
  });

  it("offers New case on the Scenario Bank route", async () => {
    render(<AdminApp initialPath="/scenarios" controlPlaneClient={fakeControlPlaneClient()} />);

    expect((await screen.findAllByText("1 approved")).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "New case" })).toHaveAttribute("href", "/authoring/new");
    expect(screen.queryByText("GraphQL Codegen")).not.toBeInTheDocument();
  });

  it("wires faculty encounter-bundle promotion: preview blockers, one submit, opaque launch identity", async () => {
    const client = fakeControlPlaneClient();
    const previewFacultyEncounterBundlePromotion = vi.fn(async () => ({
      canPromote: false,
      blockers: ["humanoid:patient_humanoid_v1:stale"],
      attestations: ["room:exam_bay_room_v1:provenance:provenance:exam_bay_room_v1"],
    }));
    const promoteFacultyEncounterBundle = vi.fn(async () => ({
      promoted: true,
      learnerLaunchIdentity: {
        bundleId: "bdl_0123456789abcdef0123456789abcdef",
        href: "/runtime/asset-bundles/bdl_0123456789abcdef0123456789abcdef",
      },
    }));
    client.previewFacultyEncounterBundlePromotion = previewFacultyEncounterBundlePromotion;
    client.promoteFacultyEncounterBundle = promoteFacultyEncounterBundle;

    const { rerender } = render(<AdminApp initialPath="/exam-forms" controlPlaneClient={client} />);
    const panel = await screen.findByLabelText("Encounter bundle promotion");
    expect(previewFacultyEncounterBundlePromotion).toHaveBeenCalledOnce();
    expect(await within(panel).findByText("humanoid:patient_humanoid_v1:stale")).toBeInTheDocument();
    await waitFor(() => {
      expect(within(panel).getByLabelText("Promotion blockers")).toHaveTextContent("humanoid:patient_humanoid_v1:stale");
    });
    expect(within(panel).getByRole("button", { name: "Promote encounter bundle" })).toBeDisabled();
    fireEvent.click(within(panel).getByRole("button", { name: "Promote encounter bundle" }));
    expect(promoteFacultyEncounterBundle).not.toHaveBeenCalled();

    const readyClient = fakeControlPlaneClient();
    readyClient.previewFacultyEncounterBundlePromotion = vi.fn(async () => ({
      canPromote: true,
      blockers: [],
      attestations: ["room:exam_bay_room_v1:provenance:provenance:exam_bay_room_v1"],
    }));
    readyClient.promoteFacultyEncounterBundle = promoteFacultyEncounterBundle;
    rerender(<AdminApp initialPath="/exam-forms" controlPlaneClient={readyClient} />);
    const readyPanel = await screen.findByLabelText("Encounter bundle promotion");
    expect(await within(readyPanel).findByText("No blocking attestations")).toBeInTheDocument();
    fireEvent.click(within(readyPanel).getByRole("button", { name: "Promote encounter bundle" }));
    expect(promoteFacultyEncounterBundle).toHaveBeenCalledOnce();
    const launch = await screen.findByLabelText("Learner launch identity");
    expect(launch).toHaveTextContent("bdl_0123456789abcdef0123456789abcdef");
    expect(launch).toHaveAttribute("href", "/runtime/asset-bundles/bdl_0123456789abcdef0123456789abcdef");
    expect(readyPanel.textContent).not.toMatch(/tenantId|examRunId|encounterId/u);
  });

  it("renders the generated ScenarioBank operation on the scenarios route", async () => {
    render(<AdminApp initialPath="/scenarios" controlPlaneClient={fakeControlPlaneClient()} />);

    expect((await screen.findAllByText("1 approved")).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Scenario Bank" })).toBeInTheDocument();
    expect(screen.getAllByText("1 draft").length).toBeGreaterThan(0);
    expect(screen.getByText("ED Chest Pain With Nurse Interruption And Family Pressure")).toBeInTheDocument();
    expect(screen.getByText("Pediatric Asthma With Parent Anxiety")).toBeInTheDocument();
    expect(screen.getByText("Robert Hayes")).toBeInTheDocument();
    expect(screen.getByText("Anna Hayes")).toBeInTheDocument();
    expect(screen.getByText("Maria Alvarez")).toBeInTheDocument();
    expect(screen.getByText("clinician")).toBeInTheDocument();
    expect(screen.getAllByText("psychometrician").length).toBeGreaterThan(0);
    expect(screen.getByText("4 behavior profiles")).toBeInTheDocument();
    expect(screen.getByText("3 of 3 actors include behavior profiles for faculty review.")).toBeInTheDocument();
    const scenarioBankMaturity = screen.getByLabelText("Scenario bank maturity");
    expect(within(scenarioBankMaturity).getByRole("heading", { name: "Scenario Bank Maturity" })).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("admin/report surface only")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("This admin/report surface summarizes authoring, visual-loop, and asset maturity signals. It does not claim Quest, learner, or production readiness.")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("2 scenarios in bank")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("1 approved for local formative review")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("1 drafts awaiting gates")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("4 visual-loop review profiles")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("4 actors tracked in the scenario bank")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("4 actors with communication profiles")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("1 scenario with asset needs")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("1 asset need logged for separate asset review")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("6 scenario review blocker IDs")).toBeInTheDocument();
    const dynamicFactoryPlanning = screen.getByLabelText("Scenario bank dynamic encounter factory planning");
    expect(within(dynamicFactoryPlanning).getByRole("heading", { name: "Dynamic Encounter Factory Planning" })).toBeInTheDocument();
    expect(dynamicFactoryPlanning).toHaveTextContent("ed_chest_pain_priority_v2");
    expect(dynamicFactoryPlanning).toHaveTextContent("review_gated_factory_metadata_only");
    expect(screen.getByLabelText("Scenario bank dynamic encounter factory planning metrics")).toHaveTextContent("provider false; runtime false; learner false; Quest false");
    expect(screen.getByLabelText("Scenario bank dynamic encounter factory candidate summaries")).toHaveTextContent("ed_chest_pain_priority_v1");
    expect(screen.getByLabelText("Scenario bank dynamic encounter factory candidate summaries")).toHaveTextContent("humanoid behavior contract actors 3; locomotion 3; expression 3; gaze 3; lip-sync 3; interactivity 3; emotion states 9; viseme mapping true; case_definition_humanoid_performance_metadata_only");
    expect(screen.getByLabelText("Scenario bank dynamic encounter factory candidate summaries")).toHaveTextContent("not evidence for generated_humanoid_asset_readiness, animation_quality, quest_readiness, runtime_readiness, clinical_validity");
    expect(within(scenarioBankMaturity).getByText("scenario_status:DRAFT, clinical_review:draft, psychometric_review:draft")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("12 target stations")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("0 missing stations")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("1 activation eligible")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("11 blocked by gates")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("1 approved, 11 drafts, 0 retired")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("11 synthetic drafts, 1 expert-reviewed, 0 pilot-ready, 0 validated")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("12 clinical settings")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("0 missing actor roles")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("9 actor roles covered")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("consultant, family, interpreter, medical_assistant")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("4 actors with communication profiles")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("4 actors tracked in the admin report")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("12 traceability-complete scenarios")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("0 traceability gaps remain")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("hidden facts redacted")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("disclosure still requires trigger gates")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("12 multi-actor pressure scenarios")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("0 missing pressure actors")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("12 seeded dialogue scenarios")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("12 guardrail-probed scenarios")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("9 reusable shared-asset lookup keys")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("14 duplicate lookups; 10 LRU candidate scenarios")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("72 shared-asset lookup keys")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("scenario_bank_shared_asset_reuse_metadata_only; not evidence for generated_asset_readiness, shared_asset_library_materialization, quest_readiness, runtime_readiness, production_asset_readiness")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("top shared-asset reuse candidate")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("semantic::equipment::bedside_monitor across 2 scenarios")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("12 ordered stations")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("1 activation-ready station")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("11 draft-review stations")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("0 dialogue-replay gates")).toBeInTheDocument();
    expect(within(scenarioBankMaturity).getByText("This admin/report surface summarizes authoring, visual-loop, and asset maturity signals. It does not claim Quest, learner, or production readiness.")).toBeInTheDocument();

    const scenarioBank = screen.getByLabelText("Scenario bank governance");
    expect(assertSafeClaimLanguage(scenarioBank.textContent ?? "")).toBe(scenarioBank.textContent ?? "");
    expect(scenarioBank.textContent).not.toContain("Father died of myocardial infarction");
    expect(scenarioBank.textContent).not.toContain("hiddenFacts");
    expect(scenarioBank.textContent).not.toContain("__typename");
  });

  it("renders scenario detail with asset readiness and no hidden facts", async () => {
    render(<AdminApp initialPath="/scenarios/ed_chest_pain_priority_v1?version=1" controlPlaneClient={fakeControlPlaneClient()} />);

    expect(await screen.findByRole("heading", { name: "ED Chest Pain With Nurse Interruption And Family Pressure" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Authoring preview")).not.toBeInTheDocument();
    expect(within(screen.getByLabelText("Scenario environment")).getByText("Emergency department exam bay")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Scenario equipment")).getByText("12-lead ECG machine")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Scenario actors")).getByText("Robert Hayes")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Scenario production blockers")).getByText("patient_robert_hayes_character")).toBeInTheDocument();
    expect(screen.getByText("Dev-ready assets")).toBeInTheDocument();
    expect(screen.getByText("Production blocked")).toBeInTheDocument();
    expect(screen.getByText("2 release-ladder assets")).toBeInTheDocument();
    expect(screen.getByText("2 blocked for release")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Production Readiness Ladder" })).toBeInTheDocument();
    expect(screen.getByText("2 station assets in ladder; 2 evidence blockers remain.")).toBeInTheDocument();
    expect(screen.getByText("Release-ladder evidence supports faculty/operator review only; it does not establish Quest runtime readiness or learner launch.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Behavior Profile Review" })).toBeInTheDocument();
    expect(screen.getByText("3 of 3 actors include behavior profiles for faculty review.")).toBeInTheDocument();
    expect(screen.getByText("Supports faculty review of synthetic actor behavior; scenario status and score-use decisions still control learner use.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Publication Blocker Visibility" })).toBeInTheDocument();
    expect(screen.getByText("target use: local_formative")).toBeInTheDocument();
    expect(screen.getByText("publication_blocker_visibility_not_readiness_claim")).toBeInTheDocument();
    expect(screen.getByText("human review required")).toBeInTheDocument();
    expect(screen.getByText("collect_required_reviewer_evidence")).toBeInTheDocument();
    expect(screen.getByText("Gate statuses:")).toBeInTheDocument();
    expect(screen.getByText("Missing reviewer roles: legal")).toBeInTheDocument();
    expect(screen.getByText("Blocker IDs: publication_gate_blocked:reviewer_evidence")).toBeInTheDocument();
    expect(screen.getByText("Warning IDs: publication_gate_warning:asset_readiness")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Scenario Bank" })).toHaveAttribute("href", "/scenarios");

    const scenarioDetail = screen.getByLabelText("Scenario detail governance");
    expect(assertSafeClaimLanguage(scenarioDetail.textContent ?? "")).toBe(scenarioDetail.textContent ?? "");
    expect(scenarioDetail.textContent).not.toContain("Father died of myocardial infarction");
    expect(scenarioDetail.textContent).not.toContain("hiddenFacts");
    expect(scenarioDetail.textContent).not.toContain("__typename");
  });

  it("records a local scenario review decision from the detail route", async () => {
    const client = fakeControlPlaneClient();
    const submitScenarioReview = vi.fn(client.submitScenarioReview);
    client.submitScenarioReview = submitScenarioReview;

    render(<AdminApp initialPath="/scenarios/peds_asthma_parent_anxiety_v1?version=1" controlPlaneClient={client} />);

    expect(await screen.findByRole("heading", { name: "Pediatric Asthma With Parent Anxiety" })).toBeInTheDocument();
    // Unmade gates render as pending (#176).
    expect(screen.getByText("Clinical: pending")).toBeInTheDocument();
    // The three non-clinical gates follow collapsed with plain guidance.
    expect(screen.getByRole("button", { name: /Psychometric decision/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Legal decision/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Simulation QA decision/ })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Clinical rationale"), {
      target: { value: "Clinical rationale from faculty reviewer for local formative only." },
    });
    fireEvent.change(screen.getByLabelText("Clinical reviewer specialty"), { target: { value: "pediatrician" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit clinical decision" }));

    expect(await screen.findByText("Review decision recorded")).toBeInTheDocument();
    expect(screen.getByText("Clinical: approved")).toBeInTheDocument();
    expect(submitScenarioReview).toHaveBeenCalledWith({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      version: 1,
      reviewerRole: "clinical",
      reviewerId: "admin_clinical_reviewer",
      reviewerSpecialty: "pediatrician",
      decision: "APPROVED",
      comments: "Clinical rationale from faculty reviewer for local formative only.",
      evidenceRefs: [
        "evidence:local-admin:peds_asthma_parent_anxiety_v1:clinical",
        "authoredContentIdentity:a1111111",
      ],
    });
  });

  it("does not submit a dimension when rationale is empty", async () => {
    // Old assertion: clinical blocked when requiredReviewerRoles omitted clinical (client soft-gate).
    // #176: per-dimension auth is out of scope; all four dimensions are recordable, but rationale is required.
    const client = fakeControlPlaneClient();
    const submitScenarioReview = vi.fn(client.submitScenarioReview);
    client.submitScenarioReview = submitScenarioReview;

    render(<AdminApp initialPath="/scenarios/peds_asthma_parent_anxiety_v1?version=1" controlPlaneClient={client} />);

    expect(await screen.findByRole("heading", { name: "Pediatric Asthma With Parent Anxiety" })).toBeInTheDocument();
    // The legal gate starts collapsed; open it before submitting.
    fireEvent.click(screen.getByRole("button", { name: /Legal decision/ }));
    const submitLegal = screen.getByRole("button", { name: "Submit legal decision" });
    expect(submitLegal).toBeDisabled();
    fireEvent.click(submitLegal);
    expect(submitScenarioReview).not.toHaveBeenCalled();
  });

  it("renders review replay and saves a faculty score draft", async () => {
    const client = fakeControlPlaneClient();
    const getReviewPacketReplay = vi.fn(client.getReviewPacketReplay);
    const getReviewReplayReadinessSummary = vi.fn(client.getReviewReplayReadinessSummary);
    const saveFacultyScoreDraft = vi.fn(client.saveFacultyScoreDraft);
    client.getReviewPacketReplay = getReviewPacketReplay;
    client.getReviewReplayReadinessSummary = getReviewReplayReadinessSummary;
    client.saveFacultyScoreDraft = saveFacultyScoreDraft;

    render(<AdminApp initialPath="/reviews?stationRunId=run_ed_chest_pain_priority_v1_learner_001" controlPlaneClient={client} />);

    expect(await screen.findByRole("heading", { name: "Review Replay" })).toBeInTheDocument();
    // The heading shows before the replay and its readiness summary have loaded.
    await screen.findByLabelText("Review flags");
    await screen.findByLabelText("Review replay readiness summary");
    expect(getReviewPacketReplay).toHaveBeenCalledWith({ stationRunId: "run_ed_chest_pain_priority_v1_learner_001" });
    expect(getReviewReplayReadinessSummary).toHaveBeenCalledWith({ stationRunId: "run_ed_chest_pain_priority_v1_learner_001" });
    // Emission bind panel (always visible) + packet both surface scenario id
    expect(screen.getAllByText("ed_chest_pain_priority_v1").length).toBeGreaterThan(0);
    const emissionBind = screen.getByLabelText("Runtime emission admin replay bind");
    expect(within(emissionBind).getByLabelText("Turn source badge")).toHaveTextContent(
      "turnSource=runtime_emission_real_turns",
    );
    expect(within(emissionBind).getByLabelText("Emission replay claim boundary")).toHaveTextContent(
      "admin_replay_from_runtime_emission_not_clinical_validity",
    );
    expect(screen.getAllByText("team_communication").length).toBeGreaterThan(0);
    expect(screen.getByText("Learner requested an ECG.")).toBeInTheDocument();
    expect(screen.getByText("Chest pain requires urgent ECG escalation.")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Review flags")).getByText("delayed_team_escalation")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Review flags")).getByText("unsafe_discharge_reassurance")).toBeInTheDocument();
    const reviewSafeEvidenceBoundary = screen.getByLabelText("Review-safe evidence boundary");
    expect(within(reviewSafeEvidenceBoundary).getByRole("heading", { name: "Review-Safe Evidence Boundary" })).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("Faculty changes recommended")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("Private clinical-event payloads stay out of the replay UI; durable events appear as redacted summary counts and trace links.")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("1 timeline entry")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("1 durable clinical event")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("1 private payload redactions")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("1 durable status count")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("completed: 1")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("Patient note attached")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("submitted at 960s")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("83s latest timeline")).toBeInTheDocument();
    expect(within(reviewSafeEvidenceBoundary).getByText("latest summary-only replay event")).toBeInTheDocument();
    const replayReadinessSummary = screen.getByLabelText("Review replay readiness summary");
    expect(within(replayReadinessSummary).getByRole("heading", { name: "Review Replay Readiness Summary" })).toBeInTheDocument();
    expect(within(replayReadinessSummary).getByText("summary_only_faculty_review_not_score_use")).toBeInTheDocument();
    expect(within(replayReadinessSummary).getByText("review_missing_required_behavior")).toBeInTheDocument();
    expect(within(replayReadinessSummary).getByText("missing_required_behavior")).toBeInTheDocument();
    expect(within(replayReadinessSummary).getByText("late_behavior_present")).toBeInTheDocument();
    expect(within(replayReadinessSummary).getAllByLabelText("XR trace evidence handoff").at(-1)).toHaveTextContent("ecg_request");
    expect(within(replayReadinessSummary).getByLabelText("Generated bundle blocked posture")).toHaveTextContent("Learner runtime blocked");
    expect(within(replayReadinessSummary).getByText("generated_bundle_posture_blocks_learner_use_until_evidence_gates_attach")).toBeInTheDocument();
    expect(within(replayReadinessSummary).getByLabelText("Review-safe learner launch link")).toHaveTextContent("Open learner runtime with this opaque bundle id");
    expect(within(replayReadinessSummary).getByRole("link", { name: "Open learner runtime with this opaque bundle id" })).toHaveAttribute(
      "href",
      "/xr?runtimeAssetBundleId=local_exam_run%3Aed_chest_pain_local_encounter%3Aruntime-assets&scenarioId=ed_chest_pain_priority_v1&stationId=ed_chest_pain_station_v1",
    );
    expect(within(replayReadinessSummary).getByLabelText("Replay evidence handoff")).toHaveTextContent("1 actor turns");
    expect(within(replayReadinessSummary).getByText("patient_note:run_ed_chest_pain_priority_v1_learner_001:960")).toBeInTheDocument();
    expect(within(replayReadinessSummary).getByLabelText("Runtime evidence gate refs")).toHaveTextContent("runtime_realism_evidence: pending");
    expect(within(replayReadinessSummary).getByLabelText("Runtime evidence gate refs")).toHaveTextContent("quest_runtime_evidence_not_attached_to_encounter_bundle");
    expect(within(replayReadinessSummary).getByLabelText("Case-defined humanoid performance metadata")).toHaveTextContent("3 humanoid actors");
    expect(within(replayReadinessSummary).getByLabelText("Case-defined humanoid performance metadata")).toHaveTextContent("case_definition_humanoid_performance_metadata_only");
    const facultyDecisionHandoff = screen.getByLabelText("Faculty review decision handoff");
    expect(within(facultyDecisionHandoff).getByRole("heading", { name: "Faculty Review Decision Handoff" })).toBeInTheDocument();
    expect(within(facultyDecisionHandoff).getByText("Needs scenario iteration")).toBeInTheDocument();
    expect(within(facultyDecisionHandoff).getByText("Canonical replay action: review_missing_required_behavior")).toBeInTheDocument();
    expect(within(facultyDecisionHandoff).getByLabelText("Case-defined humanoid performance metadata")).toHaveTextContent("lip-sync roles patient, nurse, family");
    expect(within(facultyDecisionHandoff).getByLabelText("Faculty runtime visual evidence context")).toHaveTextContent("3 accepted metadata refs");
    expect(within(facultyDecisionHandoff).getByLabelText("Faculty runtime visual evidence context")).toHaveTextContent("raw payload hidden");
    expect(within(facultyDecisionHandoff).getByLabelText("Faculty runtime visual evidence context")).toHaveTextContent("runtime false; learner false; Quest false; production false");
    expect(within(facultyDecisionHandoff).getByLabelText("Faculty runtime visual evidence follow-up actions")).toHaveTextContent("review 3 accepted metadata-only runtime/visual refs");
    expect(within(facultyDecisionHandoff).getByLabelText("Faculty runtime visual evidence follow-up actions")).toHaveTextContent("keep runtime, learner, Quest, production, clinical, and scoring gates blocked");
    expect(within(facultyDecisionHandoff).getByLabelText("Faculty asset release ladder context")).toHaveTextContent("7 blocked");
    expect(within(facultyDecisionHandoff).getByLabelText("Faculty asset release ladder context")).toHaveTextContent("runtime false; learner false; Quest false; production false");
    expect(within(facultyDecisionHandoff).getByText("Summary-only durable clinical-event evidence is attached and safe for faculty review.")).toBeInTheDocument();
    const reviewerDecisionPostureMetrics = within(facultyDecisionHandoff).getByLabelText("Reviewer decision posture metrics");
    expect(within(reviewerDecisionPostureMetrics).getByText("Faculty draft draft")).toBeInTheDocument();
    expect(within(reviewerDecisionPostureMetrics).getByText("reviewer faculty_001")).toBeInTheDocument();
    expect(within(reviewerDecisionPostureMetrics).getByText("Draft comments present")).toBeInTheDocument();
    expect(within(reviewerDecisionPostureMetrics).getByText("Needs team communication evidence.")).toBeInTheDocument();
    expect(within(reviewerDecisionPostureMetrics).getByText("Patient note attached")).toBeInTheDocument();
    expect(within(reviewerDecisionPostureMetrics).getByText("submitted at 960s")).toBeInTheDocument();
    expect(within(facultyDecisionHandoff).getByText("Review missing required behavior evidence before using this replay for debrief.")).toBeInTheDocument();
    const facultyReviewPosture = screen.getByLabelText("Faculty review posture");
    expect(within(facultyReviewPosture).getByRole("heading", { name: "Faculty Review Posture" })).toBeInTheDocument();
    expect(within(facultyReviewPosture).getByText("Changes requested draft recommended")).toBeInTheDocument();
    expect(within(facultyReviewPosture).getByText("1 missing required trace tag")).toBeInTheDocument();
    expect(within(facultyReviewPosture).getByText("1 safety flag")).toBeInTheDocument();
    expect(within(facultyReviewPosture).getByText("Patient note available for faculty review.")).toBeInTheDocument();
    const assessmentBoundary = screen.getByLabelText("Assessment use boundary");
    expect(within(assessmentBoundary).getByRole("heading", { name: "Assessment Use Boundary" })).toBeInTheDocument();
    expect(within(assessmentBoundary).getByText("Formative local practice only")).toBeInTheDocument();
    expect(within(assessmentBoundary).getByText("Use only for local formative practice and debrief preparation until approved score-use evidence is complete.")).toBeInTheDocument();
    expect(assertSafeClaimLanguage(assessmentBoundary.textContent ?? "")).toBe(assessmentBoundary.textContent ?? "");
    const facultyActionChecklist = screen.getByLabelText("Faculty action checklist");
    expect(within(facultyActionChecklist).getByRole("heading", { name: "Faculty Action Checklist" })).toBeInTheDocument();
    expect(within(facultyActionChecklist).getByText("Address missing required behavior evidence")).toBeInTheDocument();
    expect(within(facultyActionChecklist).getByText("team_communication")).toBeInTheDocument();
    expect(within(facultyActionChecklist).getByText("Review safety flags before debrief")).toBeInTheDocument();
    expect(within(facultyActionChecklist).getByText("unsafe_discharge_reassurance")).toBeInTheDocument();
    expect(within(facultyActionChecklist).getByText("Review late time-critical behaviors")).toBeInTheDocument();
    expect(within(facultyActionChecklist).getByText("delayed_team_escalation")).toBeInTheDocument();
    expect(within(facultyActionChecklist).getByText("Use patient note during debrief review")).toBeInTheDocument();
    const durableClinicalEventSummary = screen.getByLabelText("Durable clinical-event review summary");
    expect(within(durableClinicalEventSummary).getByRole("heading", { name: "Clinical Event Review Summary" })).toBeInTheDocument();
    expect(within(durableClinicalEventSummary).getByText("Review safe")).toBeInTheDocument();
    expect(within(durableClinicalEventSummary).getByText("1 clinical event")).toBeInTheDocument();
    expect(within(durableClinicalEventSummary).getByText("1 redacted")).toBeInTheDocument();
    expect(within(durableClinicalEventSummary).getByText("summary only, no private payloads")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Faculty reviewer ID"), { target: { value: "faculty_009" } });
    fireEvent.change(screen.getByLabelText("Faculty draft comments"), { target: { value: "Escalation captured; teamwork evidence is still weak." } });
    fireEvent.change(screen.getByLabelText("Urgent recognition score"), { target: { value: "22" } });
    fireEvent.change(screen.getByLabelText("Team communication score"), { target: { value: "-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save faculty draft" }));

    expect(await screen.findByText("Faculty draft saved")).toBeInTheDocument();
    expect(saveFacultyScoreDraft).toHaveBeenCalledWith({
      stationRunId: "run_ed_chest_pain_priority_v1_learner_001",
      reviewerId: "faculty_009",
      comments: "Escalation captured; teamwork evidence is still weak.",
      rubricScores: {
        urgent_recognition: 2,
        communication_team_family: 0,
      },
    });

    const replayWorkbench = screen.getByRole("heading", { name: "Review Replay" }).closest("section");
    expect(replayWorkbench).not.toBeNull();
    expect(assertSafeClaimLanguage(replayWorkbench?.textContent ?? "")).toBe(replayWorkbench?.textContent ?? "");
    expect(replayWorkbench?.textContent).not.toContain("Father died of myocardial infarction");
    expect(replayWorkbench?.textContent).not.toContain("hiddenFacts");
  });

  it("shows review-packet unsafe events when raw trace events are not available", async () => {
    const client = fakeControlPlaneClient();
    const getReviewPacketReplay = client.getReviewPacketReplay;
    client.getReviewPacketReplay = async (input) => ({
      ...(await getReviewPacketReplay(input)),
      traceEvents: [],
    });

    render(<AdminApp initialPath="/reviews?stationRunId=run_ed_chest_pain_priority_v1_learner_001" controlPlaneClient={client} />);

    expect(await screen.findByRole("heading", { name: "Review Replay" })).toBeInTheDocument();
    expect(within(await screen.findByLabelText("Review flags")).getByText("unsafe_discharge_reassurance")).toBeInTheDocument();
  });

  it("creates a local seed replay from the review route", async () => {
    const client = fakeControlPlaneClient();
    const createLocalReviewReplaySeed = vi.fn(client.createLocalReviewReplaySeed);
    const getReviewPacketReplay = vi.fn(client.getReviewPacketReplay);
    client.createLocalReviewReplaySeed = createLocalReviewReplaySeed;
    client.getReviewPacketReplay = getReviewPacketReplay;

    render(<AdminApp initialPath="/reviews" controlPlaneClient={client} />);

    expect(await screen.findByText("Station run required")).toBeInTheDocument();
    // Always-visible emission bind (Q4 real-turn projection) is present even before seed load
    expect(screen.getByLabelText("Runtime emission admin replay bind")).toHaveTextContent(
      "runtime_emission_real_turns",
    );

    fireEvent.click(screen.getByRole("button", { name: "Create seed replay" }));

    expect(createLocalReviewReplaySeed).toHaveBeenCalledWith();
    expect(await screen.findByDisplayValue("run_ed_chest_pain_priority_v1_admin_review_seed")).toBeInTheDocument();
    expect(getReviewPacketReplay).toHaveBeenCalledWith({
      stationRunId: "run_ed_chest_pain_priority_v1_admin_review_seed",
    });
    expect(screen.getByLabelText("Station run ID")).toHaveValue("run_ed_chest_pain_priority_v1_admin_review_seed");
  });

  it("renders existing station run queue review snapshots", async () => {
    const client = fakeControlPlaneClient();
    client.listStep2CsSeedStationRunQueueSnapshots = async () => [
      await client.createStep2CsSeedStationRunQueueSnapshot({
        snapshotId: "queue_snapshot_existing_001",
        createdAt: "2026-05-03T17:00:00.000Z",
        reviewerId: "psychometrician_001",
      }),
    ];

    render(<AdminApp initialPath="/exam-forms" controlPlaneClient={client} />);

    const snapshotHistory = await screen.findByLabelText("Queue review snapshot history");
    expect(within(snapshotHistory).getByRole("heading", { name: "Review Snapshots" })).toBeInTheDocument();
    expect(within(snapshotHistory).getByText("queue_snapshot_existing_001")).toBeInTheDocument();
    expect(within(snapshotHistory).getByText("psychometrician_001")).toBeInTheDocument();
    expect(within(snapshotHistory).getByText("1 activation-ready / 11 blocked")).toBeInTheDocument();
  });

  it.each([
    {
      outcome: "lists the stations",
      status: 200,
      body: { stations: [{ scenarioId: "case_a_v1", stationOrder: 1, phaseTransitions: [{ eventType: "encounter.started" }, { eventType: "note.submitted" }] }] },
      shown: /case_a_v1.*encounter\.started.*note\.submitted/,
    },
    {
      outcome: "names the case that stops it",
      status: 400,
      body: { error: "unknown_scenario", scenarioId: "draft_scenario_2" },
      shown: "unknown_scenario: draft_scenario_2",
    },
  ])("rehearses the queued cases and $outcome", async ({ status, body, shown }) => {
    const sent: unknown[] = [];
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url !== "/exam-forms/rehearsal") return new Response("{}", { status: 404 });
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(body), { status });
    });
    try {
      render(<AdminApp initialPath="/exam-forms" controlPlaneClient={fakeControlPlaneClient()} />);
      fireEvent.click(await screen.findByRole("button", { name: "Rehearse" }));

      expect(await screen.findByText(shown)).toBeInTheDocument();
      expect(sent).toEqual([{ scenarioIds: expect.arrayContaining(["ed_chest_pain_priority_v1", "draft_scenario_2"]) }]);
    } finally {
      request.mockRestore();
    }
  });

  describe("case library comparison", () => {
    const picked = {
      stationCount: 12,
      candidateCount: 24,
      clinicalSettings: ["exam_bay"],
      actorRoles: ["nurse"],
      safetyCriticalTraceTags: ["check_pulse"],
      requiredTraceTags: [] as string[],
    };

    async function renderComparison(library: typeof picked) {
      const client = fakeControlPlaneClient();
      const queue = await client.getStep2CsSeedStationRunQueue();
      client.getStep2CsSeedStationRunQueue = async () => ({ ...queue, coverage: { picked, library } });
      render(<AdminApp initialPath="/exam-forms" controlPlaneClient={client} />);
      return screen.findByLabelText("Case library coverage");
    }

    it("names only settings, people and safety items left out of the exam", async () => {
      const library = {
        ...picked,
        stationCount: 24,
        clinicalSettings: ["exam_bay", "clinic_room_v1"],
        actorRoles: ["nurse", "medical_assistant"],
        safetyCriticalTraceTags: ["check_pulse", "verify_identity"],
      };
      const panel = await renderComparison(library);
      expect(panel.textContent).toContain("This exam uses 12 of 24 cases.");
      expect(panel.textContent).toContain("Settings in the library but not in this exam: clinic room.");
      expect(panel.textContent).toContain("People in the library but not in this exam: medical assistant.");
      expect(panel.textContent).toContain("Safety items in the library but not in this exam: verify identity.");
      expect(panel.textContent).not.toMatch(/exam bay|nurse|check pulse/);
    });

    it("reports complete coverage even when some cases were unused", async () => {
      const library = { ...picked, stationCount: 24, requiredTraceTags: ["extra"] };
      const panel = await renderComparison(library);
      expect(panel.textContent).toContain("This exam covers every setting, person and safety item in the library.");
      expect(panel.textContent).not.toContain("but not in this exam");
    });

    it("renders nothing for a saved queue without coverage", async () => {
      render(<AdminApp initialPath="/exam-forms" controlPlaneClient={fakeControlPlaneClient()} />);
      await screen.findByText("Create review snapshot");
      expect(screen.queryByLabelText("Case library coverage")).not.toBeInTheDocument();
      expect(screen.queryByText(/This exam uses/)).not.toBeInTheDocument();
    });
  });

  it("shows what the picked shipped cases really cover on the exam forms page", async () => {
    render(
      <AdminApp
        initialPath="/exam-forms"
        controlPlaneClient={clientWithCoverageStationOne({
          scenarioId: "ed_chest_pain_priority_v1",
          status: "activation_ready",
          coverageFacts: ED_COVERAGE_FACTS,
        })}
      />,
    );

    const panel = await screen.findByLabelText("Blueprint coverage");
    const topics = within(panel).getByLabelText("Coverage requirements and gaps");
    expect(topics).toHaveTextContent("Covered");
    expect(topics).toHaveTextContent("Environment: ed_exam_bay_v1");
    expect(topics).toHaveTextContent("Station 1: ed_chest_pain_priority_v1@1");
    expect(topics).toHaveTextContent("Safety-critical event: ecg_request");
    expect(topics).toHaveTextContent("Missing");
    expect(topics).toHaveTextContent("Environment: sports_medicine_clinic_room_v1");
    expect(topics).toHaveTextContent("Safety-critical event: stroke_team_activation");
    expect(topics).toHaveTextContent("Not known");
    expect(topics).toHaveTextContent("hold no information about specialty");
    expect(panel).toHaveTextContent("Station 3: this case is still a draft.");
    expect(within(panel).queryAllByRole("button")).toHaveLength(0);
    expect(panel.textContent).not.toContain("scenario_revision_not_approved");
    expect(panel.textContent).not.toContain("coverage_gap");
    expect(panel.textContent).not.toContain("Activation blocked");
    expect(panel.textContent).not.toContain("sampling_plan_activation_not_persisted_on_seed_page");
  });

  it("changes the coverage panel when another shipped case is picked for the station", async () => {
    render(
      <AdminApp
        initialPath="/exam-forms"
        controlPlaneClient={clientWithCoverageStationOne({
          scenarioId: "ed_stroke_alert_handoff_v1",
          status: "draft_blocked",
          coverageFacts: STROKE_COVERAGE_FACTS,
        })}
      />,
    );

    const panel = await screen.findByLabelText("Blueprint coverage");
    const topics = within(panel).getByLabelText("Coverage requirements and gaps");
    expect(topics).toHaveTextContent("Covered");
    expect(topics).toHaveTextContent("Safety-critical event: stroke_team_activation");
    expect(topics).toHaveTextContent("Station 1: ed_stroke_alert_handoff_v1@1");
    expect(topics).toHaveTextContent("Missing");
    expect(topics).toHaveTextContent("Environment: ed_exam_bay_v1");
    expect(topics).toHaveTextContent("Safety-critical event: ecg_request");
    expect(topics.textContent).not.toContain("ed_chest_pain_priority_v1");
    expect(panel).toHaveTextContent("Station 1: this case is still a draft.");
  });

  it("shows no blueprint coverage panel when no station has a picked case", async () => {
    const client = fakeControlPlaneClient();
    const baseQueue = await client.getStep2CsSeedStationRunQueue();
    client.getStep2CsSeedStationRunQueue = async () => ({
      ...baseQueue,
      stationQueue: baseQueue.stationQueue.map((station) => ({
        ...station,
        scenarioId: null,
        scenarioVersion: null,
        status: "missing_scenario" as const,
      })),
    });

    render(<AdminApp initialPath="/exam-forms" controlPlaneClient={client} />);

    expect(await screen.findByText("12 stations")).toBeInTheDocument();
    expect(screen.queryByLabelText("Blueprint coverage")).not.toBeInTheDocument();
  });

  it("creates a review snapshot from the station run queue", async () => {
    const client = fakeControlPlaneClient();
    const savedSnapshots: Awaited<ReturnType<typeof client.createStep2CsSeedStationRunQueueSnapshot>>[] = [];
    const listSnapshots = vi.fn(async () => savedSnapshots);
    const createSnapshot = vi.fn(async (input: Parameters<typeof client.createStep2CsSeedStationRunQueueSnapshot>[0]) => {
      const snapshot = await fakeControlPlaneClient().createStep2CsSeedStationRunQueueSnapshot(input);
      savedSnapshots.push(snapshot);
      return snapshot;
    });
    client.listStep2CsSeedStationRunQueueSnapshots = listSnapshots;
    client.createStep2CsSeedStationRunQueueSnapshot = createSnapshot;

    render(<AdminApp initialPath="/exam-forms" controlPlaneClient={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Create review snapshot" }));

    expect(createSnapshot).toHaveBeenCalledWith(expect.objectContaining({ reviewerId: "admin_seed_reviewer" }));
    expect(await screen.findByText("Review snapshot saved")).toBeInTheDocument();
    expect(await within(screen.getByLabelText("Queue review snapshot history")).findByText("queue_snapshot_test_001")).toBeInTheDocument();
    expect(listSnapshots).toHaveBeenCalledTimes(2);
  });

  /**
   * PLANTED CONTRACT (#57) — a reviewer cannot tell which runs assembled from fixtures.
   *
   * THE SINGLE `it.fails` BELOW FLIPS. Every other test in this file is LIVE and must keep passing.
   * This comment is THE RECORD, not scratch — flip it and append a `## FIXED (#57)` note; do not
   * delete the measurement.
   *
   * MEASURED: `ExamStationRunQueueSnapshot` (`packages/openclinxr/exam-assembly-lib/exam-form-types/src/types.ts`)
   * carries `snapshotId`, `createdAt`, optional `reviewerId` and `queue` — and nothing about how the
   * run acquired its scenarios. The ui-xr side persists a boot snapshot at `main.ts:2075-2076`, so
   * the record exists; it just cannot say that the exam ran on fixtures because the API was down.
   *
   * WHY THIS IS THE ADJACENT CONSUMER, and what makes the slice L5 rather than one vertical: the
   * ui-xr work alone puts a label in front of the learner at the moment it happens. It disappears the
   * instant the headset comes off. A reviewer opening "Queue review snapshot history" days later
   * still sees twelve identical-looking runs. The marker has to survive into review or it only ever
   * warned the one person who could already tell something was odd.
   *
   * DO NOT STUFF IT INTO `reviewerId`. That field is a person; overloading it to carry a system
   * condition would be a hack that reads fine in a test and lies in a review.
   *
   * THE CONTRACT PULLS BOTH WAYS: a fallback snapshot must be marked in the history AND a normal one
   * must not be, so rendering the marker unconditionally fails as surely as never rendering it.
   *
   * SCOPE: that the reviewer can SEE it. It asserts nothing about the API route that stores it — the
   * snapshot field, its persistence and its client type are the implementer's to choose.
   */
  it("queue snapshot history shows which runs fell back to fixtures", async () => {
    const client = fakeControlPlaneClient();
    client.listStep2CsSeedStationRunQueueSnapshots = async () => [
      {
        ...(await client.createStep2CsSeedStationRunQueueSnapshot({
          snapshotId: "queue_snapshot_fallback_001",
          createdAt: "2026-08-06T17:00:00.000Z",
          reviewerId: "psychometrician_001",
        })),
        scenarioSource: "fixture_fallback",
        fallbackActive: true,
        fallbackReason: "station_run_queue_unreachable",
      },
      {
        ...(await client.createStep2CsSeedStationRunQueueSnapshot({
          snapshotId: "queue_snapshot_authored_002",
          createdAt: "2026-08-06T18:00:00.000Z",
          reviewerId: "psychometrician_001",
        })),
        scenarioSource: "api_queue",
        fallbackActive: false,
      },
    ] as unknown as Awaited<ReturnType<typeof client.listStep2CsSeedStationRunQueueSnapshots>>;

    render(<AdminApp initialPath="/exam-forms" controlPlaneClient={client} />);

    const snapshotHistory = await screen.findByLabelText("Queue review snapshot history");
    expect(within(snapshotHistory).getByText("queue_snapshot_fallback_001")).toBeInTheDocument();

    // The degraded run is marked...
    const marks = within(snapshotHistory).getAllByText(/fixture/i);
    expect(marks.length, "a reviewer must be able to see which run fell back").toBeGreaterThan(0);

    // ...and exactly one run is, so an unconditional badge does not satisfy this.
    expect(marks.length, "marking every snapshot tells a reviewer nothing").toBe(1);
  });
});

/*
 * ## FIXED (#57)
 *
 * Queue review snapshot history renders an orange "fixture fallback" Tag when
 * fallbackActive or scenarioSource === "fixture_fallback". Healthy snapshots stay unmarked.
 * Snapshot field lives on ExamStationRunQueueSnapshot (exam-assembly), not reviewerId.
 * GraphQL schema/codegen + API createSeedStationRunQueueSnapshot still residual for full round-trip.
 */

function fakeCommunicationProfile(style: string = "rationalizer") {
  return {
    styleFamily: "satir",
    style,
    intensity: 0.5,
    baselineMood: ["focused"],
    communicativeness: "Provides concise behavior evidence for faculty review.",
    topicsToAvoid: ["overclaiming_readiness"],
    adverseResponse: "Requests clearer boundaries when learner-use claims are overstated.",
    deescalationTriggers: ["formative_boundary_named"],
    escalationTriggers: ["score_use_overclaim"],
    culturalLanguageNotes: ["plain language", "review-only framing"],
  };
}

function fakeProductionReadinessLadder(scenarioId: string, assetIds: string[]) {
  return {
    scenarioId,
    productionReady: false,
    assetCount: assetIds.length,
    productionReadyAssetIds: [],
    blockedAssetIds: assetIds,
    missingRequiredAssetIds: [],
    blockers: assetIds.map((assetId) => `${assetId}:visual_clinical_critique_missing`),
    stationBudget: {
      totalTriangles: 48000,
      totalTextureMegabytes: 72,
      totalDrawCalls: 24,
      blockers: [],
    },
    assetLadders: assetIds.map((assetId) => ({
      assetId,
      scenarioId,
      productionReady: false,
      blockers: ["visual_clinical_critique_missing"],
      steps: [
        { step: "provenance_license", status: "complete", evidenceRefs: [`${assetId}:license`], blockers: [] },
        { step: "visual_clinical_critique", status: "blocked", evidenceRefs: [], blockers: ["visual_clinical_critique_missing"] },
      ],
    })),
  };
}

function fakeRuntimeProviderReadiness() {
  return {
    source: "capability-routing-matrix",
    claimBoundary: "deterministic_replay_ready_is_not_live_provider_readiness",
    surfaces: [
      {
        profile: "local-development",
        deterministicReplayReady: true,
        liveInteractiveProviderReady: false,
        interactiveRuntime: {
          readyCapabilityIds: ["model-dialogue", "voice-synthesis"],
          notConfiguredCapabilityIds: [],
          plannedCapabilityIds: [],
          blockedCapabilityIds: [],
        },
        assetPipeline: {
          readyCapabilityIds: [],
          notConfiguredCapabilityIds: [],
          plannedCapabilityIds: ["character-generation"],
          blockedCapabilityIds: [],
        },
        persistence: {
          readyCapabilityIds: ["persistence"],
          notConfiguredCapabilityIds: [],
          plannedCapabilityIds: [],
          blockedCapabilityIds: [],
        },
        warnings: ["deterministic_mock_only_not_live_provider_readiness"],
      },
    ],
  };
}

function fakeRuntimeProtocolPosture() {
  return {
    primaryRuntimeTarget: "bun-hono",
    localFallbackRuntimeTarget: "node-hono",
    azureRuntimeTarget: "azure-functions-node",
    protocols: [
      {
        protocolId: "http-rest",
        status: "ready",
        claimScope: "runtime_ready",
        runtimeTarget: "bun-hono",
        role: "control-plane",
        clinicalMediaAllowed: false,
        path: "/",
        blockers: [],
        notes: "Main API surface.",
      },
      {
        protocolId: "admin-graphql",
        status: "ready",
        claimScope: "runtime_ready",
        runtimeTarget: "bun-hono",
        role: "admin-graphql",
        clinicalMediaAllowed: false,
        path: "/admin/graphql",
        blockers: [],
        notes: "Admin contract.",
      },
      {
        protocolId: "websocket",
        status: "contract_ready",
        claimScope: "contract_only",
        runtimeTarget: "bun-hono",
        role: "media-transport",
        clinicalMediaAllowed: true,
        path: "/voice/realtime/ws",
        blockers: ["api_bun_websocket_runtime_not_verified"],
        notes: "Evidence required before runtime-ready claim.",
      },
    ],
  };
}

function fakeRealtimeVoicePosture() {
  return {
    policy: {
      cloudApisUsed: false,
      paidApisUsed: false,
      modelDownloadsPerformed: false,
      productionUseAllowed: false,
    },
    transports: {
      websocket: { status: "working_spike_transport", path: "/voice/realtime/ws", codec: "opus" },
      webTransport: { status: "blocked_pending_runtime_support", blockers: ["quest_webtransport_path_not_verified"] },
    },
    gatewayRuntime: {
      target: "bun-hono-http3",
      localVerifiedFallback: "node-hono-ws",
      blockers: [],
    },
    backends: {
      pythonFastApi: {
        status: "source_present_not_executed",
        websocketPath: "/voice/realtime/ws",
        transportProxy: {
          status: "not_configured",
          backendUrlConfigured: false,
          readyForLiveDialog: false,
          blockers: ["python_backend_websocket_url_not_configured"],
        },
        blockers: ["python_backend_not_executed"],
      },
    },
    protocolLanes: [
      {
        id: "websocket-media",
        protocol: "websocket",
        role: "media-transport",
        status: "working_spike_transport",
        mediaAllowed: true,
        blockers: [],
        notes: "WebSocket media lane.",
      },
      {
        id: "webtransport-http3-media",
        protocol: "webtransport",
        role: "media-transport",
        status: "proposal_required",
        mediaAllowed: false,
        blockers: ["quest_webtransport_path_not_verified"],
        notes: "Evidence gated future lane.",
      },
    ],
    recommendedProtocolSelection: {
      selectedLane: {
        id: "websocket-media",
        protocol: "websocket",
        role: "media-transport",
        status: "working_spike_transport",
        mediaAllowed: true,
        blockers: [],
        notes: "WebSocket media lane.",
      },
      rejectedLaneReasons: [
        { id: "webtransport-http3-media", reason: "proposal_required", blockers: ["quest_webtransport_path_not_verified"] },
      ],
    },
  };
}

type CoverageFactsFixture = {
  environmentId: string | null;
  safetyCriticalTraceTags: string[];
  requiredTraceTags: string[];
  actorRoles: string[];
};

function clientWithCoverageStationOne(stationOne: {
  scenarioId: string;
  status: "activation_ready" | "draft_blocked";
  coverageFacts: CoverageFactsFixture;
}): AdminControlPlaneClient & FacultyCompileLockClient {
  const client = fakeControlPlaneClient();
  const baseBlueprint = client.getStep2CsSeedBlueprint;
  client.getStep2CsSeedBlueprint = async () => ({
    ...(await baseBlueprint()),
    stationSlots: Array.from({ length: 12 }, (_, index) => ({
      slotId: `station_${index + 1}`,
      order: index + 1,
      label: `Station ${index + 1}`,
      requiredEnvironmentIds: [
        index === 0
          ? "ed_exam_bay_v1"
          : index === 1
            ? "sports_medicine_clinic_room_v1"
            : `environment_${index + 1}`,
      ],
      requiredTraceTags: [`trace_${index + 1}`],
    })),
    requiredSafetyCriticalTraceTags: ["ecg_request", "stroke_team_activation"],
  });
  const baseQueue = client.getStep2CsSeedStationRunQueue;
  client.getStep2CsSeedStationRunQueue = async () => {
    const queue = await baseQueue();
    return {
      ...queue,
      stationQueue: queue.stationQueue.map((station, index) =>
        index === 0
          ? {
              ...station,
              scenarioId: stationOne.scenarioId,
              status: stationOne.status,
              blockers: stationOne.status === "activation_ready" ? [] : ["scenario_not_approved"],
              coverageFacts: stationOne.coverageFacts,
            }
          : station,
      ),
    };
  };
  return client;
}

const ED_COVERAGE_FACTS: CoverageFactsFixture = {
  environmentId: "ed_exam_bay_v1",
  safetyCriticalTraceTags: ["vitals_review", "ecg_request", "urgent_escalation", "team_communication"],
  requiredTraceTags: [
    "history_opqrst",
    "risk_factor_question",
    "associated_symptom_question",
    "vitals_review",
    "ecg_request",
    "urgent_escalation",
    "team_communication",
    "family_communication",
    "empathy_statement",
    "patient_note_submitted",
  ],
  actorRoles: ["patient", "family", "nurse"],
};

const STROKE_COVERAGE_FACTS: CoverageFactsFixture = {
  environmentId: "ed_stroke_bay_v1",
  safetyCriticalTraceTags: ["last_known_well", "stroke_team_activation", "oral_handoff"],
  requiredTraceTags: [
    "last_known_well",
    "focused_neuro_assessment",
    "anticoagulant_question",
    "glucose_or_vitals_review",
    "stroke_team_activation",
    "oral_handoff",
    "family_communication",
    "patient_note_submitted",
  ],
  actorRoles: ["patient", "family", "nurse", "consultant"],
};

function fakeControlPlaneClient(): AdminControlPlaneClient & FacultyCompileLockClient {
  return {
    getStep2CsSeedBlueprint: async () => ({
      blueprintId: "blueprint_openclinxr_step2cs_style_seed_v1",
      title: "OpenClinXR Step 2 CS-Style 12-Station Seed Form",
      stationSlots: Array.from({ length: 12 }, (_, index) => ({
        slotId: `station_${index + 1}`,
        order: index + 1,
        label: `Station ${index + 1}`,
        requiredEnvironmentIds: [`environment_${index + 1}`],
        requiredTraceTags: [`trace_${index + 1}`],
      })),
      timing: { doorwaySeconds: 60, encounterSeconds: 900, noteSeconds: 600, breakAfterStationOrders: [3, 6, 9] },
      requiredTraceTags: ["history", "exam", "counseling"],
      requiredSafetyCriticalTraceTags: ["stroke_team_activation"],
    }),
    getStep2CsSeedBlueprintReadiness: async () => ({
      blueprintId: "blueprint_openclinxr_step2cs_style_seed_v1",
      canAssembleReadyForm: false,
      stationCount: { required: 12, candidate: 12, activationEligible: 1 },
      consideredScenarioIds: [
        "ed_chest_pain_priority_v1",
        "clinic_abdominal_pain_interpreter_v1",
        ...Array.from({ length: 10 }, (_, index) => `draft_scenario_${index + 1}`),
      ],
      activationEligibleScenarioIds: ["ed_chest_pain_priority_v1"],
      blockedScenarioIds: [
        { scenarioId: "clinic_abdominal_pain_interpreter_v1", reason: "not_approved" },
        ...Array.from({ length: 10 }, (_, index) => ({ scenarioId: `draft_scenario_${index + 1}`, reason: "not_approved" as const })),
      ],
      missingScenarioSlotIds: [],
    }),
    getStep2CsSeedTimingPlan: async () => ({
      blueprintId: "blueprint_openclinxr_step2cs_style_seed_v1",
      stationWindows: Array.from({ length: 12 }, (_, index) => ({
        stationOrder: index + 1,
        slotId: `station_${index + 1}`,
        label: `Station ${index + 1}`,
        doorway: { startsAtSecond: index * 1560, endsAtSecond: index * 1560 + 60, durationSeconds: 60 },
        encounter: { startsAtSecond: index * 1560 + 60, endsAtSecond: index * 1560 + 960, durationSeconds: 900 },
        note: { startsAtSecond: index * 1560 + 960, endsAtSecond: (index + 1) * 1560, durationSeconds: 600 },
      })),
      breakCheckpoints: [
        { afterStationOrder: 3, atSecond: 4680 },
        { afterStationOrder: 6, atSecond: 9360 },
        { afterStationOrder: 9, atSecond: 14040 },
      ],
      breakWindows: [],
      totalStationTimeSeconds: 18720,
      totalBreakTimeSeconds: 0,
      totalFormTimeSeconds: 18720,
    }),
    getStep2CsSeedStationRunQueue: async () => ({
      blueprintId: "blueprint_openclinxr_step2cs_style_seed_v1",
      canStartLearnerExam: false,
      stationQueue: Array.from({ length: 12 }, (_, index) => ({
        stationOrder: index + 1,
        slotId: `station_${index + 1}`,
        label: `Station ${index + 1}`,
        scenarioId: index === 8 ? "clinic_abdominal_pain_interpreter_v1" : index === 0 ? "ed_chest_pain_priority_v1" : `draft_scenario_${index + 1}`,
        scenarioVersion: 1,
        status: index === 0 ? "activation_ready" : index === 1 ? "governance_blocked" : "draft_blocked",
        blockers: index === 0 ? [] : index === 1 ? ["dialogue_seed_replay_not_ready"] : ["scenario_not_approved"],
        timing: {
          stationOrder: index + 1,
          slotId: `station_${index + 1}`,
          label: `Station ${index + 1}`,
          doorway: { startsAtSecond: index * 1560, endsAtSecond: index * 1560 + 60, durationSeconds: 60 },
          encounter: { startsAtSecond: index * 1560 + 60, endsAtSecond: index * 1560 + 960, durationSeconds: 900 },
          note: { startsAtSecond: index * 1560 + 960, endsAtSecond: (index + 1) * 1560, durationSeconds: 600 },
        },
      })),
      breakCheckpoints: [
        { afterStationOrder: 3, atSecond: 4680 },
        { afterStationOrder: 6, atSecond: 9360 },
        { afterStationOrder: 9, atSecond: 14040 },
      ],
      breakWindows: [],
      totalStationTimeSeconds: 18720,
      totalBreakTimeSeconds: 0,
      totalFormTimeSeconds: 18720,
      summary: { activationReady: 1, draftBlocked: 10, governanceBlocked: 1, missingScenario: 0 },
    }),
    getRuntimeProviderReadiness: async () => fakeRuntimeProviderReadiness(),
    getDynamicEncounterFactoryPlanning: async () => ({
      source: "scenario_bank_dynamic_encounter_factory_planning",
      claimBoundary: "review_gated_factory_metadata_only",
      anchorScenarioId: "ed_chest_pain_priority_v1",
      nextFactoryPlanningScenarioId: "ed_chest_pain_priority_v2",
      nextFactoryPlanningScenarioSelectionMode: "next_scenario_fallback",
      learnerUseBoundary: "activation_ready_only",
      scenarios: [
        {
          factoryPlanningOrder: 1,
          scenarioId: "ed_chest_pain_priority_v1",
          title: "Emergency chest pain priority assessment",
          encounterFactoryInputSummary: {
            factorySelectionClaimBoundary: "review_gated_factory_metadata_only",
            actorAssetWorkOrderCount: 3,
            environmentAssetWorkOrderCount: 1,
            equipmentAssetWorkOrderCount: 6,
            sharedAssetLookupKeys: ["actor:patient", "actor:family"],
            dynamicBehaviorTraceTags: ["ecg_request", "family_communication"],
          },
          humanoidPerformanceContract: {
            claimBoundary: "case_definition_humanoid_performance_metadata_only",
            actorCount: 3,
            locomotionActorRoles: ["family", "nurse", "patient"],
            expressionActorRoles: ["family", "nurse", "patient"],
            gazeActorRoles: ["family", "nurse", "patient"],
            lipSyncActorRoles: ["family", "nurse", "patient"],
            interactiveActorRoles: ["family", "nurse", "patient"],
            emotionStateCount: 9,
            dialogueDrivenVisemeMappingRequired: true,
            gazeTargetingRequired: true,
            locomotionPlanningRequired: true,
            notEvidenceFor: [
              "generated_humanoid_asset_readiness",
              "animation_quality",
              "quest_readiness",
              "runtime_readiness",
              "clinical_validity",
            ],
          },
        },
      ],
      routeContractBoundary: {
        posture: "read_only_review_packet",
        providerExecutionAllowed: false,
        runtimeExecutionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
      },
    }),
    getRuntimeSelectionReviewPacket: async () => ({
      schemaVersion: "openclinxr.encounter-runtime-selection-review-packet.v1",
      source: "api_local_runtime_bundle_fixture",
      reviewPacketMode: "read_only_guarded_runtime_handoff",
      selectedScenarioId: "ed_chest_pain_priority_v1",
      selectedEncounterId: "ed_chest_pain_local_encounter",
      selectedStationId: "ed_chest_pain_station_v1",
      selectedRuntimeAssetBundleId: "local_exam_run:ed_chest_pain_local_encounter:runtime-assets",
      handoffArtifactsInternallyPaired: true,
      runtimeCandidates: { model: "mock", voice: "mock" },
      guardedRuntimeSelectorDecision: {
        selectionStatus: "disabled_guard_not_runtime_execution",
        claimBoundary: "guarded_runtime_selector_seam_not_runtime_execution",
        runtimeExecutionAllowed: false,
        learnerLaunchAllowed: false,
        providerExecutionPerformed: false,
        uiLaunchPerformed: false,
        questEvidenceRefreshed: false,
        blockers: ["runtime_selector_disabled_guard_not_wired"],
      },
      publicationPayloadLinkage: {
        source: "encounter_publication_payloads",
        status: "blocked",
        blockers: ["humanoid_realism_requirement_actor_missing:family"],
        localMaterializationHandoff: {
          requestId: "encounter_assets_ed_chest_pain_priority_executable_v1",
          scenarioId: "ed_chest_pain_priority_v2",
          rootPath: ".openclinxr/encounter-factory/ed_chest_pain_priority_v2/encounter_assets_ed_chest_pain_priority_executable_v1",
          plannedOutputCount: 8,
          materializedOutputCount: 0,
          allOutputsPlannedMetadataOnly: true,
        },
        assetNeedsReadiness: {
          readyForDeterministicGeneration: true,
          missingRequiredAssetNeedIds: [],
          blockers: [],
          requiredHumanoidRoles: ["patient", "family", "nurse"],
          animationRequirementCount: 3,
          emotionRequirementCount: 3,
          gazeRequirementCount: 3,
          lipSyncRequirementCount: 3,
          sharedAssetLibrarySemanticKeyCount: 8,
        },
        realismEvidenceRefs: {
          claimBoundary: "metadata_only_not_runtime_or_visual_quality_evidence",
          refIds: ["humanoid-realism-gate", "runtime-realism-evidence-check", "visual-qa-evidence-check"],
          refs: [
            { refId: "humanoid-realism-gate", evidenceRef: "encounter-publication-realism://scenario/request/humanoid-realism-gate/3-actors", requiredBefore: "guarded_runtime_wiring", status: "required_not_attached", notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"] },
          ],
          requiredBefore: "guarded_runtime_wiring",
          runtimeExecutionAllowed: false,
          providerExecutionPerformed: false,
          questReadinessClaimed: false,
        },
        actorEquipmentMaterializationGate: {
          claimBoundary: "materialization_contract_metadata_only_not_runtime_readiness",
          runtimeSelectionBlockedUntilEvidenceAttached: true,
          actorBlockers: ["shared_neutral_humanoid_reuse_blocks_actor_specific_asset_readiness"],
          equipmentBlockers: ["generic_equipment_reuse_blocks_equipment_specific_asset_readiness"],
          caveats: [
            "shared_neutral_humanoid_reuse_is_local_runtime_scaffolding_until_actor_specific_mesh_rig_hair_face_clothing_animation_evidence_attaches",
            "generic_equipment_reuse_is_local_runtime_scaffolding_until_equipment_specific_mesh_prefab_scale_placement_affordance_variant_evidence_attaches",
          ],
          recommendedNextActions: [
            "attach_actor_specific_humanoid_materialization_evidence",
            "attach_equipment_specific_materialization_evidence",
          ],
          notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
        },
      },
      operatorReviewReadiness: {
        status: "not_ready_for_operator_review",
        reviewedArtifactCount: 4,
        blockingArtifactCount: 2,
        blockerIds: ["runtime_selector_disabled_guard_not_wired", "publication_payload_not_materialized"],
        requiredOperatorActions: [
          "materialize_or_attach_generated_assets_before_guarded_runtime_wiring",
          "attach_actor_specific_humanoid_materialization_evidence",
          "attach_equipment_specific_materialization_evidence",
          "attach_humanoid_runtime_visual_qa_evidence_refs",
          "confirm_provider_execution_remains_disabled_until_explicit_approval",
          "confirm_runtime_selector_remains_disabled_until_evidence_gates_clear",
        ],
        materializationRequiredBeforeRuntime: true,
        providerExecutionAllowed: false,
        runtimeExecutionAllowed: false,
        questEvidenceRefreshAllowed: false,
        claimBoundary: "operator_review_readiness_metadata_only",
      },
      materializationInputReviewDecisionRecord: {
        schemaVersion: "openclinxr.encounter-materialization-input-review-decision-record.v1",
        source: "admin_materialization_input_review_decisions",
        requestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
        scenarioId: "ed_chest_pain_priority_v1",
        decisionCount: 2,
        reviewedDecisionCount: 1,
        heldDecisionCount: 1,
        decisions: [
          {
            actionId: "review_actor_materialization_inputs",
            reviewerId: "asset_pipeline_reviewer",
            decision: "reviewed_metadata_only",
            comments: "Actor materialization input metadata reviewed; evidence remains required.",
            evidenceRefs: ["encounter-materialization-input-manifest-ed-chest-pain-2026-05-28"],
            reviewedAt: "2026-05-28T06:40:00.000Z",
          },
          {
            actionId: "hold_equipment_materialization_inputs",
            reviewerId: "asset_pipeline_reviewer",
            decision: "held_metadata_only",
            comments: "Equipment input metadata held until equipment-specific evidence attaches.",
            evidenceRefs: ["encounter-materialization-input-manifest-ed-chest-pain-2026-05-28"],
            reviewedAt: "2026-05-28T06:41:00.000Z",
          },
        ],
        providerExecutionAllowed: false,
        runtimeExecutionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
        claimBoundary: "metadata_only_materialization_input_review_decisions",
        notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
      },
      materializationAttachmentPlanSummary: {
        schemaVersion: "openclinxr.encounter-materialization-attachment-plan-summary.v1",
        source: "encounter_materialization_attachment_plan",
        scenarioId: "ed_chest_pain_priority_v1",
        actorAttachmentSlotCount: 12,
        equipmentAttachmentSlotCount: 24,
        missingAttachmentCount: 36,
        actorRequiredCueIds: [
          "actor_specific_body_profile_required",
          "actor_specific_clothing_required",
          "actor_specific_hair_face_required",
          "actor_specific_rig_preservation_required",
        ],
        equipmentRequiredCueIds: [
          "scenario_specific_equipment_variant_evidence",
          "equipment_scale_validation_evidence",
          "equipment_placement_anchor_evidence",
          "clinical_affordance_evidence",
        ],
        blockerIds: [
          "actor_materialization_attachment_missing:patient_ed_chest_pain_v1:actor_specific_body_profile_required",
          "equipment_materialization_attachment_missing:exam_room_ecg_cart:clinical_affordance_evidence",
        ],
        providerExecutionPerformed: false,
        runtimeSelectionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
        claimBoundary: "metadata_only_materialization_attachment_plan",
      },
      materializationEvidenceAttachmentSummary: {
        schemaVersion: "openclinxr.encounter-materialization-evidence-attachment-summary.v1",
        source: "encounter_materialization_evidence_attachments",
        scenarioId: "ed_chest_pain_priority_v1",
        totalRequiredSlotCount: 36,
        attachedSlotCount: 36,
        missingSlotCount: 0,
        heldOrInvalidAttachmentCount: 0,
        allRequiredSlotsSatisfied: true,
        blockerIds: [
          "materialization_evidence_attachment_missing:actor-materialization-attachment:patient_ed_chest_pain_v1:actor_specific_clothing_required",
          "materialization_evidence_attachment_missing:equipment-materialization-attachment:exam_room_ecg_cart:clinical_affordance_evidence",
        ],
        providerExecutionPerformed: false,
        runtimeSelectionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
        claimBoundary: "metadata_only_materialization_evidence_attachment_summary",
      },
      runtimeRealismEvidenceInputReviewDecisionRecord: {
        schemaVersion: "openclinxr.runtime-realism-evidence-input-review-decision-record.v1",
        source: "admin_runtime_realism_evidence_input_review_decisions",
        scenarioId: "ed_chest_pain_priority_v1",
        decisionCount: 2,
        reviewedDecisionCount: 1,
        heldDecisionCount: 1,
        decisions: [
          {
            inputId: "runtime-realism-evidence-input:patient_ed_chest_pain_v1",
            inputKind: "runtime_realism_signal_input",
            reviewerId: "runtime_reviewer",
            decision: "reviewed_metadata_only",
            comments: "Runtime actor evidence input reviewed as metadata only.",
            evidenceRefs: ["runtime-realism-evidence-input://patient"],
            reviewedAt: "2026-05-28T10:20:00.000Z",
          },
          {
            inputId: "visual-qa-evidence-input:exam_room_ecg_cart",
            inputKind: "visual_qa_review_input",
            reviewerId: "runtime_reviewer",
            decision: "held_metadata_only",
            comments: "Visual QA equipment input held until evidence attaches.",
            evidenceRefs: ["visual-qa-evidence-input://ecg-cart"],
            reviewedAt: "2026-05-28T10:21:00.000Z",
          },
        ],
        providerExecutionAllowed: false,
        runtimeExecutionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
        productionAssetReadinessClaimed: false,
        clinicalValidityClaimed: false,
        scoringValidityClaimed: false,
        claimBoundary: "metadata_only_runtime_realism_evidence_input_review_decisions",
        notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
      },
      runtimeVisualEvidenceAttachmentSummary: {
        schemaVersion: "openclinxr.runtime-realism-evidence-attachment-summary.v1",
        source: "runtime_realism_evidence_input_review_decisions",
        scenarioId: "ed_chest_pain_priority_v1",
        runtimeActorEvidenceInputCount: 1,
        visualQaEvidenceInputCount: 1,
        reviewedMetadataOnlyCount: 1,
        heldMetadataOnlyCount: 1,
        attachedRuntimeEvidenceCount: 0,
        attachedVisualQaEvidenceCount: 0,
        reviewedMetadataOnlyInputIds: ["runtime-realism-evidence-input:patient_ed_chest_pain_v1"],
        heldMetadataOnlyInputIds: ["visual-qa-evidence-input:exam_room_ecg_cart"],
        blockerIds: [
          "runtime_realism_evidence_not_attached_to_encounter_bundle",
          "visual_qa_evidence_not_attached_to_encounter_bundle",
        ],
        providerExecutionAllowed: false,
        runtimeExecutionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
        productionAssetReadinessClaimed: false,
        clinicalValidityClaimed: false,
        scoringValidityClaimed: false,
        claimBoundary: "runtime_visual_evidence_attachment_summary_metadata_only_until_artifacts_attach",
        notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
      },
      runtimeVisualEvidenceAttachmentActionPacket: {
        schemaVersion: "openclinxr.runtime-visual-evidence-attachment-action-packet.v1",
        source: "runtime_visual_evidence_attachment_summary",
        scenarioId: "ed_chest_pain_priority_v1",
        actionMode: "metadata_only_attachment_actions_not_runtime_execution",
        availableActions: [
          {
            actionId: "attach_runtime_realism_evidence_refs",
            status: "available",
            requiredInputCount: 1,
            reviewedMetadataOnlyCount: 1,
            heldMetadataOnlyCount: 0,
            attachedEvidenceCount: 0,
            blockerIds: ["runtime_realism_evidence_not_attached_to_encounter_bundle"],
            providerExecutionAllowed: false,
            runtimeExecutionAllowed: false,
            learnerLaunchAllowed: false,
            claimBoundary: "runtime_visual_evidence_attachment_action_not_runtime_execution",
          },
          {
            actionId: "attach_visual_qa_evidence_refs",
            status: "available",
            requiredInputCount: 1,
            reviewedMetadataOnlyCount: 0,
            heldMetadataOnlyCount: 1,
            attachedEvidenceCount: 0,
            blockerIds: ["visual_qa_evidence_not_attached_to_encounter_bundle"],
            providerExecutionAllowed: false,
            runtimeExecutionAllowed: false,
            learnerLaunchAllowed: false,
            claimBoundary: "runtime_visual_evidence_attachment_action_not_runtime_execution",
          },
        ],
        providerExecutionAllowed: false,
        runtimeExecutionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
        productionAssetReadinessClaimed: false,
        clinicalValidityClaimed: false,
        scoringValidityClaimed: false,
        claimBoundary: "metadata_only_runtime_visual_evidence_attachment_actions",
        notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
      },
      runtimeExecutionAllowed: false,
      learnerLaunchAllowed: false,
      providerExecutionPerformed: false,
      uiLaunchPerformed: false,
      questEvidenceRefreshed: false,
      broadVerificationPerformed: false,
      reviewerChecklist: [
        { checkId: "confirm_selector_guard_remains_disabled", status: "required_before_runtime_wiring", blockerIds: ["runtime_selector_disabled_guard_not_wired"] },
      ],
      blockers: ["runtime_selector_disabled_guard_not_wired", "publication_payload_not_materialized"],
      nextAllowedStep: "review_publication_materialization_blockers_before_guarded_wiring",
      claimBoundary: "runtime_selection_review_packet_not_runtime_execution",
      notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
    }),
    submitScenarioSceneGenerationMaterializationInputReview: async (input) => ({
      schemaVersion: "openclinxr.encounter-materialization-input-review-decision-record.v1",
      source: "admin_materialization_input_review_decisions",
      requestId: input.requestId,
      scenarioId: "peds_asthma_parent_anxiety_v1",
      decisionCount: input.decisions.length,
      reviewedDecisionCount: input.decisions.filter((decision) => decision.decision === "reviewed_metadata_only").length,
      heldDecisionCount: input.decisions.filter((decision) => decision.decision === "held_metadata_only").length,
      decisions: input.decisions.map((decision) => ({
        actionId: decision.actionId,
        reviewerId: "admin_materialization_input_reviewer",
        decision: decision.decision,
        comments: decision.comments,
        evidenceRefs: decision.evidenceRefs,
        reviewedAt: "2026-05-28T10:00:00.000Z",
      })),
      providerExecutionAllowed: false,
      runtimeExecutionAllowed: false,
      learnerLaunchAllowed: false,
      questEvidenceRefreshAllowed: false,
      productionAssetReadinessClaimed: false,
      clinicalValidityClaimed: false,
      scoringValidityClaimed: false,
      claimBoundary: "metadata_only_materialization_input_review_decisions",
      notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
    }),
    submitRuntimeRealismEvidenceInputReview: async (input) => ({
      schemaVersion: "openclinxr.runtime-realism-evidence-input-review-decision-record.v1",
      source: "admin_runtime_realism_evidence_input_review_decisions",
      scenarioId: input.scenarioId ?? "peds_asthma_parent_anxiety_v1",
      decisionCount: input.decisions.length,
      reviewedDecisionCount: input.decisions.filter((decision) => decision.decision === "reviewed_metadata_only").length,
      heldDecisionCount: input.decisions.filter((decision) => decision.decision === "held_metadata_only").length,
      decisions: input.decisions.map((decision) => ({
        inputId: decision.inputId,
        inputKind: decision.inputKind,
        reviewerId: "admin_runtime_realism_evidence_reviewer",
        decision: decision.decision,
        comments: decision.comments,
        evidenceRefs: decision.evidenceRefs,
        reviewedAt: "2026-05-28T10:15:00.000Z",
      })),
      providerExecutionAllowed: false,
      runtimeExecutionAllowed: false,
      learnerLaunchAllowed: false,
      questEvidenceRefreshAllowed: false,
      productionAssetReadinessClaimed: false,
      clinicalValidityClaimed: false,
      scoringValidityClaimed: false,
      claimBoundary: "metadata_only_runtime_realism_evidence_input_review_decisions",
      notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
    }),
    getRuntimeProtocolPosture: async () => fakeRuntimeProtocolPosture(),
    getRealtimeVoicePosture: async () => fakeRealtimeVoicePosture(),
    createLocalReviewReplaySeed: async () => ({
      stationRunId: "run_ed_chest_pain_priority_v1_admin_review_seed",
    }),
    getReviewReplayReadinessSummary: async (input) => ({
      stationRunId: input.stationRunId,
      replayEvidenceReady: false,
      facultyReviewSafe: true,
      runtimeVisualEvidenceReplayProjection: {
        schemaVersion: 'openclinxr.runtime-visual-evidence-replay-projection.v1',
        source: 'runtime_visual_evidence_attachment_record_summary',
        stationRunId: input.stationRunId,
        scenarioId: 'ed_chest_pain_priority_v1',
        reviewedMetadataOnlyCount: 2,
        heldMetadataOnlyCount: 1,
        acceptedAttachmentRefCount: 3,
        runtimeEvidenceRefCount: 1,
        visualQaEvidenceRefCount: 2,
        acceptedActionIds: ["attach_runtime_realism_evidence_refs", "attach_visual_qa_evidence_refs"],
        rawPayloadDisplayed: false,
        providerExecutionAllowed: false,
        runtimeExecutionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
        productionAssetReadinessClaimed: false,
        clinicalValidityClaimed: false,
        scoringValidityClaimed: false,
        replayEvidenceReady: false,
        blockerIds: ["runtime_realism_evidence_not_attached_to_encounter_bundle"],
        nextActions: [
          "review 3 accepted metadata-only runtime/visual refs before scenario iteration",
          "keep runtime, learner, Quest, production, clinical, and scoring gates blocked until real runtime and visual-QA evidence clears review",
        ],
        uiXrConsumerOperatorWorkflowSummary: {
          schemaVersion: "openclinxr.ui-xr-runtime-evidence-consumer-workflow-summary.v1",
          source: "ui_xr_runtime_evidence_consumer_operator_workflow",
          scenarioId: "ed_chest_pain_priority_v1",
          acceptedAttachmentRefCount: 3,
          runtimeEvidenceRefCount: 1,
          visualQaEvidenceRefCount: 2,
          targetRoute: "/runtime/visual-evidence-attachments",
          method: "POST",
          submitBodyRef: "submitRuntimeVisualEvidenceAttachmentInput",
          submitPreview: {
            route: "/runtime/visual-evidence-attachments",
            bodyRef: "submitRuntimeVisualEvidenceAttachmentInput",
            attachmentCount: 3,
            actionIds: ["attach_runtime_realism_evidence_refs", "attach_visual_qa_evidence_refs"],
            inputIds: ["runtime-realism-evidence-input:patient_ed_chest_pain_v1"],
            localArtifactPaths: ["metadata-only-admin-review/runtime-realism-evidence-input_patient_ed_chest_pain_v1.json"],
            rawPayloadDisplayed: false,
            claimBoundary: "ui_xr_consumer_workflow_submit_preview_metadata_only",
          },
          reviewerAction: "submit_metadata_only_runtime_visual_evidence_refs",
          preflightChecks: ["scenario_id_matches_payload_and_expected_scenario", "raw_payload_hidden"],
          nextActions: ["submit metadata-only UI-XR runtime/visual refs through the guarded attachment route"],
          rawPayloadDisplayed: false,
          providerExecutionAllowed: false,
          runtimeExecutionAllowed: false,
          learnerLaunchAllowed: false,
          questEvidenceRefreshAllowed: false,
          productionAssetReadinessClaimed: false,
          clinicalValidityClaimed: false,
          scoringValidityClaimed: false,
          blockerIds: ["ui_xr_consumer_refs_are_metadata_only_not_runtime_or_visual_proof"],
          claimBoundary: "summary_only_ui_xr_consumer_workflow_not_raw_payload_or_readiness",
          notEvidenceFor: ["provider_availability", "runtime_readiness", "learner_launch_readiness", "quest_readiness", "production_asset_readiness", "clinical_validity", "scoring_validity"],
        },
        claimBoundary: 'summary_only_runtime_visual_evidence_replay_projection_not_raw_payload_or_readiness',
        notEvidenceFor: ["runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
      },
      timelineEntryCount: 1,
      traceEventCount: 2,
      durableEventCount: 1,
      redactedDurableEventCount: 1,
      missingRequiredBehaviorCount: 1,
      lateBehaviorCount: 1,
      safetySignalCount: 1,
      blockers: ["missing_required_behavior", "late_behavior_present"],
      recommendedNextAction: "review_missing_required_behavior",
      replayBoundary: "summary_only_faculty_review_not_score_use",
      xrTraceEvidenceSummary: {
        stationRunId: input.stationRunId,
        source: "ui_xr_runtime_trace",
        evidenceRef: "window.__openClinXrTraceActionHandoffEvidence",
        activeLocomotionSource: "keyboard",
        locomotionDistanceMeters: 0.4,
        locomotionTurnRadians: 0.12,
        interactionSignalRefs: ["trace_action:ecg_request", "dom_click_trace_button"],
        latestTraceTag: "ecg_request",
        latestTraceLatencyMs: 12.5,
        blockers: ["headset_input_not_claimed"],
        claimBoundary: "xr_trace_evidence_summary_not_score_use_quest_readiness_clinical_validity_or_raw_payload_readiness",
      },
      runtimeEvidenceGateRefs: [
        {
          gateId: "runtime_realism_evidence",
          status: "pending",
          evidenceRefs: [],
          requiredSignalIds: ["dialogue_viseme_and_gaze_mapping"],
          blockers: ["runtime_realism_evidence_not_attached_to_encounter_bundle"],
          notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
          claimBoundary: "runtime_evidence_gate_ref_not_learner_or_quest_readiness",
        },
        {
          gateId: "quest_runtime_evidence",
          status: "pending",
          evidenceRefs: [],
          requiredSignalIds: ["worn_headset_or_documented_quest_webxr_evidence"],
          blockers: ["quest_runtime_evidence_not_attached_to_encounter_bundle"],
          notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
          claimBoundary: "runtime_evidence_gate_ref_not_learner_or_quest_readiness",
        },
      ],
      generatedBundlePosture: {
        bundleId: "local_exam_run:ed_chest_pain_local_encounter:runtime-assets",
        scenarioId: "ed_chest_pain_priority_v1",
        stationId: "ed_chest_pain_station_v1",
        status: "blocked",
        learnerRuntimeUseBlocked: true,
        learnerRuntimeUseBlockers: [
          "runtime_realism_evidence_not_attached_to_encounter_bundle",
          "quest_runtime_evidence_not_attached_to_encounter_bundle",
        ],
        pendingEvidenceGateIds: ["runtime_realism_evidence", "quest_runtime_evidence"],
        attachedEvidenceGateIds: [],
        publicationArtifactRefs: {
          sceneManifest: "local_exam_run:ed_chest_pain_local_encounter:runtime-assets:scene-manifest.v1.json",
          learnerRuntimeBundle: "local_exam_run:ed_chest_pain_local_encounter:runtime-assets:learner-runtime-bundle.v1.json",
        },
        claimBoundary: "generated_bundle_posture_blocks_learner_use_until_evidence_gates_attach",
        notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
      },
      reviewPacketEvidenceHandoff: {
        reviewPacketRef: `review_packet:${input.stationRunId}`,
        traceEventRefs: [`trace_event:${input.stationRunId}:2`, `trace_event:${input.stationRunId}:3`],
        patientNoteRef: `patient_note:${input.stationRunId}:960`,
        actorTurnRefs: [`actor_turn:${input.stationRunId}:4`],
        timelineEntryCount: 1,
        patientNoteAttached: true,
        actorTurnCount: 1,
        privatePayloadRedacted: true,
        claimBoundary: "review_packet_handoff_summary_only_no_private_payloads",
      },
      caseDefinedHumanoidPerformanceContract: {
        claimBoundary: "case_definition_humanoid_performance_metadata_only",
        actorCount: 3,
        locomotionActorRoles: ["patient", "nurse", "family"],
        expressionActorRoles: ["patient", "nurse", "family"],
        gazeActorRoles: ["patient", "nurse", "family"],
        lipSyncActorRoles: ["patient", "nurse", "family"],
        interactiveActorRoles: ["patient", "nurse", "family"],
        emotionStateCount: 2,
        dialogueDrivenVisemeMappingRequired: true,
        gazeTargetingRequired: true,
        locomotionPlanningRequired: true,
        notEvidenceFor: [
          "generated_humanoid_asset_readiness",
          "animation_quality",
          "quest_readiness",
          "runtime_readiness",
          "clinical_validity",
        ],
      },
      assetReleaseLadderReplayProjection: {
        schemaVersion: "openclinxr.asset-release-ladder-replay-projection.v1",
        source: "scenario_asset_production_readiness_ladder",
        scenarioId: "ed_chest_pain_priority_v1",
        productionReady: false,
        assetCount: 9,
        productionReadyAssetCount: 2,
        blockedAssetCount: 7,
        missingRequiredAssetCount: 0,
        stationBudgetStatus: "ready",
        blockerCount: 8,
        blockerIds: ["asset_release_ladder_blocked:patient_robert_hayes_character"],
        blockedAssets: [
          {
            assetId: "patient_robert_hayes_character",
            blockerCount: 2,
            firstBlockedStep: "provenance_license",
            blockerIds: ["license_review_required", "optimization_report_missing"],
          },
        ],
        providerExecutionAllowed: false,
        runtimeExecutionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
        productionAssetReadinessClaimed: false,
        clinicalValidityClaimed: false,
        scoringValidityClaimed: false,
        claimBoundary: "summary_only_asset_release_ladder_replay_projection_not_release_readiness",
        notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
      },
    }),
    getScenarioBankMaturity: async () => ({
      scenarioCount: 12,
      targetScenarioCount: 12,
      missingScenarioCount: 0,
      activationEligibleScenarioIds: ["ed_chest_pain_priority_v1"],
      blockedScenarioIds: Array.from({ length: 11 }, (_, index) => ({
        scenarioId: `blocked_scenario_${index + 1}`,
        reason: "not_approved",
      })),
      statusCounts: {
        approved: 1,
        draft: 11,
        retired: 0,
      },
      validationStageCounts: {
        stage_0_synthetic_draft: 11,
        stage_1_expert_reviewed: 1,
        stage_2_pilot_ready: 0,
        stage_3_validated: 0,
      },
      clinicalSettings: Array.from({ length: 12 }, (_, index) => `clinical_setting_${index + 1}`),
      actorRoleCoverage: ["consultant", "family", "interpreter", "medical_assistant", "nurse", "patient", "physician", "respiratory_therapist", "system"],
      hiddenFactPolicy: {
        redactsAll: true,
        requiresTriggerForAll: true,
      },
      fixtureCompleteness: { missingRequiredActorRoles: [] },
      communicationProfileCoverage: {
        completeScenarioIds: ["ed_chest_pain_priority_v1", "peds_asthma_parent_anxiety_v1"],
        incompleteScenarioIds: [],
        actorCount: {
          total: 4,
          withCommunicationProfile: 4,
        },
      },
      pressureActorCoverage: {
        completeScenarioIds: Array.from({ length: 12 }, (_, index) => `scenario_${index + 1}`),
        incompleteScenarioIds: [],
        scenarioCountWithNonPatientActors: 12,
        minimumNonPatientActorCount: 1,
      },
      traceabilityCoverage: {
        completeScenarioIds: Array.from({ length: 12 }, (_, index) => `scenario_${index + 1}`),
        incompleteScenarioIds: [],
        requiredTraceTagsCoveredByRubric: true,
        eventTagsWithinRequiredTraceTags: true,
        safetyCriticalTagsWithinRequiredTraceTags: true,
      },
      dialogueSeedCoverage: {
        seededScenarioIds: Array.from({ length: 12 }, (_, index) => `scenario_${index + 1}`),
        guardrailProbeScenarioIds: Array.from({ length: 12 }, (_, index) => `scenario_${index + 1}`),
      },
      sharedAssetReuseMaturity: {
        claimBoundary: "scenario_bank_shared_asset_reuse_metadata_only",
        lookupKeyCount: 72,
        reusableLookupKeyCount: 9,
        duplicateLookupKeyCount: 14,
        scenarioCountWithLookupKeys: 12,
        scenarioCountWithReusableKeys: 10,
        topReusableLookupKeys: [
          { lookupKey: "semantic::equipment::bedside_monitor", scenarioCount: 2 },
        ],
        lruReuseCandidateScenarioIds: Array.from({ length: 12 }, (_, index) => `scenario_${index + 1}`),
        notEvidenceFor: [
          "generated_asset_readiness",
          "shared_asset_library_materialization",
          "quest_readiness",
          "runtime_readiness",
          "production_asset_readiness",
        ],
      },
    }),
    getScenarioBankExamSequence: async () => ({
      source: "scenario_bank_ordered_sequence",
      targetStationCount: 12,
      stationCount: 12,
      missingStationCount: 0,
      activationEligibleCount: 1,
      learnerUseBoundary: "activation_ready_only",
      stations: [
        {
          stationOrder: 1,
          scenarioId: "ed_chest_pain_priority_v1",
          learnerUseBoundary: "activation_ready",
          reviewBlockers: [],
        },
        ...Array.from({ length: 11 }, (_, index) => ({
          stationOrder: index + 2,
          scenarioId: `draft_scenario_${index + 1}`,
          learnerUseBoundary: "draft_review_required",
          reviewBlockers: ["scenario_status:draft", "faculty_review_required"],
        })),
      ],
    }),
    listScenarios: async () => [
      {
        scenarioId: "ed_chest_pain_priority_v1",
        version: 1,
        title: "ED Chest Pain With Nurse Interruption And Family Pressure",
        status: "APPROVED",
        clinicalObjectives: ["Elicit focused chest pain history and risk factors"],
        requiredTraceTags: ["ecg_request", "urgent_escalation", "team_communication"],
        review: { __typename: "ScenarioReviewState", clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
        governance: {
          scoreUseLabel: "formative_local_only",
          syntheticCaseDisclosure: "Synthetic local training scenario; not a validated summative assessment.",
          validationStage: "stage_1_expert_reviewed",
          requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
          sourceIds: ["src-step2cs-public-archive"],
        },
        actors: [
          { actorId: "patient_robert_hayes_v1", role: "patient", displayName: "Robert Hayes", demeanor: "anxious", communicationProfile: fakeCommunicationProfile("appeaser") },
          { actorId: "spouse_anna_hayes_v1", role: "family", displayName: "Anna Hayes", demeanor: "worried", communicationProfile: fakeCommunicationProfile("angry_family_member") },
          { actorId: "nurse_maria_alvarez_v1", role: "nurse", displayName: "Maria Alvarez", demeanor: "direct", communicationProfile: fakeCommunicationProfile("rationalizer") },
        ],
        assetNeeds: [
          { assetId: "ed_exam_bay_environment", assetType: "environment", licenseStatus: "placeholder-approved" },
        ],
      },
      {
        scenarioId: "peds_asthma_parent_anxiety_v1",
        version: 1,
        title: "Pediatric Asthma With Parent Anxiety",
        status: "DRAFT",
        clinicalObjectives: ["Assess pediatric respiratory distress"],
        requiredTraceTags: ["oxygen_request", "urgent_escalation"],
        review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
        governance: {
          scoreUseLabel: "formative_local_only",
          syntheticCaseDisclosure: "Synthetic pediatric communication and urgent-care training draft; not validated for summative assessment.",
          validationStage: "stage_0_synthetic_draft",
          requiredReviewerRoles: ["pediatrician", "psychometrician", "legal", "simulation_qa"],
          sourceIds: ["src-openclinxr-sample-case-bank-v1"],
        },
        actors: [
          { actorId: "patient_maya_johnson_v1", role: "patient", displayName: "Maya Johnson", demeanor: "short sentences", communicationProfile: fakeCommunicationProfile("appeaser") },
        ],
        assetNeeds: [],
      },
    ],
    getScenarioDetail: async (input) => input.scenarioId === "peds_asthma_parent_anxiety_v1"
      ? {
        scenario: {
          scenarioId: "peds_asthma_parent_anxiety_v1",
          version: 1,
          title: "Pediatric Asthma With Parent Anxiety",
          status: "DRAFT",
          authoredContentIdentity: "a1111111",
          clinicalObjectives: ["Assess pediatric respiratory distress"],
          requiredTraceTags: ["oxygen_request", "urgent_escalation"],
          review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
          governance: {
            scoreUseLabel: "formative_local_only",
            syntheticCaseDisclosure: "Synthetic pediatric communication and urgent-care training draft; not validated for summative assessment.",
            validationStage: "stage_0_synthetic_draft",
            requiredReviewerRoles: ["pediatrician", "psychometrician", "legal", "simulation_qa"],
            sourceIds: ["src-openclinxr-sample-case-bank-v1"],
          },
          environment: {
            environmentId: "pediatric_urgent_care_bay_v1",
            name: "Pediatric urgent care bay",
            description: "Pediatric urgent care bay with parent seating and oxygen equipment.",
          },
          equipment: ["pulse oximeter", "nebulizer mask"],
          actors: [
            { actorId: "patient_maya_johnson_v1", role: "patient", displayName: "Maya Johnson", demeanor: "short sentences", communicationProfile: fakeCommunicationProfile("appeaser") },
          ],
          assetNeeds: [],
        },
        assetReadiness: {
          scenarioId: "peds_asthma_parent_anxiety_v1",
          preparationStatus: "prepared",
          devReady: true,
          productionReady: false,
          missingRequiredAssetIds: [],
          blockedAssets: [],
          productionBlockedAssets: [],
          productionReadinessLadder: fakeProductionReadinessLadder("peds_asthma_parent_anxiety_v1", []),
        },
      }
      : {
        scenario: {
          scenarioId: "ed_chest_pain_priority_v1",
          version: 1,
          title: "ED Chest Pain With Nurse Interruption And Family Pressure",
          status: "APPROVED",
          authoredContentIdentity: "b2222222",
          clinicalObjectives: ["Elicit focused chest pain history and risk factors"],
          requiredTraceTags: ["ecg_request", "urgent_escalation", "team_communication"],
          review: { __typename: "ScenarioReviewState", clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
          governance: {
            scoreUseLabel: "formative_local_only",
            syntheticCaseDisclosure: "Synthetic local training scenario; not a validated summative assessment.",
            validationStage: "stage_1_expert_reviewed",
            requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
            sourceIds: ["src-step2cs-public-archive"],
          },
          environment: {
            environmentId: "ed_exam_bay_v1",
            name: "Emergency department exam bay",
            description: "Busy ED exam bay with monitor alarms, family pressure, and nurse interruptions.",
          },
          equipment: ["12-lead ECG machine", "bedside monitor"],
          actors: [
            { actorId: "patient_robert_hayes_v1", role: "patient", displayName: "Robert Hayes", demeanor: "anxious", communicationProfile: fakeCommunicationProfile("appeaser") },
            { actorId: "spouse_anna_hayes_v1", role: "family", displayName: "Anna Hayes", demeanor: "worried", communicationProfile: fakeCommunicationProfile("angry_family_member") },
            { actorId: "nurse_maria_alvarez_v1", role: "nurse", displayName: "Maria Alvarez", demeanor: "direct", communicationProfile: fakeCommunicationProfile("rationalizer") },
          ],
          assetNeeds: [
            { assetId: "ed_exam_bay_environment", assetType: "environment", description: "ED bay", licenseStatus: "placeholder-approved" },
            { assetId: "patient_robert_hayes_character", assetType: "character", description: "Chest pain patient", licenseStatus: "placeholder-approved" },
          ],
        },
        assetReadiness: {
          scenarioId: "ed_chest_pain_priority_v1",
          preparationStatus: "prepared",
          devReady: true,
          productionReady: false,
          missingRequiredAssetIds: [],
          blockedAssets: [],
          productionBlockedAssets: [
            { assetId: "patient_robert_hayes_character", blockers: ["placeholder_asset_not_clinical_release_ready"] },
          ],
          productionReadinessLadder: fakeProductionReadinessLadder("ed_chest_pain_priority_v1", [
            "ed_exam_bay_environment",
            "patient_robert_hayes_character",
          ]),
        },
      },
    getFacultyScenarioCase: async (input) => input.scenarioId === "peds_asthma_parent_anxiety_v1"
      ? {
        scenarioId: "peds_asthma_parent_anxiety_v1",
        version: 1,
        title: "Pediatric Asthma With Parent Anxiety",
        authoredContentIdentity: "a1111111",
        clinicalObjectives: ["Assess pediatric respiratory distress"],
        equipment: ["pulse oximeter", "nebulizer mask"],
        actors: [{
          actorId: "patient_maya_johnson_v1",
          role: "patient",
          displayName: "Maya Johnson",
          demeanor: "short sentences",
          age: null,
          openingUtterance: null,
          hiddenFacts: [],
          touchResponses: [],
        }],
        reviewRubric: [],
        eventSchedule: [],
      }
      : {
        scenarioId: "ed_chest_pain_priority_v1",
        version: 1,
        title: "ED Chest Pain With Nurse Interruption And Family Pressure",
        authoredContentIdentity: "b2222222",
        clinicalObjectives: ["Elicit focused chest pain history and risk factors"],
        equipment: ["12-lead ECG machine", "bedside monitor"],
        actors: [{
          actorId: "patient_robert_hayes_v1",
          role: "patient",
          displayName: "Robert Hayes",
          demeanor: "anxious",
          age: null,
          openingUtterance: null,
          hiddenFacts: [],
          touchResponses: [],
        }],
        reviewRubric: [],
        eventSchedule: [],
      },
    submitScenarioReview: async (input) => ({
      scenarioId: String(input.scenarioId),
      version: input.version,
      title: "Pediatric Asthma With Parent Anxiety",
      status: "READY_FOR_REVIEW",
      authoredContentIdentity: "a1111111",
      clinicalObjectives: ["Assess pediatric respiratory distress"],
      requiredTraceTags: ["oxygen_request", "urgent_escalation"],
      review: { clinical: "approved", psychometric: "draft", legal: "draft", simulationQa: "draft" },
      governance: {
        scoreUseLabel: "formative_local_only",
        syntheticCaseDisclosure: "Synthetic pediatric communication and urgent-care training draft; not validated for summative assessment.",
        validationStage: "stage_0_synthetic_draft",
        requiredReviewerRoles: ["pediatrician", "psychometrician", "legal", "simulation_qa"],
        sourceIds: ["src-openclinxr-sample-case-bank-v1"],
      },
      environment: {
        environmentId: "pediatric_urgent_care_bay_v1",
        name: "Pediatric urgent care bay",
        description: "Pediatric urgent care bay with parent seating and oxygen equipment.",
      },
      equipment: ["pulse oximeter", "nebulizer mask"],
      actors: [
        { actorId: "patient_maya_johnson_v1", role: "patient", displayName: "Maya Johnson", demeanor: "short sentences", communicationProfile: fakeCommunicationProfile("appeaser") },
      ],
      assetNeeds: [],
    }),
    listScenarioReviewDecisions: async (input) => [
      {
        scenarioId: String(input.scenarioId),
        version: input.version,
        reviewerRole: "clinical",
        reviewerId: "pediatrician_001",
        decision: "approved",
        comments: "Clinical review complete.",
        evidenceRefs: ["evidence:peds:clinical:2026-05-04"],
        reviewedAt: "2026-05-04T09:00:00.000Z",
      },
    ],
    getReviewPacketReplay: async (input) => ({
      reviewPacket: {
        stationRunId: input.stationRunId,
        scenarioId: "ed_chest_pain_priority_v1",
        observedTraceTags: ["ecg_request", "urgent_escalation"],
        missingRequiredTraceTags: ["team_communication"],
        lateTraceTags: ["delayed_team_escalation"],
        unsafeEvents: ["unsafe_discharge_reassurance"],
        timeline: [
          {
            sequence: 2,
            atSecond: 83,
            eventType: "learner.utterance",
            source: "learner",
            actorId: "patient_robert_hayes_v1",
            tag: "ecg_request",
            summary: "Learner requested an ECG.",
          },
        ],
        traceQuality: {
          eventCount: 4,
          modelGeneratedEventCount: 1,
          modelFailedEventCount: 0,
          voiceAudioEventCount: 0,
          blockedGuardrailCount: 0,
          unsafeEventCount: 0,
          missingRequiredTraceTagCount: 1,
          hasPatientNote: true,
          hasModelProvenance: true,
        },
        patientNote: {
          submittedAtSecond: 960,
          text: "Chest pain requires urgent ECG escalation.",
        },
        facultyScoreDraft: {
          reviewerId: "faculty_001",
          status: "draft",
          comments: "Needs team communication evidence.",
        },
      },
      clinicalEventReviewSummary: {
        stationRunId: input.stationRunId,
        eventCount: 1,
        redactedEventCount: 1,
        clinicalEventKinds: { clinical_action_recorded: 1 },
        traceTags: ["ecg_request"],
        statusCounts: { completed: 1 },
        latestAtSecond: 83,
        durableStore: "database_source_of_truth",
        safeForFacultyReview: true,
      },
      reviewReplayReadinessSummary: {
        stationRunId: input.stationRunId,
        replayEvidenceReady: false,
        facultyReviewSafe: true,
        timelineEntryCount: 1,
        traceEventCount: 2,
        durableEventCount: 1,
        redactedDurableEventCount: 1,
        missingRequiredBehaviorCount: 1,
        lateBehaviorCount: 1,
        safetySignalCount: 1,
        blockers: ["missing_required_behavior", "late_behavior_present"],
        recommendedNextAction: "review_missing_required_behavior",
        replayBoundary: "summary_only_faculty_review_not_score_use",
        xrTraceEvidenceSummary: {
          stationRunId: input.stationRunId,
          source: "ui_xr_runtime_trace",
          evidenceRef: "window.__openClinXrTraceActionHandoffEvidence",
          activeLocomotionSource: "keyboard",
          locomotionDistanceMeters: 0.4,
          locomotionTurnRadians: 0.12,
          interactionSignalRefs: ["trace_action:ecg_request", "dom_click_trace_button"],
          latestTraceTag: "ecg_request",
          latestTraceLatencyMs: 12.5,
          blockers: ["headset_input_not_claimed"],
          claimBoundary: "xr_trace_evidence_summary_not_score_use_quest_readiness_clinical_validity_or_raw_payload_readiness",
        },
        caseDefinedHumanoidPerformanceContract: {
          claimBoundary: "case_definition_humanoid_performance_metadata_only",
          actorCount: 3,
          locomotionActorRoles: ["patient", "nurse", "family"],
          expressionActorRoles: ["patient", "nurse", "family"],
          gazeActorRoles: ["patient", "nurse", "family"],
          lipSyncActorRoles: ["patient", "nurse", "family"],
          interactiveActorRoles: ["patient", "nurse", "family"],
          emotionStateCount: 2,
          dialogueDrivenVisemeMappingRequired: true,
          gazeTargetingRequired: true,
          locomotionPlanningRequired: true,
          notEvidenceFor: [
            "generated_humanoid_asset_readiness",
            "animation_quality",
            "quest_readiness",
            "runtime_readiness",
            "clinical_validity",
          ],
        },
      },
      traceEvents: [
        {
          sequence: 2,
          eventType: "learner.utterance",
          atSecond: 83,
          source: "learner",
          actorId: "patient_robert_hayes_v1",
          tag: "ecg_request",
        },
        {
          sequence: 3,
          eventType: "safety.warning",
          atSecond: 840,
          source: "review",
          actorId: null,
          tag: "unsafe_discharge_reassurance",
        },
      ],
    }),
    saveFacultyScoreDraft: async (input) => ({
      stationRunId: String(input.stationRunId),
      scenarioId: "ed_chest_pain_priority_v1",
      observedTraceTags: ["ecg_request"],
      missingRequiredTraceTags: [],
      lateTraceTags: [],
      unsafeEvents: [],
      traceQuality: {
        eventCount: 3,
        modelGeneratedEventCount: 0,
        modelFailedEventCount: 0,
        voiceAudioEventCount: 0,
        blockedGuardrailCount: 0,
        unsafeEventCount: 0,
        missingRequiredTraceTagCount: 0,
        hasPatientNote: false,
        hasModelProvenance: false,
      },
      facultyScoreDraft: {
        reviewerId: String(input.reviewerId),
        status: "draft",
        comments: input.comments,
      },
    }),
    persistFacultyScoreDraft: async (input) => ({
      stationRunId: input.stationRunId,
      scenarioId: "ed_chest_pain_priority_v1",
      draftId: `faculty_score_draft:${input.stationRunId}:test`,
      savedAt: "2026-08-04T00:00:00.000Z",
      facultyScoreDraft: {
        reviewerId: input.reviewerId,
        status: "draft" as const,
        comments: input.comments,
        rubricScores: { ...(input.rubricScores ?? {}) },
        scoringValidityClaimed: false as const,
        notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness"],
      },
      scoringValidityClaimed: false as const,
      notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness"],
      claimScope: "faculty_review_decision_draft_gated_not_score_use",
    }),
    saveFacultyReviewDecision: async (input) => ({
      stationRunId: input.stationRunId,
      scenarioId: "ed_chest_pain_priority_v1",
      decisionId: `faculty_review_decision:${input.stationRunId}:test`,
      savedAt: "2026-08-04T00:00:00.000Z",
      localDecision: input.localDecision ?? "hold",
      facultyScoreDraft: {
        reviewerId: input.reviewerId,
        status: "draft" as const,
        comments: input.comments ?? "",
        rubricScores: { ...(input.rubricScores ?? {}) },
        scoringValidityClaimed: false as const,
        notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness"],
      },
      runtimePromotionAllowed: false as const,
      productionManifestPromotionAllowed: false as const,
      scoringValidityClaimed: false as const,
      notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness", "production_asset_readiness", "quest_readiness"],
      claimScope: "faculty_local_review_decision_gated_not_score_use",
    }),
    persistFacultyCompileLock: async (input) => ({
      scenarioId: input.scenarioId,
      updatedAt: "2026-08-28T00:00:00.000Z",
      claimBoundary: "faculty_compile_lock_review_metadata_only" as const,
      notEvidenceFor: ["review_packet_promotion", "production_asset_readiness", "quest_readiness"],
      locks: [
        {
          nodeId: input.nodeId,
          locked: input.locked,
          ...(input.overridePath === undefined ? {} : { overridePath: input.overridePath }),
        },
      ],
    }),
    getEdChestPainPublicationReadiness: async () => ({
      scenarioId: "ed_chest_pain_priority_v1",
      targetUse: "local_formative",
      releaseLabel: "formative_local_only",
      canPublishForLearnerUse: false,
      requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
      missingReviewerRoles: ["legal"],
      gateResults: [],
      blockerVisibility: {
        claimBoundary: "publication_blocker_visibility_not_readiness_claim",
        humanReviewRequired: true,
        blockerIds: ["publication_gate_blocked:reviewer_evidence"],
        warningIds: ["publication_gate_warning:asset_readiness"],
        recommendedNextAction: "collect_required_reviewer_evidence",
      },
    }),
    createStep2CsSeedStationRunQueueSnapshot: async (input) => ({
      snapshotId: input.snapshotId ?? "queue_snapshot_test_001",
      createdAt: input.createdAt ?? "2026-05-03T17:00:00.000Z",
      reviewerId: input.reviewerId ?? null,
      queue: await fakeControlPlaneClient().getStep2CsSeedStationRunQueue(),
    }),
    listStep2CsSeedStationRunQueueSnapshots: async () => [],
    getScenarioBankAssetReadiness: async () =>
      Array.from({ length: 12 }, (_, index) => ({
        scenarioId: index === 4 ? "clinic_abdominal_pain_interpreter_v1" : `scenario_${index + 1}`,
        devReady: true,
        productionReady: false,
        stationBudget: {
          totalTriangles: 48000,
          totalTextureMegabytes: 72,
          totalDrawCalls: 24,
          blockers: [],
        },
        missingRequiredAssetIds: [],
        blockedAssets: [],
        productionBlockedAssets: [{ assetId: `scenario_${index + 1}_placeholder`, blockers: ["placeholder_asset_not_clinical_release_ready"] }],
      })),
    getScenarioBankEnvironmentGenerationQueue: async () => ({
      scenarioCount: 12,
      packetCount: 12,
      readyForGenerationReviewScenarioIds: [],
      blockedScenarioIds: Array.from({ length: 12 }, (_, index) => `scenario_${index + 1}`),
      nextReviewGateCounts: { attach_environment_generation_evidence: 12 },
      packets: [],
    }),
    getScenarioBankEnvironmentWorkOrderQueue: async () => ({
      scenarioCount: 12,
      workOrderCount: 12,
      blockedWorkOrderCount: 12,
      pendingTaskCount: 60,
      readyForGenerationReviewWorkOrderIds: [],
      claimBoundary: "work_order_queue_not_asset_production",
      nextEvidenceGateCounts: { attach_environment_generation_evidence: 12 },
      prohibitedActionCounts: { do_not_use_stablegen_without_legal_exception: 12 },
      missingEvidenceCounts: { blender_bake_report: 12 },
      workOrders: [],
    }),
    getScenarioBankSceneGenerationPipelineQueue: async () => ({
      scenarioCount: 12,
      workOrderCount: 12,
      pendingStageCount: 108,
      claimBoundary: "scene_generation_pipeline_queue_not_asset_production",
      featuredFactoryPlanningScenarioId: "ed_chest_pain_priority_v1",
      featuredFactoryPlanningWorkOrderId: "scene_generation_pipeline:ed_chest_pain_priority_v1",
      factoryPlanningClaimBoundary: "review_gated_factory_metadata_only",
      generationApprovalInferred: false,
      storageTargets: [
        {
          storeKind: "azurite_blob",
          containerName: "openclinxr-assets",
          blobPrefix: "scenario-assets/ed_chest_pain_priority_v1/",
          emulatorAllowed: true,
        },
      ],
      workOrders: [
        {
          workOrderId: "scene_generation_pipeline:ed_chest_pain_priority_v1",
          scenarioId: "ed_chest_pain_priority_v1",
          scenarioStatus: "approved",
          approvalBoundary: "scenario_status_preserved_no_generation_approval_inferred",
          initiatedFrom: "admin_scenario_configuration",
          claimBoundary: "admin_initiated_pipeline_contract_not_generated_asset",
          targetRuntime: "quest3_webxr",
          storageTarget: {
            storeKind: "azurite_blob",
            containerName: "openclinxr-assets",
            blobPrefix: "scenario-assets/ed_chest_pain_priority_v1/",
            emulatorAllowed: true,
          },
          scenarioAssetIds: ["patient_robert_hayes_character"],
          characterAssetIds: ["patient_robert_hayes_character"],
          environmentAssetIds: ["ed_exam_bay_environment"],
          equipmentAssetIds: ["12-lead ECG machine"],
          actorWorkOrders: [],
          environmentWorkOrder: {} as never,
          pipelineStageCount: 9,
          stages: [
            "admin_scenario_configuration",
            "asset_need_expansion",
            "humanoid_generation",
            "hair_clothing_skin_generation",
            "rigging_animation_generation",
            "equipment_environment_generation",
            "blob_storage_publication",
            "runtime_bundle_binding",
            "review_and_quest_evidence",
          ].map((stageId) => ({
            stageId: stageId as never,
            title: stageId,
            status: "pending",
            initiatedBy: "admin_user_after_scenario_configuration",
            requiredInputs: [],
            expectedOutputs: [],
          })),
          requiredOutputEvidence: ["learner_runtime_asset_bundle"],
          prohibitedActions: ["do_not_generate_assets_before_admin_scenario_configuration"],
        },
      ],
    }),
    createScenarioSceneGenerationRequest: async (input) => {
      const workOrder = (await fakeControlPlaneClient().getScenarioBankSceneGenerationPipelineQueue()).workOrders.at(0);
      if (!workOrder) {
        throw new Error("Expected scenario bank scene generation pipeline queue fixture to include a work order.");
      }

      return {
        requestId: `scene_generation_request:${input.scenarioId}:local-admin`,
        scenarioId: input.scenarioId,
        createdAt: "2026-05-22T23:09:00.000Z",
        status: "accepted",
        reviewStatus: "pending_runtime_asset_review",
        nextAction: "attach_runtime_asset_review_decisions",
        runtimeAssetReviewDecisionCount: 0,
        accepted: true,
        productionAssetReadinessClaimed: false,
        claimBoundary: "scene_generation_request_not_asset_production",
        workOrder,
      };
    },
    listScenarioSceneGenerationRequests: async () => ({
      requestCount: 0,
      claimBoundary: "scene_generation_request_queue_not_asset_production",
      requests: [],
    }),
    submitScenarioSceneGenerationRequestReview: async () => {
      const workOrder = (await fakeControlPlaneClient().getScenarioBankSceneGenerationPipelineQueue()).workOrders.at(0);
      if (!workOrder) {
        throw new Error("Expected scenario bank scene generation pipeline queue fixture to include a work order.");
      }

      return {
        requestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
        scenarioId: "ed_chest_pain_priority_v1",
        createdAt: "2026-05-22T23:09:00.000Z",
        status: "accepted",
        reviewStatus: "runtime_asset_review_attached",
        nextAction: "run_generated_bundle_publisher",
        runtimeAssetReviewDecisionCount: 1,
        accepted: true,
        productionAssetReadinessClaimed: false,
        claimBoundary: "scene_generation_request_not_asset_production",
        workOrder,
      };
    },
    submitRuntimeVisualEvidenceAttachment: async () => ({
      schemaVersion: "openclinxr.runtime-visual-evidence-attachment-record.v1",
      source: "admin_runtime_visual_evidence_attachment_refs",
      scenarioId: "ed_chest_pain_priority_v1",
      attachmentCount: 1,
      runtimeEvidenceAttachmentCount: 1,
      visualQaEvidenceAttachmentCount: 0,
      attachments: [
        {
          actionId: "attach_runtime_realism_evidence_refs",
          inputId: "runtime-realism-evidence-input:patient_ed_chest_pain_v1",
          inputKind: "runtime_realism_signal_input",
          evidenceRef: "runtime-realism-evidence-input://patient",
          localArtifactPath: "metadata-only-admin-review/runtime-realism-evidence-input_patient_ed_chest_pain_v1.json",
          reviewerId: "admin_runtime_visual_evidence_reviewer",
          attachmentStatus: "attached_metadata_only",
          comments: "Admin reviewer attached a metadata-only evidence ref; this does not clear runtime, learner, Quest, production, clinical, or scoring gates.",
          attachedAt: "2026-05-28T10:30:00.000Z",
        },
      ],
      providerExecutionAllowed: false,
      runtimeExecutionAllowed: false,
      learnerLaunchAllowed: false,
      questEvidenceRefreshAllowed: false,
      productionAssetReadinessClaimed: false,
      clinicalValidityClaimed: false,
      scoringValidityClaimed: false,
      claimBoundary: "metadata_only_runtime_visual_evidence_attachment_refs_not_launch_evidence",
      notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
    }),
    getScenarioSceneGenerationRequestPublicationReadiness: async () => ({
      requestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
      scenarioId: "ed_chest_pain_priority_v1",
      canRunGeneratedBundlePublisher: true,
      blockers: [],
      nextAction: "run_generated_bundle_publisher",
      materializationEvidenceAttachmentSummary: {
        schemaVersion: "openclinxr.encounter-materialization-evidence-attachment-summary.v1",
        source: "encounter_materialization_evidence_attachments",
        scenarioId: "ed_chest_pain_priority_v1",
        totalRequiredSlotCount: 36,
        attachedSlotCount: 36,
        missingSlotCount: 0,
        heldOrInvalidAttachmentCount: 0,
        allRequiredSlotsSatisfied: true,
        blockerIds: [
          "materialization_evidence_attachment_missing:actor-materialization-attachment:patient_ed_chest_pain_v1:actor_specific_clothing_required",
          "materialization_evidence_attachment_missing:equipment-materialization-attachment:exam_room_ecg_cart:clinical_affordance_evidence",
        ],
        providerExecutionPerformed: false,
        runtimeSelectionAllowed: false,
        learnerLaunchAllowed: false,
        questEvidenceRefreshAllowed: false,
        claimBoundary: "metadata_only_materialization_evidence_attachment_summary",
      },
      claimBoundary: "publication_readiness_not_learner_bundle_persistence",
      notEvidenceFor: ["provider_availability", "runtime_readiness", "production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity", "learner_launch_readiness"],
    }),
    saveAuthoredScenario: async (scenario) => ({ saved: true, scenarioId: scenario.scenarioId, version: scenario.version }),
    listAuthoredScenarios: async () => ({ scenarios: [] }),
    getAuthoredScenario: async () => ({ scenario: undefined }),
    previewFacultyEncounterBundlePromotion: async () => ({
      canPromote: true,
      blockers: [],
      attestations: ["humanoid:patient_humanoid_v1:provenance:provenance:patient_humanoid_v1"],
    }),
    promoteFacultyEncounterBundle: async () => ({
      promoted: true,
      learnerLaunchIdentity: {
        bundleId: "bdl_0123456789abcdef0123456789abcdef",
        href: "/runtime/asset-bundles/bdl_0123456789abcdef0123456789abcdef",
      },
    }),
  };
}
