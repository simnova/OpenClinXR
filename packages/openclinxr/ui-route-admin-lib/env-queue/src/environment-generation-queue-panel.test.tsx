import "@testing-library/jest-dom/vitest";
import type { EnvironmentGenerationQueue, ScenarioSceneGenerationPipelineWorkOrderQueue } from "@openclinxr/asset-registry";
import { assertSafeClaimLanguage } from "@openclinxr/domain/claim-language";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildCompileGraphModel, CompileGraphCanvas } from "@openclinxr/ui-shared/admin-compile-graph-canvas";
import { EnvironmentGenerationQueuePanel, SeedWorldviewQueue, useFacultyCompileLocks, type FacultyCompileLockRow } from "@ui-route-admin-lib/env-queue";
import type { FacultyCompileLockClient } from "@ui-route-admin-lib/review-promotion";

type EvidenceCompileNode = NonNullable<Parameters<typeof useFacultyCompileLocks>[3]>[number];

// Rows/edges derived through the published lock hook (the same derivation the
// panel's App wiring uses), captured from a probe component.
async function lockRowsAndEdgesViaHook(
  queue: ScenarioSceneGenerationPipelineWorkOrderQueue,
  evidenceEdges?: Parameters<typeof useFacultyCompileLocks>[2],
  evidenceNodes?: EvidenceCompileNode[],
) {
  const captured: { rows: FacultyCompileLockRow[]; edges: ReturnType<typeof useFacultyCompileLocks>["compileEdges"] } = {
    rows: [],
    edges: [],
  };
  const client: FacultyCompileLockClient = {
    persistFacultyCompileLock: vi.fn(async () => ({})) as never,
  };
  function HookProbe() {
    const { facultyCompileLockRows, compileEdges } = useFacultyCompileLocks(queue, client, evidenceEdges, evidenceNodes);
    captured.rows = facultyCompileLockRows;
    captured.edges = compileEdges;
    return null;
  }
  const { unmount } = render(<HookProbe />);
  await waitFor(() => {
    expect(captured.rows.length).toBeGreaterThan(0);
  });
  unmount();
  return captured;
}

type StoredLockRecord = Awaited<ReturnType<NonNullable<FacultyCompileLockClient["listFacultyCompileLocks"]>>>;

function storedLockRecord(locks: StoredLockRecord["locks"], current: { identity?: string; version?: number }): StoredLockRecord {
  return {
    scenarioId: "ed_chest_pain_priority_v1",
    updatedAt: "2026-12-30T00:00:00.000Z",
    claimBoundary: "faculty_compile_lock_review_metadata_only",
    notEvidenceFor: ["review_packet_promotion"],
    locks,
    ...(current.identity === undefined ? {} : { currentCaseIdentity: current.identity }),
    ...(current.version === undefined ? {} : { currentCaseVersion: current.version }),
  };
}

/** Hook probe backed by a stored-locks record, the way a reload reads it back. */
function renderStoredLockHook(client: FacultyCompileLockClient, nodes?: EvidenceCompileNode[]) {
  const captured: {
    rows: FacultyCompileLockRow[];
    lock?: (rowId: string, locked: boolean) => void;
  } = { rows: [] };
  const queue = sceneGenerationPipelineQueueFixture();
  function HookProbe({ currentQueue, currentNodes }: { currentQueue: ScenarioSceneGenerationPipelineWorkOrderQueue; currentNodes?: EvidenceCompileNode[] | undefined }) {
    const hook = useFacultyCompileLocks(currentQueue, client, undefined, currentNodes);
    captured.rows = hook.facultyCompileLockRows;
    captured.lock = hook.handleFacultyCompileLockChange;
    return null;
  }
  const rendered = render(<HookProbe currentQueue={queue} currentNodes={nodes} />);
  return {
    captured,
    rerenderQueue: (nextQueue: ScenarioSceneGenerationPipelineWorkOrderQueue) =>
      rendered.rerender(<HookProbe currentQueue={nextQueue} currentNodes={nodes} />),
    unmount: rendered.unmount,
    queue,
  };
}

describe("EnvironmentGenerationQueuePanel", () => {
  beforeAll(() => {
    // antd Table's responsive observer requires window.matchMedia, which jsdom does not implement.
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    // @xyflow/react measures its container and nodes with ResizeObserver and
    // reads DOMMatrixReadOnly/offsetWidth/getBBox, none of which jsdom implements.
    Object.defineProperty(window, "DOMMatrixReadOnly", {
      writable: true,
      value: class DOMMatrixReadOnlyMock {
        a = 1; b = 0; c = 0; d = 1; e = 0; f = 0;
        m11 = 1; m12 = 0; m13 = 0; m14 = 0;
        m21 = 0; m22 = 1; m23 = 0; m24 = 0;
        m31 = 0; m32 = 0; m33 = 1; m34 = 0;
        m41 = 0; m42 = 0; m43 = 0; m44 = 1;
      },
    });
    Object.defineProperty(window, "ResizeObserver", {
      writable: true,
      value: class {
        private readonly callback: ResizeObserverCallback;
        private readonly targets = new Set<Element>();
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe(target: Element): void {
          this.targets.add(target);
          // Fire once (async) so React Flow measures nodes and renders edges.
          queueMicrotask(() => {
            if (!this.targets.has(target)) {
              return;
            }
            this.callback(
              [{ target, contentRect: target.getBoundingClientRect() } as unknown as ResizeObserverEntry],
              this as unknown as ResizeObserver,
            );
          });
        }
        unobserve(target: Element): void {
          this.targets.delete(target);
        }
        disconnect(): void {
          this.targets.clear();
        }
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 100 });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 0, height: 0 }) });
  });

  afterEach(() => {
    cleanup();
  });

  it("worldview add actor compile node emits unique ActorVariant payloads", () => {
    render(
      <SeedWorldviewQueue
        environmentGenerationQueue={{
          packetCount: 0,
          packets: [],
          blockedScenarioIds: [],
          readyForGenerationReviewScenarioIds: [],
          nextReviewGateCounts: {},
        } as never}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /add actor compile node/i }));
    fireEvent.click(screen.getByRole("button", { name: /add actor compile node/i }));
    const proposed = screen.getByLabelText("proposedVsAccepted");
    const actorLines = within(proposed).getAllByText(/llmProposed ActorVariant/);
    expect(actorLines).toHaveLength(2);
    const subjects = actorLines.map((node) => node.textContent ?? "");
    expect(new Set(subjects).size).toBe(2);
  });

  it("surfaces blocked 3D environment packet details without production or Quest readiness claims", () => {
    const onInitiateSceneGeneration = vi.fn();
    const onAttachSceneGenerationReview = vi.fn();
    const onCheckSceneGenerationPublicationReadiness = vi.fn();
    const workOrder = sceneGenerationPipelineQueueFixture().workOrders.at(0);
    if (!workOrder) {
      throw new Error("Expected scene generation pipeline queue fixture to include the first work order.");
    }

    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        sceneGenerationRequestQueue={{
          requestCount: 1,
          claimBoundary: "scene_generation_request_queue_not_asset_production",
          requests: [
            {
              requestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
              scenarioId: "ed_chest_pain_priority_v1",
              createdAt: "2026-05-22T23:09:00.000Z",
              status: "accepted",
              reviewStatus: "pending_runtime_asset_review",
              nextAction: "attach_runtime_asset_review_decisions",
              runtimeAssetReviewDecisionCount: 0,
              accepted: true,
              productionAssetReadinessClaimed: false,
              claimBoundary: "scene_generation_request_not_asset_production",
              factoryPlanningContext: {
                scenarioId: "ed_chest_pain_priority_v1",
                workOrderId: "scene_generation_pipeline:ed_chest_pain_priority_v1",
                isFeaturedFactoryPlanningTarget: false,
                factoryPlanningClaimBoundary: "review_gated_factory_metadata_only",
                generationApprovalInferred: false,
              },
              workOrder,
            },
          ],
        }}
        sceneGenerationPublicationReadiness={{
          requestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
          scenarioId: "ed_chest_pain_priority_v1",
          canRunGeneratedBundlePublisher: true,
          canUseGeneratedBundleForLearnerRuntime: false,
          blockers: [],
          learnerRuntimeUseBlockers: [
            "runtime_realism_evidence_not_attached_to_encounter_bundle",
            "visual_qa_evidence_not_attached_to_encounter_bundle",
            "quest_runtime_evidence_not_attached_to_encounter_bundle",
          ],
          scenarioReviewGate: {
            scenarioStatus: "approved",
            approvalBoundary: "approved_scenario_factory_planning_only",
            learnerUseBlocked: false,
            blockerIds: [],
            claimBoundary: "scenario_status_gate_not_clinical_or_production_readiness",
          },
          runtimeBundleGateRefs: [
            {
              gateId: "runtime_bundle_assembly_audit",
              status: "blocked",
              refId: "local_exam_run:ed_chest_pain_local_encounter:runtime-assets",
              blockerIds: ["runtime_realism_evidence_not_attached_to_encounter_bundle"],
              claimBoundary: "runtime_bundle_gate_ref_not_published_runtime",
            },
            {
              gateId: "human_runtime_asset_review",
              status: "attached",
              refId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
              blockerIds: [],
              claimBoundary: "runtime_bundle_gate_ref_not_published_runtime",
            },
          ],
          humanoidMetadataBlockerIds: [
            "humanoid_metadata_review_required:animated_humanoid_runtime_playback",
            "humanoid_metadata_review_required:dialogue_viseme_and_gaze_mapping",
          ],
          humanReviewActions: [
            {
              actionId: "review_humanoid_realism_metadata",
              status: "available",
              label: "Review humanoid realism metadata and evidence blockers",
              blockerIds: ["humanoid_metadata_review_required:dialogue_viseme_and_gaze_mapping"],
              evidenceRefs: [],
              claimBoundary: "human_review_action_not_automated_approval",
            },
            {
              actionId: "resolve_scenario_approval_boundary",
              status: "complete",
              label: "Resolve scenario status and no-approval boundary",
              blockerIds: [],
              evidenceRefs: [],
              claimBoundary: "human_review_action_not_automated_approval",
            },
          ],
          nextAction: "run_generated_bundle_publisher",
          evidenceGateRefs: [
            {
              gateId: "asset_production_review",
              status: "attached",
              evidenceRefs: ["generated_patient_model_review_gate_v1:privacy_evidence"],
              requiredSignalIds: [],
              blockers: [],
              notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
            },
            {
              gateId: "runtime_realism_evidence",
              status: "pending",
              evidenceRefs: [],
              requiredSignalIds: ["animated_humanoid_runtime_playback", "emotion_aligned_expression_transition_cue"],
              blockers: ["runtime_realism_evidence_not_attached_to_encounter_bundle"],
              notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
            },
            {
              gateId: "visual_qa_evidence",
              status: "pending",
              evidenceRefs: [],
              requiredSignalIds: ["humanoid_realism_visual_qa_review", "emotion_expression_transition_readability"],
              blockers: ["visual_qa_evidence_not_attached_to_encounter_bundle"],
              notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
            },
          ],
          publicationMetadata: {
            bundleId: "local_exam_run:ed_chest_pain_local_encounter:runtime-assets",
            status: "blocked",
            assetStoreKind: "app_public_fixture",
            generatedAssetCount: 6,
            humanoidActorCount: 3,
            equipmentCount: 2,
            learnerRuntimeUseBlocked: true,
            publicationReviewEvidenceRefs: ["generated_patient_model_review_gate_v1:privacy_evidence"],
            humanoidRealismProfileSummary: {
              profileCount: 3,
              actorRoles: ["patient", "nurse", "spouse"],
              requiredSignalIds: [
                "animated_humanoid_runtime_playback",
                "dialogue_viseme_and_gaze_mapping",
                "dialogue_eye_micro_saccade_blink_cue",
                "generated_eyelid_blink_control_cue",
              ],
              claimScope: "metadata_only_not_visual_quality_evidence",
            },
            assemblyAuditMetadata: {
              claimBoundary: "asset_reference_audit_metadata_not_materialized_assets",
              sourceDefinitionRefs: ["scenario_definition:ed_chest_pain_priority_v1"],
              humanoidMetadataRefs: [
                {
                  actorId: "patient_robert_hayes_v1",
                  actorRole: "patient",
                  claimScope: "metadata_only_not_visual_quality_evidence",
                },
              ],
              fallbackPosture: {
                learnerUseBlockedUntilEvidenceGatesAttach: true,
              },
            },
            claimBoundary: "local_publication_metadata_not_runtime_readiness",
            notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
          },
          dynamicBehaviorCoverage: {
            schemaVersion: "openclinxr.dynamic-encounter-behavior-coverage.v1",
            claimBoundary: "metadata_only_not_runtime_behavior_evidence",
            dialogueTurnCoverage: {
              actorRolesWithDialogueTurns: ["patient", "nurse", "spouse"],
              missingActorRoles: [],
              dialogueTurnCount: 4,
            },
            gazeTargetCoverage: {
              actorRolesWithGazeTargets: ["patient", "nurse", "spouse"],
              actorRolesWithActorTargetSupport: ["patient", "nurse", "spouse"],
              missingActorRoles: [],
            },
            actorRolePlacementCoverage: {
              actorRolesWithPlacements: ["patient", "nurse", "spouse"],
              missingActorRoles: [],
            },
            affectTimelineCoverage: {
              actorRolesWithAffectTimelines: ["patient", "nurse", "spouse"],
              missingActorRoles: [],
              affectTimelineCount: 4,
              claimBoundary: "metadata_only_not_runtime_facial_animation_evidence",
            },
            dialogueActorRoles: ["patient", "nurse", "spouse"],
            missingDialogueActorRoles: [],
            gazeActorRoles: ["patient", "nurse", "spouse"],
            missingGazeActorRoles: [],
            placementActorRoles: ["patient", "nurse", "spouse"],
            missingPlacementActorRoles: [],
            affectActorRoles: ["patient", "nurse", "spouse"],
            missingAffectActorRoles: [],
            affectTimelineCount: 4,
            affectClaimBoundary: "metadata_only_not_runtime_facial_animation_evidence",
            blockerIds: [],
            warningIds: [],
          },
          inputPlanningSummary: {
            schemaVersion: "openclinxr.encounter-factory-input-planning-summary.v1",
            claimBoundary: "metadata_only_not_asset_generation",
            source: "scenario_definition_and_dialogue_seed_bank",
            scenarioId: "ed_chest_pain_priority_v1",
            assetWorkOrderIntent: {
              actor: 3,
              environment: 1,
              equipment: 6,
              total: 10,
            },
            sharedAssetLibraryReuse: {
              cacheDisposition: "lookup_before_generate",
              lookupKeyCount: 3,
              lookupKeys: [
                "semantic::actor::patient::patient_robert_hayes_v1",
                "semantic::environment::ed_exam_bay_v1",
                "semantic::equipment::12_lead_ecg_machine",
              ],
              requiresEvidenceGateCompatibility: true,
            },
            dynamicBehaviorTraceTags: ["ecg_request", "family_communication", "urgent_escalation"],
            factorySelectionMetadata: {
              scenarioBankOrder: 1,
              factorySelectionRole: "anchor",
              factorySelectionMode: "next_scenario_fallback",
              factorySelectionClaimBoundary: "review_gated_factory_metadata_only",
            },
            blockerIds: [],
            notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
          },
          materializationInputManifestSummary: {
            schemaVersion: "openclinxr.encounter-materialization-input-manifest-summary.v1",
            source: "encounter_materialization_input_manifest",
            scenarioId: "peds_asthma_parent_anxiety_v1",
            actorWorkOrderInputCount: 3,
            equipmentWorkOrderInputCount: 6,
            requiredActorCueIds: [
              "actor_specific_body_profile_required",
              "actor_specific_clothing_required",
              "actor_specific_hair_face_required",
              "actor_specific_rig_preservation_required",
            ],
            requiredEquipmentCueIds: [
              "scenario_specific_equipment_variant_evidence",
              "equipment_scale_validation_evidence",
              "equipment_placement_anchor_evidence",
              "clinical_affordance_evidence",
            ],
            blockerIds: [
              "shared_neutral_humanoid_reuse_blocks_actor_specific_asset_readiness",
              "generic_equipment_reuse_blocks_equipment_specific_asset_readiness",
              "actor_materialization_evidence_missing:patient_maya_johnson_v1:actor_specific_body_profile_required",
            ],
            providerExecutionPerformed: false,
            paidApisUsed: false,
            externalNetworkUsed: false,
            claimBoundary: "metadata_only_provider_neutral_materialization_inputs",
          },
          materializationEvidenceAttachmentSummary: {
            schemaVersion: "openclinxr.encounter-materialization-evidence-attachment-summary.v1",
            source: "encounter_materialization_evidence_attachments",
            scenarioId: "peds_asthma_parent_anxiety_v1",
            totalRequiredSlotCount: 36,
            attachedSlotCount: 36,
            missingSlotCount: 0,
            heldOrInvalidAttachmentCount: 0,
            allRequiredSlotsSatisfied: true,
            blockerIds: [
              "materialization_evidence_attachment_missing:actor-materialization-attachment:patient_maya_johnson_v1:actor_specific_clothing_required",
            ],
            providerExecutionPerformed: false,
            runtimeSelectionAllowed: false,
            learnerLaunchAllowed: false,
            questEvidenceRefreshAllowed: false,
            claimBoundary: "metadata_only_materialization_evidence_attachment_summary",
          },
          materializationInputReviewActionPacket: {
            schemaVersion: "openclinxr.encounter-materialization-input-review-action-packet.v1",
            source: "materialization_input_manifest_summary",
            scenarioId: "peds_asthma_parent_anxiety_v1",
            actionMode: "metadata_only_review_actions_not_provider_execution",
            availableActions: [
              {
                actionId: "review_actor_materialization_inputs",
                status: "available",
                inputCount: 3,
                blockerCount: 13,
                requiredCueIds: ["actor_specific_body_profile_required"],
                providerExecutionAllowed: false,
                runtimeExecutionAllowed: false,
                claimBoundary: "materialization_input_review_action_not_provider_execution",
              },
              {
                actionId: "hold_equipment_materialization_inputs",
                status: "available",
                inputCount: 6,
                blockerCount: 25,
                requiredCueIds: ["clinical_affordance_evidence"],
                providerExecutionAllowed: false,
                runtimeExecutionAllowed: false,
                claimBoundary: "materialization_input_review_action_not_provider_execution",
              },
            ],
            providerExecutionAllowed: false,
            runtimeExecutionAllowed: false,
            learnerLaunchAllowed: false,
            questEvidenceRefreshAllowed: false,
            claimBoundary: "metadata_only_materialization_input_review_actions",
            notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
          },
          materializationInputReviewDecisionRecord: {
            schemaVersion: "openclinxr.encounter-materialization-input-review-decision-record.v1",
            source: "admin_materialization_input_review_decisions",
            requestId: "scene_generation_request:peds_asthma_parent_anxiety_v1:local-admin",
            scenarioId: "peds_asthma_parent_anxiety_v1",
            decisionCount: 2,
            reviewedDecisionCount: 1,
            heldDecisionCount: 1,
            decisions: [],
            providerExecutionAllowed: false,
            runtimeExecutionAllowed: false,
            learnerLaunchAllowed: false,
            questEvidenceRefreshAllowed: false,
            claimBoundary: "metadata_only_materialization_input_review_decisions",
            notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
          },
          runtimeRealismEvidenceInputReviewDecisionRecord: {
            schemaVersion: "openclinxr.runtime-realism-evidence-input-review-decision-record.v1",
            source: "admin_runtime_realism_evidence_input_review_decisions",
            scenarioId: "peds_asthma_parent_anxiety_v1",
            decisionCount: 2,
            reviewedDecisionCount: 1,
            heldDecisionCount: 1,
            decisions: [
              {
                inputId: "runtime-realism-evidence-input:patient_maya_johnson_v1",
                inputKind: "runtime_realism_signal_input",
                reviewerId: "runtime_reviewer",
                decision: "reviewed_metadata_only",
                comments: "Runtime actor evidence input reviewed as metadata only.",
                evidenceRefs: ["runtime-realism-evidence-input://patient"],
                reviewedAt: "2026-05-28T10:20:00.000Z",
              },
              {
                inputId: "visual-qa-evidence-input:pulse_oximeter_equipment",
                inputKind: "visual_qa_review_input",
                reviewerId: "runtime_reviewer",
                decision: "held_metadata_only",
                comments: "Visual QA equipment input held until evidence attaches.",
                evidenceRefs: ["visual-qa-evidence-input://pulse-oximeter"],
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
            notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
          },
          runtimeVisualEvidenceAttachmentSummary: {
            schemaVersion: "openclinxr.runtime-realism-evidence-attachment-summary.v1",
            source: "runtime_realism_evidence_input_review_decisions",
            scenarioId: "peds_asthma_parent_anxiety_v1",
            runtimeActorEvidenceInputCount: 1,
            visualQaEvidenceInputCount: 1,
            reviewedMetadataOnlyCount: 1,
            heldMetadataOnlyCount: 1,
            attachedRuntimeEvidenceCount: 0,
            attachedVisualQaEvidenceCount: 0,
            reviewedMetadataOnlyInputIds: ["runtime-realism-evidence-input:patient_maya_johnson_v1"],
            heldMetadataOnlyInputIds: ["visual-qa-evidence-input:pulse_oximeter_equipment"],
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
            notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
          },
          runtimeVisualEvidenceAttachmentActionPacket: {
            schemaVersion: "openclinxr.runtime-visual-evidence-attachment-action-packet.v1",
            source: "runtime_visual_evidence_attachment_summary",
            scenarioId: "peds_asthma_parent_anxiety_v1",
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
            notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
          },
          runtimeVisualEvidenceAttachmentRecord: {
            schemaVersion: "openclinxr.runtime-visual-evidence-attachment-record.v1",
            source: "admin_runtime_visual_evidence_attachment_refs",
            scenarioId: "peds_asthma_parent_anxiety_v1",
            attachmentCount: 1,
            runtimeEvidenceAttachmentCount: 1,
            visualQaEvidenceAttachmentCount: 0,
            attachments: [
              {
                actionId: "attach_runtime_realism_evidence_refs",
                inputId: "runtime-realism-evidence-input:patient_maya_johnson_v1",
                inputKind: "runtime_realism_signal_input",
                evidenceRef: "runtime-evidence://local-browser/patient-gaze-expression",
                localArtifactPath: "docs/openclinxr/evidence/runtime/patient-gaze-expression.json",
                reviewerId: "runtime_reviewer",
                attachmentStatus: "attached_metadata_only",
                comments: "Metadata ref attached to reviewed runtime realism input.",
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
            notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
          },
          assetReleaseLadderReplayProjection: {
            schemaVersion: "openclinxr.asset-release-ladder-replay-projection.v1",
            source: "scenario_asset_production_readiness_ladder",
            scenarioId: "peds_asthma_parent_anxiety_v1",
            productionReady: false,
            assetCount: 9,
            productionReadyAssetCount: 2,
            blockedAssetCount: 7,
            missingRequiredAssetCount: 0,
            stationBudgetStatus: "ready",
            blockerCount: 8,
            blockerIds: ["asset_release_ladder_blocked:patient_maya_johnson_v1"],
            blockedAssets: [
              {
                assetId: "patient_maya_johnson_v1",
                blockerCount: 2,
                firstBlockedStep: "provenance_license",
                blockerIds: ["actor_specific_body_profile_required", "actor_specific_clothing_required"],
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
          runtimeEvidenceCaptureScaffold: {
            schemaVersion: "openclinxr.encounter-runtime-evidence-capture-scaffold.v1",
            source: "encounter_runtime_realism_evidence_input_draft",
            selectedScenarioId: "peds_asthma_parent_anxiety_v1",
            status: "metadata_only_attachment_candidates_not_submitted",
            runtimeEvidenceCandidateCount: 3,
            visualQaEvidenceCandidateCount: 9,
            attachmentCandidates: [
              {
                actionId: "attach_runtime_realism_evidence_refs",
                inputId: "runtime-realism-evidence-input:patient_maya_johnson_v1",
                inputKind: "runtime_realism_signal_input",
                evidenceRef: "runtime-evidence://metadata-only/local-capture-scaffold/peds_asthma_parent_anxiety_v1/patient_maya_johnson_v1",
                localArtifactPath: "runtime-evidence-capture-scaffold/peds_asthma_parent_anxiety_v1/patient_maya_johnson_v1-runtime-realism.json",
                sourceEvidenceRef: "encounter-publication-realism://peds/runtime/patient",
                reviewerId: "runtime_evidence_capture_scaffold",
                attachmentStatus: "attached_metadata_only",
                comments: "Metadata-only runtime-realism capture scaffold.",
                attachedAt: "2026-05-28T13:59:11.201Z",
                providerExecutionAllowed: false,
                runtimeExecutionAllowed: false,
                learnerLaunchAllowed: false,
                questEvidenceRefreshAllowed: false,
                productionAssetReadinessClaimed: false,
                clinicalValidityClaimed: false,
                scoringValidityClaimed: false,
                claimBoundary: "metadata_only_runtime_evidence_capture_candidate_not_submitted",
                notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
              },
            ],
            submitRuntimeVisualEvidenceAttachmentInput: {
              scenarioId: "peds_asthma_parent_anxiety_v1",
              attachments: Array.from({ length: 12 }, (_, index) => ({
                actionId: index === 0 ? "attach_runtime_realism_evidence_refs" as const : "attach_visual_qa_evidence_refs" as const,
                inputId: index === 0 ? "runtime-realism-evidence-input:patient_maya_johnson_v1" : `visual-qa-evidence-input:target-${index}`,
                inputKind: index === 0 ? "runtime_realism_signal_input" as const : "visual_qa_review_input" as const,
                evidenceRef: `runtime-evidence://metadata-only/local-capture-scaffold/ref-${index}`,
                localArtifactPath: `runtime-evidence-capture-scaffold/ref-${index}.json`,
                reviewerId: "runtime_evidence_capture_scaffold",
                attachmentStatus: "attached_metadata_only" as const,
                comments: "Metadata-only scaffold candidate.",
                attachedAt: "2026-05-28T13:59:11.201Z",
              })),
            },
            gateBoundary: {
              providerExecutionAllowed: false,
              runtimeExecutionAllowed: false,
              learnerLaunchAllowed: false,
              questEvidenceRefreshAllowed: false,
              productionAssetReadinessClaimed: false,
              clinicalValidityClaimed: false,
              scoringValidityClaimed: false,
              claimBoundary: "runtime_evidence_capture_scaffold_does_not_clear_launch_gates",
            },
            claimBoundary: "metadata_only_runtime_evidence_capture_scaffold_not_runtime_or_visual_evidence",
            notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
          },
          encounterFactoryDryRunSummary: {
            planId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin:dry-run-plan:v1",
            status: "review_plan_created_not_asset_generation",
            sourceRequestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
            sourceScenarioId: "ed_chest_pain_priority_v1",
            actorRoles: ["patient", "nurse", "spouse"],
            stageIds: [
              "scenario_definition_to_asset_requirements",
              "humanoid_roles_to_realism_profiles",
              "runtime_bundle_binding_plan",
              "publication_and_evidence_gate_plan",
            ],
            reviewGateIds: ["scenario_configuration_review", "humanoid_profile_review", "dialogue_viseme_gaze_review"],
            blockerIds: [],
            warningIds: [],
            recommendedNextAction: "review_factory_plan_before_generation_or_publication",
            dynamicBehaviorCoverage: {
              schemaVersion: "openclinxr.dynamic-encounter-behavior-coverage.v1",
              claimBoundary: "metadata_only_not_runtime_behavior_evidence",
              dialogueTurnCoverage: {
                actorRolesWithDialogueTurns: ["patient", "nurse", "spouse"],
                missingActorRoles: [],
                dialogueTurnCount: 4,
              },
              gazeTargetCoverage: {
                actorRolesWithGazeTargets: ["patient", "nurse", "spouse"],
                actorRolesWithActorTargetSupport: ["patient", "nurse", "spouse"],
                missingActorRoles: [],
              },
              actorRolePlacementCoverage: {
                actorRolesWithPlacements: ["patient", "nurse", "spouse"],
                missingActorRoles: [],
              },
              affectTimelineCoverage: {
                actorRolesWithAffectTimelines: ["patient", "nurse", "spouse"],
                missingActorRoles: [],
                affectTimelineCount: 4,
                claimBoundary: "metadata_only_not_runtime_facial_animation_evidence",
              },
              blockerIds: [],
              warningIds: [],
            },
            claimBoundary: "encounter_factory_dry_run_not_asset_generation",
            evidenceBoundaries: {
              metadataOnlyPlan: true,
              generatedAssetsMaterialized: false,
              runtimeBundlePublished: false,
              learnerRuntimeEnabled: false,
              questReadinessClaimed: false,
              productionReadinessClaimed: false,
            },
          },
          claimBoundary: "publication_readiness_not_learner_bundle_persistence",
          notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
        }}
        onInitiateSceneGeneration={onInitiateSceneGeneration}
        onAttachSceneGenerationReview={onAttachSceneGenerationReview}
        onCheckSceneGenerationPublicationReadiness={onCheckSceneGenerationPublicationReadiness}
      />,
    );

    const panel = screen.getByLabelText("3D environment generation queue");
    expect(within(panel).getByRole("heading", { name: "3D Environment Generation Queue" })).toBeInTheDocument();
    expect(within(panel).getByText("12 environment packets")).toBeInTheDocument();
    expect(within(panel).getAllByText("12 blocked before generation review").length).toBeGreaterThan(0);
    expect(within(panel).getByText("0 ready for generation review")).toBeInTheDocument();
    expect(within(panel).getByText("5 pending authoring tasks")).toBeInTheDocument();
    expect(within(panel).getByText("1 blocked work order")).toBeInTheDocument();
    expect(within(panel).getByText("work_order_queue_not_asset_production")).toBeInTheDocument();
    expect(within(panel).getByText("attach_environment_generation_evidence: 12")).toBeInTheDocument();
    expect(within(panel).getByText("do_not_use_stablegen_without_legal_exception: 1")).toBeInTheDocument();
    expect(within(panel).getByText("Missing evidence types")).toBeInTheDocument();
    expect(within(panel).getByText("blender_bake_report: 1, clinical_visual_review_request: 1, collider_simplification_report: 1")).toBeInTheDocument();
    expect(within(panel).getByText("ED chest pain exam bay")).toBeInTheDocument();
    expect(within(panel).getByText("ed_exam_bay_environment")).toBeInTheDocument();
    expect(within(panel).getByText("5 spatial zones; first zone: patient_bedside. Required assets: 2.")).toBeInTheDocument();
    expect(panel).toHaveTextContent(
      "Required evidence: blender_bake_report, gltf_validation_report, quest_budget_report",
    );
    expect(panel).toHaveTextContent(
      "Handoff summary: ED chest pain exam bay: 5 authoring tasks and 8 evidence outputs before generation review.",
    );
    expect(panel).toHaveTextContent("Next action: Attach Blender/manual-modeling export evidence.");
    expect(panel).toHaveTextContent("Missing evidence: blender_bake_report, clinical_visual_review_request, collider_simplification_report");
    expect(panel).toHaveTextContent("Review blockers: environment_generation_evidence_missing");
    expect(panel).toHaveTextContent("Handoff boundary: operator_handoff_not_asset_generation");
    expect(panel).toHaveTextContent("Gate blockers: environment_generation_evidence_missing");
    expect(panel).toHaveTextContent("5 authoring tasks");
    expect(panel).toHaveTextContent("prepare_scene_layout");
    expect(panel).toHaveTextContent("blender");
    expect(panel).toHaveTextContent("authoring_work_order_not_generated_asset");
    expect(panel).toHaveTextContent("Admin-initiated scene generation starts after scenario configuration");
    expect(panel).toHaveTextContent("humanoids, hair, clothing, rigging, animation, equipment, environment assets, blob publication, runtime bundle binding, and review evidence");
    expect(panel).toHaveTextContent("Planning/review packet only; no generated asset, runtime dependency, or Quest evidence is implied.");
    expect(within(panel).getByLabelText("Asset pipeline tool matrix")).toBeInTheDocument();
    expect(panel).toHaveTextContent("7 recommended pipeline tools. Authoring-ready: anny, blender, makehuman_outputs, mesh2motion.");
    expect(panel).toHaveTextContent("Sidecar candidates: skintokens_tokenrig, audio2face_adapter. Blocked: stablegen. Production runtime: none. Environment lane authoring tools: blender.");
    expect(within(panel).getByText("9 pending pipeline stages")).toBeInTheDocument();
    expect(within(panel).getByText("scene_generation_pipeline_queue_not_asset_production")).toBeInTheDocument();
    expect(within(panel).getByText("factory target peds_asthma_parent_anxiety_v1")).toBeInTheDocument();
    expect(within(panel).getByText("review_gated_factory_metadata_only; generation approval inferred false")).toBeInTheDocument();
    expect(within(panel).getByText("Scene pipeline: peds_asthma_parent_anxiety_v1")).toBeInTheDocument();
    expect(within(panel).getByText("review-gated factory target")).toBeInTheDocument();
    const humanoidRuntimeHandoff = within(panel).getByLabelText("Humanoid runtime readiness handoff");
    expect(humanoidRuntimeHandoff).toHaveTextContent("Humanoid runtime readiness handoff");
    expect(humanoidRuntimeHandoff).toHaveTextContent("patient");
    expect(humanoidRuntimeHandoff).toHaveTextContent("badge realismBlocked until actor-specific humanoid gate evidence attaches");
    expect(humanoidRuntimeHandoff).toHaveTextContent("animated_humanoid_runtime_playback");
    expect(humanoidRuntimeHandoff).toHaveTextContent("dialogue_viseme_and_gaze_mapping");
    expect(humanoidRuntimeHandoff).toHaveTextContent("emotion_aligned_expression_transition_cue");
    expect(humanoidRuntimeHandoff).toHaveTextContent("dialogue_eye_micro_saccade_blink_cue");
    expect(humanoidRuntimeHandoff).toHaveTextContent("generated_eyelid_blink_control_cue");
    expect(humanoidRuntimeHandoff).toHaveTextContent("locomotion true");
    expect(humanoidRuntimeHandoff).toHaveTextContent("expression true");
    expect(humanoidRuntimeHandoff).toHaveTextContent("gaze true");
    expect(humanoidRuntimeHandoff).toHaveTextContent("lip-sync true");
    expect(humanoidRuntimeHandoff).toHaveTextContent("interactive true");
    expect(humanoidRuntimeHandoff).toHaveTextContent("runtime_realism_evidence_not_attached_to_encounter_bundle");
    expect(humanoidRuntimeHandoff).toHaveTextContent("visual_qa_evidence_not_attached_to_encounter_bundle");
    expect(humanoidRuntimeHandoff).toHaveTextContent("case_definition_humanoid_runtime_handoff_metadata_only");
    expect(humanoidRuntimeHandoff).toHaveTextContent("generated_humanoid_asset_readiness, animation_quality, quest_readiness, runtime_readiness, clinical_validity, scoring_validity");
    expect(within(panel).getByText("1 scene generation requests")).toBeInTheDocument();
    expect(within(panel).getByText("scene_generation_request_queue_not_asset_production")).toBeInTheDocument();
    expect(panel).toHaveTextContent("Latest scene request: ed_chest_pain_priority_v1");
    expect(panel).toHaveTextContent("pending_runtime_asset_review");
    expect(panel).toHaveTextContent("attach_runtime_asset_review_decisions");
    expect(panel).toHaveTextContent("Publication gate: ready to run generated bundle publisher");
    expect(panel).toHaveTextContent("learner runtime gate: blocked");
    expect(panel).toHaveTextContent("Learner-use blockers: runtime_realism_evidence_not_attached_to_encounter_bundle, visual_qa_evidence_not_attached_to_encounter_bundle, quest_runtime_evidence_not_attached_to_encounter_bundle");
    expect(panel).toHaveTextContent("publication_readiness_not_learner_bundle_persistence");
    expect(panel).toHaveTextContent("Evidence gates: asset_production_review attached requires no additional signal ids, runtime_realism_evidence pending (1 blockers) requires animated_humanoid_runtime_playback, emotion_aligned_expression_transition_cue, visual_qa_evidence pending (1 blockers) requires humanoid_realism_visual_qa_review, emotion_expression_transition_readability");
    expect(panel).toHaveTextContent("Scenario status boundary: approved; approved_scenario_factory_planning_only; learner-use blocked=false; blockers none; scenario_status_gate_not_clinical_or_production_readiness");
    expect(panel).toHaveTextContent("Runtime bundle gate refs: runtime_bundle_assembly_audit blocked (runtime_realism_evidence_not_attached_to_encounter_bundle), human_runtime_asset_review attached");
    expect(panel).toHaveTextContent("Runtime bundle assembly audit: sources scenario_definition:ed_chest_pain_priority_v1; humanoid refs patient:patient_robert_hayes_v1; learner-use blocked until gates attach=true; asset_reference_audit_metadata_not_materialized_assets");
    expect(panel).toHaveTextContent("Publication metadata: 6 generated asset refs; 3 humanoids; 2 equipment refs; publication review refs generated_patient_model_review_gate_v1:privacy_evidence; local_publication_metadata_not_runtime_readiness");
    expect(panel).toHaveTextContent("Humanoid realism profiles: 3; actor roles: patient, nurse, spouse; required signals: animated_humanoid_runtime_playback, dialogue_viseme_and_gaze_mapping, dialogue_eye_micro_saccade_blink_cue, generated_eyelid_blink_control_cue; metadata_only_not_visual_quality_evidence");
    expect(panel).toHaveTextContent("Humanoid metadata blockers: humanoid_metadata_review_required:animated_humanoid_runtime_playback, humanoid_metadata_review_required:dialogue_viseme_and_gaze_mapping");
    expect(panel).toHaveTextContent("Human review actions: review_humanoid_realism_metadata available (humanoid_metadata_review_required:dialogue_viseme_and_gaze_mapping), resolve_scenario_approval_boundary complete; human_review_action_not_automated_approval");
    expect(panel).toHaveTextContent("Dynamic behavior coverage: dialogue patient, nurse, spouse; gaze patient, nurse, spouse; placement patient, nurse, spouse; affect patient, nurse, spouse (4 timelines; metadata_only_not_runtime_facial_animation_evidence); missing none; blockers none; metadata_only_not_runtime_behavior_evidence");
    expect(panel).toHaveTextContent("Encounter factory input planning: 10 work-order intents (actors 3, environment 1, equipment 6); shared asset lookup keys 3; dynamic behavior tags ecg_request, family_communication, urgent_escalation; factory selection anchor order 1 via next_scenario_fallback (review_gated_factory_metadata_only); blockers none; metadata_only_not_asset_generation");
    expect(panel).toHaveTextContent("Materialization input manifest: 3 actor inputs; 6 equipment inputs");
    expect(panel).toHaveTextContent("actor cues actor_specific_body_profile_required, actor_specific_clothing_required, actor_specific_hair_face_required, actor_specific_rig_preservation_required");
    expect(panel).toHaveTextContent("equipment cues scenario_specific_equipment_variant_evidence, equipment_scale_validation_evidence, equipment_placement_anchor_evidence, clinical_affordance_evidence");
    expect(panel).toHaveTextContent("blockers 3; provider false; paid APIs false; external network false; metadata_only_provider_neutral_materialization_inputs");
    expect(panel).toHaveTextContent("Materialization evidence attachments: 36/36 slots attached; missing 0; held or invalid 0; all slots satisfied true; blockers 1; runtime false; learner false; Quest false; metadata_only_materialization_evidence_attachment_summary");
    expect(panel).toHaveTextContent("Materialization input review actions: review_actor_materialization_inputs available (3 inputs; 13 blockers; provider false; runtime false), hold_equipment_materialization_inputs available (6 inputs; 25 blockers; provider false; runtime false); provider false; runtime false; learner false; Quest false; metadata_only_materialization_input_review_actions");
    expect(panel).toHaveTextContent("Materialization input review decisions: 2 decisions; reviewed 1; held 1; provider false; runtime false; learner false; Quest false; metadata_only_materialization_input_review_decisions");
    expect(panel).toHaveTextContent("Runtime realism evidence input review decisions: 2 decisions; reviewed 1; held 1; sample inputs runtime-realism-evidence-input:patient_maya_johnson_v1, visual-qa-evidence-input:pulse_oximeter_equipment; provider false; runtime false; learner false; Quest false; metadata_only_runtime_realism_evidence_input_review_decisions");
    expect(panel).toHaveTextContent("Runtime visual evidence attachment summary: reviewed metadata-only 1; held metadata-only 1; attached runtime evidence 0; attached visual QA evidence 0; blockers runtime_realism_evidence_not_attached_to_encounter_bundle, visual_qa_evidence_not_attached_to_encounter_bundle; runtime false; learner false; Quest false; runtime_visual_evidence_attachment_summary_metadata_only_until_artifacts_attach");
    expect(panel).toHaveTextContent("Runtime visual evidence attachment record: 1 metadata-only refs; runtime refs 1; visual QA refs 0; accepted refs runtime-realism-evidence-input:patient_maya_johnson_v1 -> runtime-evidence://local-browser/patient-gaze-expression; provider false; runtime false; learner false; Quest false; metadata_only_runtime_visual_evidence_attachment_refs_not_launch_evidence");
    expect(panel).toHaveTextContent("Asset release ladder replay projection: 9 assets; release-ladder complete 2; blocked 7; missing required 0; blockers 8; station measurements ready; sample blocked assets patient_maya_johnson_v1:provenance_license; runtime false; learner false; Quest false; production false; summary_only_asset_release_ladder_replay_projection_not_release_readiness");
    expect(panel).toHaveTextContent("Runtime visual evidence attachment actions: attach_runtime_realism_evidence_refs available (1 inputs; reviewed 1; held 0; attached 0; runtime false; learner false), attach_visual_qa_evidence_refs available (1 inputs; reviewed 0; held 1; attached 0; runtime false; learner false); provider false; runtime false; learner false; Quest false; metadata_only_runtime_visual_evidence_attachment_actions");
    expect(panel).toHaveTextContent("Runtime evidence capture scaffold: 3 runtime candidates; 9 visual QA candidates; submit candidates 12; candidate refs runtime-realism-evidence-input:patient_maya_johnson_v1 -> runtime-evidence://metadata-only/local-capture-scaffold/peds_asthma_parent_anxiety_v1/patient_maya_johnson_v1; provider false; runtime false; learner false; Quest false; metadata_only_runtime_evidence_capture_scaffold_not_runtime_or_visual_evidence");
    expect(panel).toHaveTextContent(
      "Encounter factory dry-run: status review_plan_created_not_asset_generation; 4 stages; actors patient, nurse, spouse; review gates scenario_configuration_review, humanoid_profile_review, dialogue_viseme_gaze_review; next review_factory_plan_before_generation_or_publication; blockers none; warnings none; boundaries metadataOnly=true generatedAssets=false learnerRuntime=false questClaim=false; encounter_factory_dry_run_not_asset_generation",
    );
    expect(panel).toHaveTextContent("Scene pipeline: peds_asthma_parent_anxiety_v1");
    expect(panel).toHaveTextContent("admin_scenario_configuration -> asset_need_expansion -> humanoid_generation -> hair_clothing_skin_generation -> rigging_animation_generation");
    expect(panel).toHaveTextContent("projection artifact review pending");
    expect(panel).toHaveTextContent("0 runtime asset review decisions");
    expect(panel).toHaveTextContent("Factory planning context: scene_generation_pipeline:ed_chest_pain_priority_v1; featured=false; review_gated_factory_metadata_only; generation approval inferred false");
    fireEvent.click(within(panel).getByRole("button", { name: "Initiate scene generation request" }));
    expect(onInitiateSceneGeneration).toHaveBeenCalledWith("peds_asthma_parent_anxiety_v1");
    fireEvent.click(within(panel).getByRole("button", { name: "Attach local runtime review decisions" }));
    expect(onAttachSceneGenerationReview).toHaveBeenCalledWith(expect.objectContaining({
      requestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
    }));
    fireEvent.click(within(panel).getByRole("button", { name: "Check publication readiness" }));
    expect(onCheckSceneGenerationPublicationReadiness).toHaveBeenCalledWith(expect.objectContaining({
      requestId: "scene_generation_request:ed_chest_pain_priority_v1:local-admin",
    }));
    expect(assertSafeClaimLanguage(panel.textContent ?? "")).toBe(panel.textContent ?? "");
  });

  it("colors attached scene generation review status as the attached state", () => {
    const workOrder = sceneGenerationPipelineQueueFixture().workOrders.at(0);
    if (!workOrder) {
      throw new Error("Expected scene generation pipeline queue fixture to include the first work order.");
    }

    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        sceneGenerationRequestQueue={{
          requestCount: 1,
          claimBoundary: "scene_generation_request_queue_not_asset_production",
          requests: [
            {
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
            },
          ],
        }}
      />,
    );

    const reviewStatusTag = screen.getByText("runtime_asset_review_attached").closest(".ant-tag");
    expect(reviewStatusTag).toHaveClass("ant-tag-blue");
    expect(assertSafeClaimLanguage(screen.getByLabelText("Latest scene generation request review status").textContent ?? "")).toBe(screen.getByLabelText("Latest scene generation request review status").textContent ?? "");

    const projectionArtifactStatusTag = screen.getByText("projection artifact review attached").closest(".ant-tag");
    expect(projectionArtifactStatusTag).toHaveClass("ant-tag-blue");
  });

  it("keeps draft scenario publication readiness visibly blocked after runtime review attaches", () => {
    const workOrder = sceneGenerationPipelineQueueFixture().workOrders.at(1);
    if (!workOrder) {
      throw new Error("Expected scene generation pipeline queue fixture to include the second work order.");
    }

    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        sceneGenerationRequestQueue={{
          requestCount: 1,
          claimBoundary: "scene_generation_request_queue_not_asset_production",
          requests: [
            {
              requestId: "scene_generation_request:peds_asthma_parent_anxiety_v1:local-admin",
              scenarioId: "peds_asthma_parent_anxiety_v1",
              createdAt: "2026-05-22T23:09:00.000Z",
              status: "accepted",
              reviewStatus: "runtime_asset_review_attached",
              nextAction: "attach_runtime_asset_review_decisions",
              runtimeAssetReviewDecisionCount: 1,
              accepted: true,
              productionAssetReadinessClaimed: false,
              claimBoundary: "scene_generation_request_not_asset_production",
              factoryPlanningContext: {
                scenarioId: "peds_asthma_parent_anxiety_v1",
                workOrderId: "scene_generation_pipeline:peds_asthma_parent_anxiety_v1",
                isFeaturedFactoryPlanningTarget: true,
                factoryPlanningClaimBoundary: "review_gated_factory_metadata_only",
                generationApprovalInferred: false,
              },
              workOrder,
            },
          ],
        }}
        sceneGenerationPublicationReadiness={{
          requestId: "scene_generation_request:peds_asthma_parent_anxiety_v1:local-admin",
          scenarioId: "peds_asthma_parent_anxiety_v1",
          canRunGeneratedBundlePublisher: false,
          canUseGeneratedBundleForLearnerRuntime: false,
          blockers: ["scenario_status:draft", "human_scenario_approval_required"],
          learnerRuntimeUseBlockers: [],
          nextAction: "attach_runtime_asset_review_decisions",
          scenarioReviewGate: {
            scenarioStatus: "draft",
            approvalBoundary: "draft_no_learner_use_without_human_approval",
            learnerUseBlocked: true,
            blockerIds: ["scenario_status:draft", "human_scenario_approval_required"],
            claimBoundary: "scenario_status_gate_not_clinical_or_production_readiness",
          },
          claimBoundary: "publication_readiness_not_learner_bundle_persistence",
          notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
        }}
      />,
    );

    const panel = screen.getByLabelText("3D environment generation queue");
    expect(panel).toHaveTextContent("Publication gate: blocked");
    expect(panel).toHaveTextContent(
      "Scenario status boundary: draft; draft_no_learner_use_without_human_approval; learner-use blocked=true; blockers scenario_status:draft, human_scenario_approval_required; scenario_status_gate_not_clinical_or_production_readiness",
    );
    expect(panel).toHaveTextContent(
      "Factory planning context: scene_generation_pipeline:peds_asthma_parent_anxiety_v1; featured=true; review_gated_factory_metadata_only; generation approval inferred false",
    );
    expect(panel).not.toHaveTextContent("Publication gate: ready to run generated bundle publisher");
    expect(assertSafeClaimLanguage(panel.textContent ?? "")).toBe(panel.textContent ?? "");
  });

  it("renders the faculty compile/materialization lock table with Lock switches and Override selects", () => {
    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        facultyCompileLockRows={[
          { rowId: "lock:actor:patient_maya_johnson_v1", kind: "actor", compileSubject: "patient_maya_johnson_v1", locked: true, stale: true, contentHash: "a1b2c3d4" },
          { rowId: "lock:equipment:nebulizer_mask_equipment", kind: "equipment", compileSubject: "nebulizer_mask_equipment", locked: false, stale: false },
        ]}
      />,
    );

    const panel = screen.getByLabelText("3D environment generation queue");
    const lockTable = within(panel).getByLabelText("Faculty compile/materialization lock table");
    expect(lockTable).toBeInTheDocument();
    expect(lockTable).toHaveTextContent("Faculty compile lock");
    expect(lockTable).toHaveTextContent("2 compile/materialization subjects");
    expect(within(lockTable).getByRole("columnheader", { name: "Kind" })).toBeInTheDocument();
    expect(within(lockTable).getByRole("columnheader", { name: "Compile/materialization subject" })).toBeInTheDocument();
    expect(within(lockTable).getByRole("columnheader", { name: "Stale" })).toBeInTheDocument();
    expect(within(lockTable).getByRole("columnheader", { name: "Content hash" })).toBeInTheDocument();
    expect(within(lockTable).getByRole("columnheader", { name: "Lock" })).toBeInTheDocument();
    expect(within(lockTable).getByRole("columnheader", { name: "Override" })).toBeInTheDocument();
    expect(lockTable).toHaveTextContent("patient_maya_johnson_v1");
    expect(lockTable).toHaveTextContent("nebulizer_mask_equipment");
    expect(lockTable).toHaveTextContent("a1b2c3d4");
    expect(lockTable).toHaveTextContent("stale");
    expect(within(lockTable).getAllByRole("switch")).toHaveLength(2);
    expect(within(lockTable).getByRole("switch", { name: "Lock patient_maya_johnson_v1" })).toBeChecked();
    expect(within(lockTable).getByRole("switch", { name: "Lock nebulizer_mask_equipment" })).not.toBeChecked();
    expect(lockTable).toHaveTextContent("Lock and override changes are faculty review metadata persisted to the local compile-lock store; they do not promote or publish a compile/materialization packet.");
    expect(assertSafeClaimLanguage(panel.textContent ?? "")).toBe(panel.textContent ?? "");
  });

  it("renders the faculty compile/materialization lock table with an empty state when no rows are attached", () => {
    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
      />,
    );

    const lockTable = screen.getByLabelText("Faculty compile/materialization lock table");
    expect(lockTable).toBeInTheDocument();
    expect(lockTable).toHaveTextContent("No compile/materialization lock rows attached yet.");
    expect(lockTable).toHaveTextContent("0 compile/materialization subjects");
  });

  it("derives faculty compile lock rows from scene pipeline actor and equipment ids for App wiring", async () => {
    const { rows } = await lockRowsAndEdgesViaHook(sceneGenerationPipelineQueueFixture());

    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.rowId)).size).toBe(rows.length);
    expect(rows.every((row) => row.locked === false)).toBe(true);
    expect(rows).toContainEqual({ rowId: "lock:actor:patient_actor_v1", kind: "actor", compileSubject: "patient_actor_v1", locked: false, stale: false });
    expect(rows).toContainEqual({ rowId: "lock:equipment:12-lead ECG machine", kind: "equipment", compileSubject: "12-lead ECG machine", locked: false, stale: false });
    expect(rows).toContainEqual({ rowId: "lock:equipment:nebulizer", kind: "equipment", compileSubject: "nebulizer", locked: false, stale: false });

    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        facultyCompileLockRows={rows}
      />,
    );

    const panel = screen.getByLabelText("3D environment generation queue");
    const lockTable = screen.getByLabelText("Faculty compile/materialization lock table");
    expect(lockTable).toHaveTextContent(`${rows.length} compile/materialization subjects`);
    const lockSwitches = within(lockTable).getAllByRole("switch");
    expect(lockSwitches).toHaveLength(rows.length);
    expect(lockSwitches.every((node) => node.getAttribute("aria-checked") === "false")).toBe(true);
    expect(lockTable).toHaveTextContent("Lock and override changes are faculty review metadata persisted to the local compile-lock store; they do not promote or publish a compile/materialization packet.");
    expect(assertSafeClaimLanguage(panel.textContent ?? "")).toBe(panel.textContent ?? "");
  });

  it("keeps a locked row locked across a re-render when the parent owns lock state", () => {
    const initialRows: FacultyCompileLockRow[] = [
      { rowId: "lock:actor:patient_maya_johnson_v1", kind: "actor", compileSubject: "patient_maya_johnson_v1", locked: false, stale: false },
    ];
    function LockRowHarness() {
      const [rows, setRows] = useState(initialRows);
      return (
        <EnvironmentGenerationQueuePanel
          environmentGenerationQueue={environmentGenerationQueueFixture()}
          sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
          facultyCompileLockRows={rows}
          onFacultyCompileLockChange={(rowId, locked) =>
            setRows((currentRows) => currentRows.map((row) => (row.rowId === rowId ? { ...row, locked } : row)))
          }
          onFacultyCompileOverrideChange={(rowId, overridePath) =>
            setRows((currentRows) => currentRows.map((row) => (row.rowId === rowId ? { ...row, ...(overridePath === undefined ? {} : { overridePath }) } : row)))
          }
        />
      );
    }

    const { rerender } = render(<LockRowHarness />);
    const lockSwitch = () => within(screen.getByLabelText("Faculty compile/materialization lock table"))
      .getByRole("switch", { name: "Lock patient_maya_johnson_v1" });
    expect(lockSwitch()).not.toBeChecked();

    fireEvent.click(lockSwitch());
    expect(lockSwitch()).toBeChecked();

    // A plain re-render with the same parent state must not reset the lock.
    rerender(<LockRowHarness />);
    expect(lockSwitch()).toBeChecked();
    expect(assertSafeClaimLanguage(screen.getByLabelText("3D environment generation queue").textContent ?? "")).toBe(screen.getByLabelText("3D environment generation queue").textContent ?? "");
  });

  it("offers only the four ActorPhenotypeSchema override paths and refuses free text", async () => {
    const onFacultyCompileOverrideChange = vi.fn();
    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        facultyCompileLockRows={[
          { rowId: "lock:actor:patient_maya_johnson_v1", kind: "actor", compileSubject: "patient_maya_johnson_v1", locked: true, stale: false, overridePath: "/garmentLayers" },
        ]}
        onFacultyCompileOverrideChange={onFacultyCompileOverrideChange}
      />,
    );

    const lockTable = screen.getByLabelText("Faculty compile/materialization lock table");
    const overrideInput = within(lockTable).getByLabelText("Override path for patient_maya_johnson_v1") as HTMLInputElement;
    // Single non-tags Select refuses free text: the inner input is read-only, not an editable text box.
    expect(overrideInput.readOnly).toBe(true);
    expect(lockTable).toHaveTextContent("/garmentLayers");

    fireEvent.mouseDown(overrideInput);
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["/garmentLayers", "/clothing_style", "/wardrobeRole", "/fabricPalette"]);

    const wardrobeOption = options[2];
    if (!wardrobeOption) {
      throw new Error("Expected a /wardrobeRole option in the override dropdown.");
    }
    fireEvent.click(wardrobeOption);
    expect(onFacultyCompileOverrideChange).toHaveBeenCalledWith("lock:actor:patient_maya_johnson_v1", "/wardrobeRole");
    expect(assertSafeClaimLanguage(screen.getByLabelText("3D environment generation queue").textContent ?? "")).toBe(screen.getByLabelText("3D environment generation queue").textContent ?? "");
  });

  it("persists the override VALUE with the chosen override path when the value input changes", () => {
    const onFacultyCompileOverrideChange = vi.fn();
    const onFacultyCompileOverrideValueChange = vi.fn();
    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        facultyCompileLockRows={[
          { rowId: "lock:actor:patient_maya_johnson_v1", kind: "actor", compileSubject: "patient_maya_johnson_v1", locked: true, stale: false, overridePath: "/garmentLayers", overrideValue: "scrub_shirt" },
        ]}
        onFacultyCompileOverrideChange={onFacultyCompileOverrideChange}
        onFacultyCompileOverrideValueChange={onFacultyCompileOverrideValueChange}
      />,
    );

    const lockTable = screen.getByLabelText("Faculty compile/materialization lock table");
    const valueInput = within(lockTable).getByLabelText("Override value for patient_maya_johnson_v1") as HTMLInputElement;
    expect(valueInput.value).toBe("scrub_shirt");

    fireEvent.change(valueInput, { target: { value: "hospital_gown" } });
    expect(onFacultyCompileOverrideValueChange).toHaveBeenCalledWith("lock:actor:patient_maya_johnson_v1", "hospital_gown");
    expect(assertSafeClaimLanguage(screen.getByLabelText("3D environment generation queue").textContent ?? "")).toBe(screen.getByLabelText("3D environment generation queue").textContent ?? "");
  });

  it("shows the override value as read-only metadata when no value change handler is wired", () => {
    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        facultyCompileLockRows={[
          { rowId: "lock:actor:patient_maya_johnson_v1", kind: "actor", compileSubject: "patient_maya_johnson_v1", locked: true, stale: false, overridePath: "/garmentLayers", overrideValue: "scrub_shirt" },
        ]}
      />,
    );

    const lockTable = screen.getByLabelText("Faculty compile/materialization lock table");
    expect(lockTable).toHaveTextContent("scrub_shirt");
    expect(within(lockTable).queryByLabelText("Override value for patient_maya_johnson_v1")).toBeNull();
    expect(assertSafeClaimLanguage(screen.getByLabelText("3D environment generation queue").textContent ?? "")).toBe(screen.getByLabelText("3D environment generation queue").textContent ?? "");
  });

  it("merges locked flags, override paths, and override values onto fresh queue rows by row identity", async () => {
    const captured: {
      rows: FacultyCompileLockRow[];
      lock?: (rowId: string, locked: boolean) => void;
      overridePath?: (rowId: string, path: "/garmentLayers") => void;
      overrideValue?: (rowId: string, value: unknown) => void;
    } = { rows: [] };
    const client: FacultyCompileLockClient = {
      persistFacultyCompileLock: vi.fn(async () => ({})) as never,
    };
    function HookProbe({ queue }: { queue: ScenarioSceneGenerationPipelineWorkOrderQueue }) {
      const hook = useFacultyCompileLocks(queue, client);
      captured.rows = hook.facultyCompileLockRows;
      captured.lock = hook.handleFacultyCompileLockChange;
      captured.overridePath = hook.handleFacultyCompileOverrideChange;
      captured.overrideValue = hook.handleFacultyCompileOverrideValueChange;
      return null;
    }
    const firstQueue = sceneGenerationPipelineQueueFixture();
    const { rerender, unmount } = render(<HookProbe queue={firstQueue} />);
    await waitFor(() => {
      expect(captured.rows.length).toBeGreaterThan(0);
    });
    const actorRowId = "lock:actor:patient_actor_v1";
    act(() => { captured.lock?.(actorRowId, true); });
    act(() => { captured.overridePath?.(actorRowId, "/garmentLayers"); });
    act(() => { captured.overrideValue?.(actorRowId, "scrub_shirt"); });
    rerender(<HookProbe queue={structuredClone(firstQueue)} />);
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === actorRowId)?.overrideValue).toBe("scrub_shirt");
    });
    expect(captured.rows).toContainEqual(expect.objectContaining({
      rowId: actorRowId, locked: true, stale: false, overridePath: "/garmentLayers", overrideValue: "scrub_shirt",
    }));
    expect(captured.rows.find((row) => row.rowId === "lock:equipment:nebulizer")).toMatchObject({ locked: false, stale: false });
    unmount();
  });

  it("marks a merged lock stale when the reviewed content hash moves, and current when it matches", async () => {
    const nodeAt = (contentHash: string): EvidenceCompileNode[] => [
      { nodeId: "actor:patient_actor_v1:wardrobe", contentHash, lock: { locked: true, lockedContentHash: contentHash } },
    ];
    const captured: {
      rows: FacultyCompileLockRow[];
      lock?: (rowId: string, locked: boolean) => void;
    } = { rows: [] };
    const client: FacultyCompileLockClient = {
      persistFacultyCompileLock: vi.fn(async () => ({})) as never,
    };
    const queue = sceneGenerationPipelineQueueFixture();
    function HookProbe({ nodes }: { nodes: EvidenceCompileNode[] }) {
      const hook = useFacultyCompileLocks(queue, client, undefined, nodes);
      captured.rows = hook.facultyCompileLockRows;
      captured.lock = hook.handleFacultyCompileLockChange;
      return null;
    }
    const actorRowId = "lock:actor:patient_actor_v1";
    const { rerender, unmount } = render(<HookProbe nodes={nodeAt("hash-at-lock")} />);
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === actorRowId)?.contentHash).toBe("hash-at-lock");
    });
    act(() => { captured.lock?.(actorRowId, true); });
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === actorRowId)).toMatchObject({
        locked: true, stale: false, contentHash: "hash-at-lock",
      });
    });
    rerender(<HookProbe nodes={nodeAt("hash-after-edit")} />);
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === actorRowId)?.stale).toBe(true);
    });
    expect(captured.rows.find((row) => row.rowId === actorRowId)).toMatchObject({
      locked: true, stale: true, staleReason: "built_file_changed", contentHash: "hash-after-edit",
    });
    // A second refresh with the same new hash keeps the out-of-date mark.
    rerender(<HookProbe nodes={nodeAt("hash-after-edit")} />);
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === actorRowId)).toMatchObject({
        locked: true, stale: true, staleReason: "built_file_changed", contentHash: "hash-after-edit",
      });
    });
    unmount();
  });

  it("shows a stored lock and override after a reload, current when the case is unchanged", async () => {
    const client: FacultyCompileLockClient = {
      persistFacultyCompileLock: vi.fn(async () => ({})) as never,
      listFacultyCompileLocks: vi.fn(async () => storedLockRecord([
        {
          nodeId: "actor:patient_actor_v1:wardrobe",
          locked: true,
          overridePath: "/garmentLayers",
          overrideValue: "scrub_shirt",
          reviewedCaseIdentity: "identity-v1",
          reviewedVersion: 1,
        },
      ], { identity: "identity-v1", version: 1 })),
    };
    const { captured, unmount } = renderStoredLockHook(client);
    const actorRowId = "lock:actor:patient_actor_v1";
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === actorRowId)).toMatchObject({
        locked: true, stale: false, overridePath: "/garmentLayers", overrideValue: "scrub_shirt",
        authoredContentIdentity: "identity-v1", reviewedVersion: 1,
        currentCaseIdentity: "identity-v1", currentCaseVersion: 1,
      });
    });
    expect(captured.rows.find((row) => row.rowId === "lock:equipment:nebulizer")).toMatchObject({ locked: false, stale: false });
    unmount();
  });

  it("marks a stored lock out of date when the case text changed, keeps it so on refresh, and clears it on relock", async () => {
    const persistFacultyCompileLock = vi.fn(async () => ({})) as never;
    const client: FacultyCompileLockClient = {
      persistFacultyCompileLock,
      listFacultyCompileLocks: vi.fn(async () => storedLockRecord([
        {
          nodeId: "actor:patient_actor_v1:wardrobe",
          locked: true,
          reviewedCaseIdentity: "identity-v1",
          reviewedVersion: 1,
        },
      ], { identity: "identity-v2", version: 1 })),
    };
    const { captured, rerenderQueue, queue, unmount } = renderStoredLockHook(client);
    const actorRowId = "lock:actor:patient_actor_v1";
    const outOfDate = {
      locked: true, stale: true, staleReason: "case_text_changed",
      authoredContentIdentity: "identity-v1", reviewedVersion: 1,
      currentCaseIdentity: "identity-v2", currentCaseVersion: 1,
    };
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === actorRowId)).toMatchObject(outOfDate);
    });
    rerenderQueue(structuredClone(queue));
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === actorRowId)).toMatchObject(outOfDate);
    });
    act(() => { captured.lock?.(actorRowId, false); });
    act(() => { captured.lock?.(actorRowId, true); });
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === actorRowId)).toMatchObject({
        locked: true, stale: false, authoredContentIdentity: "identity-v2", reviewedVersion: 1,
      });
    });
    expect(captured.rows.find((row) => row.rowId === actorRowId)?.staleReason).toBeUndefined();
    expect(persistFacultyCompileLock).toHaveBeenCalledWith(expect.objectContaining({ locked: true, reviewed: true }));
    unmount();
  });

  it("marks a lock out of date when the case is edited while the page is open", async () => {
    let identity = "identity-v1";
    const client: FacultyCompileLockClient = {
      persistFacultyCompileLock: vi.fn(async () => ({})) as never,
      listFacultyCompileLocks: vi.fn(async () => storedLockRecord([
        { nodeId: "actor:patient_actor_v1:wardrobe", locked: true, reviewedCaseIdentity: "identity-v1", reviewedVersion: 1 },
      ], { identity, version: 1 })),
    };
    const { captured, rerenderQueue, queue, unmount } = renderStoredLockHook(client);
    const row = () => captured.rows.find((candidate) => candidate.rowId === "lock:actor:patient_actor_v1");
    await waitFor(() => expect(row()).toMatchObject({ locked: true, stale: false }));
    identity = "identity-v2";
    rerenderQueue(structuredClone(queue));
    await waitFor(() => expect(row()).toMatchObject({ locked: true, stale: true, staleReason: "case_text_changed" }));
    identity = "identity-v1";
    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(row()).toMatchObject({ locked: true, stale: false }));
    unmount();
  });

  it("sends the case identity it showed, and shows the stored state when the server refuses the lock", async () => {
    let refuse: (reason: Error) => void = () => undefined;
    const persistFacultyCompileLock = vi.fn(() => new Promise<never>((_resolve, reject) => { refuse = reject; }));
    const client: FacultyCompileLockClient = {
      persistFacultyCompileLock,
      listFacultyCompileLocks: vi.fn(async () => storedLockRecord([], { identity: "identity-v1", version: 1 })),
    };
    const { captured, unmount } = renderStoredLockHook(client);
    const row = () => captured.rows.find((candidate) => candidate.rowId === "lock:actor:patient_actor_v1");
    await waitFor(() => expect(row()?.currentCaseIdentity).toBe("identity-v1"));
    act(() => { captured.lock?.("lock:actor:patient_actor_v1", true); });
    expect(row()?.locked).toBe(true);
    expect(persistFacultyCompileLock).toHaveBeenCalledWith(expect.objectContaining({ reviewed: true, seenCaseIdentity: "identity-v1" }));
    act(() => { refuse(new Error("case_changed")); });
    await waitFor(() => expect(row()?.locked).toBe(false));
    unmount();
  });

  it("takes the reviewed case from the server's answer when the lock is set before the stored locks arrive", async () => {
    const saved = storedLockRecord([
      { nodeId: "actor:patient_actor_v1:wardrobe", locked: true, reviewedCaseIdentity: "identity-v1", reviewedVersion: 1 },
    ], { identity: "identity-v1", version: 1 });
    const client: FacultyCompileLockClient = { persistFacultyCompileLock: vi.fn(async () => saved) };
    const { captured, unmount } = renderStoredLockHook(client);
    const row = () => captured.rows.find((candidate) => candidate.rowId === "lock:actor:patient_actor_v1");
    await waitFor(() => expect(row()).toBeDefined());
    act(() => { captured.lock?.("lock:actor:patient_actor_v1", true); });
    await waitFor(() => expect(row()).toMatchObject({ locked: true, stale: false, authoredContentIdentity: "identity-v1", currentCaseIdentity: "identity-v1" }));
    unmount();
  });

  it("marks a stored lock out of date when only the case version moved", async () => {
    const client: FacultyCompileLockClient = {
      persistFacultyCompileLock: vi.fn(async () => ({})) as never,
      listFacultyCompileLocks: vi.fn(async () => storedLockRecord([
        {
          nodeId: "equip:nebulizer",
          locked: true,
          reviewedCaseIdentity: "identity-v1",
          reviewedVersion: 1,
        },
      ], { identity: "identity-v1", version: 2 })),
    };
    const { captured, unmount } = renderStoredLockHook(client);
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === "lock:equipment:nebulizer")).toMatchObject({
        locked: true, stale: true, staleReason: "case_text_changed", reviewedVersion: 1, currentCaseVersion: 2,
      });
    });
    unmount();
  });

  it("marks a lock saved before case changes were tracked out of date with that reason", async () => {
    const client: FacultyCompileLockClient = {
      persistFacultyCompileLock: vi.fn(async () => ({})) as never,
      listFacultyCompileLocks: vi.fn(async () => storedLockRecord([
        { nodeId: "actor:patient_actor_v1:wardrobe", locked: true },
      ], { identity: "identity-v2", version: 2 })),
    };
    const { captured, unmount } = renderStoredLockHook(client);
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === "lock:actor:patient_actor_v1")).toMatchObject({
        locked: true, stale: true, staleReason: "locked_before_case_changes_tracked",
      });
    });
    expect(captured.rows.find((row) => row.rowId === "lock:actor:patient_actor_v1")?.authoredContentIdentity).toBeUndefined();
    unmount();
  });

  it("marks a stored lock out of date when the built file changed after it was locked", async () => {
    const client: FacultyCompileLockClient = {
      persistFacultyCompileLock: vi.fn(async () => ({})) as never,
      listFacultyCompileLocks: vi.fn(async () => storedLockRecord([
        {
          nodeId: "actor:patient_actor_v1:wardrobe",
          locked: true,
          reviewedCaseIdentity: "identity-v1",
          reviewedVersion: 1,
        },
      ], { identity: "identity-v1", version: 1 })),
    };
    const { captured, unmount } = renderStoredLockHook(client, [
      { nodeId: "actor:patient_actor_v1:wardrobe", contentHash: "hash-after-edit", lock: { locked: true, lockedContentHash: "hash-at-lock" } },
    ]);
    await waitFor(() => {
      expect(captured.rows.find((row) => row.rowId === "lock:actor:patient_actor_v1")).toMatchObject({
        locked: true, stale: true, staleReason: "built_file_changed",
        contentHash: "hash-after-edit", reviewedContentHash: "hash-at-lock",
      });
    });
    unmount();
  });

  it("renders out-of-date locks with the reason the case or built file changed", () => {
    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        facultyCompileLockRows={[
          { rowId: "lock:actor:patient_actor_v1", kind: "actor", compileSubject: "patient_actor_v1", locked: true, stale: true, staleReason: "case_text_changed" },
          { rowId: "lock:equipment:nebulizer", kind: "equipment", compileSubject: "nebulizer", locked: true, stale: true, staleReason: "built_file_changed" },
          { rowId: "lock:equipment:12-lead ECG machine", kind: "equipment", compileSubject: "12-lead ECG machine", locked: true, stale: true, staleReason: "locked_before_case_changes_tracked" },
        ]}
      />,
    );
    const lockTable = within(screen.getByLabelText("3D environment generation queue")).getByLabelText("Faculty compile/materialization lock table");
    expect(lockTable).toHaveTextContent("out of date");
    expect(lockTable).toHaveTextContent("case text changed");
    expect(lockTable).toHaveTextContent("built file changed");
    expect(lockTable).toHaveTextContent("locked before case changes were tracked");
    expect(within(lockTable).getByRole("switch", { name: "Lock patient_actor_v1" })).toBeChecked();
    expect(within(lockTable).getByRole("switch", { name: "Lock nebulizer" })).toBeChecked();
  });

  it("stamps evidence.v1 contentHash and stale onto faculty compile lock rows by compile-graph node id", async () => {
    const evidenceCompileNodes: EvidenceCompileNode[] = [
      { nodeId: "actor:patient_actor_v1:wardrobe", contentHash: "a1b2c3d4e5f60718293a4b5c6d7e8f90", lock: { locked: true } },
      { nodeId: "actor:patient_actor_v1:body", contentHash: "bodyhash0001", lock: { locked: false } },
      { nodeId: "equip:12-lead ECG machine", contentHash: "equiphash0001", lock: { locked: false } },
      { nodeId: "equip:nebulizer", contentHash: null, lock: { locked: true } },
    ];
    const { rows } = await lockRowsAndEdgesViaHook(sceneGenerationPipelineQueueFixture(), undefined, evidenceCompileNodes);

    // Actor rows resolve the split wardrobe node id the lock applies to.
    expect(rows).toContainEqual({ rowId: "lock:actor:patient_actor_v1", kind: "actor", compileSubject: "patient_actor_v1", locked: false, contentHash: "a1b2c3d4e5f60718293a4b5c6d7e8f90", stale: false });
    // Equipment with a real artifact hash and no evidence lock is current.
    expect(rows).toContainEqual({ rowId: "lock:equipment:12-lead ECG machine", kind: "equipment", compileSubject: "12-lead ECG machine", locked: false, contentHash: "equiphash0001", stale: false });
    // Equipment locked in evidence with a null artifact hash is stale (WCG dirty rule: unknown edge = dirty).
    expect(rows).toContainEqual({ rowId: "lock:equipment:nebulizer", kind: "equipment", compileSubject: "nebulizer", locked: false, stale: true });
  });

  it("marks a locked evidence node stale when its artifact hash moved after the lock", async () => {
    const { rows } = await lockRowsAndEdgesViaHook(sceneGenerationPipelineQueueFixture(), undefined, [
      { nodeId: "actor:patient_actor_v1:wardrobe", contentHash: "current-hash", lock: { locked: true, lockedContentHash: "lock-time-hash" } },
    ]);

    expect(rows).toContainEqual({ rowId: "lock:actor:patient_actor_v1", kind: "actor", compileSubject: "patient_actor_v1", locked: false, contentHash: "current-hash", stale: true });
  });

  it("keeps a locked evidence node current when its current artifact hash matches the lock-time hash", async () => {
    const { rows } = await lockRowsAndEdgesViaHook(sceneGenerationPipelineQueueFixture(), undefined, [
      { nodeId: "actor:patient_actor_v1:wardrobe", contentHash: "same-hash", lock: { locked: true, lockedContentHash: "same-hash" } },
    ]);

    expect(rows).toContainEqual({ rowId: "lock:actor:patient_actor_v1", kind: "actor", compileSubject: "patient_actor_v1", locked: false, contentHash: "same-hash", stale: false });
  });

  it("derives body->wardrobe->equipment compile dependency edges for App wiring", async () => {
    const { rows, edges } = await lockRowsAndEdgesViaHook(sceneGenerationPipelineQueueFixture());

    // Canvas is non-empty whenever the lock table is non-empty.
    expect(rows.length).toBeGreaterThan(0);
    expect(edges.length).toBeGreaterThan(0);
    expect(new Set(edges.map((edge) => `${edge.from}\u0000${edge.to}`)).size).toBe(edges.length);
    expect(edges.every((edge) => edge.kind === "body_to_clothing" || edge.kind === "wardrobe_to_equipment")).toBe(true);
    // Every actor contributes a body -> wardrobe bake edge.
    expect(edges).toContainEqual({ from: "actor:patient_actor_v1:body", to: "actor:patient_actor_v1:wardrobe", kind: "body_to_clothing" });
    // Each wardrobe bake feeds every equipment asset on the actor's work order.
    expect(edges).toContainEqual({ from: "actor:patient_actor_v1:wardrobe", to: "equip:12-lead ECG machine", kind: "wardrobe_to_equipment" });
    expect(edges).toContainEqual({ from: "actor:patient_actor_v1:wardrobe", to: "equip:nebulizer", kind: "wardrobe_to_equipment" });
    // Graph node ids mirror the compile-graph node ids the lock table locks.
    for (const row of rows) {
      const lockedNodeId = row.kind === "actor" ? `actor:${row.compileSubject}:wardrobe` : `equip:${row.compileSubject}`;
      expect(edges.some((edge) => edge.from === lockedNodeId || edge.to === lockedNodeId)).toBe(true);
    }

    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        facultyCompileLockRows={rows}
        compileEdges={edges}
      />,
    );

    const panel = screen.getByLabelText("3D environment generation queue");
    const graph = within(panel).getByLabelText("Compile/materialization dependency graph");
    expect(graph).toHaveTextContent(`${edges.length} compile dependency edges`);
    expect(assertSafeClaimLanguage(panel.textContent ?? "")).toBe(panel.textContent ?? "");
  });

  it("prefers stored evidence.v1 compileEdges over scene-pipeline queue pairs when present", async () => {
    const evidenceCompileEdges = [
      { from: "actor:patient_maya_johnson_v1:body", to: "actor:patient_maya_johnson_v1:wardrobe", kind: "body_to_clothing" },
      { from: "actor:patient_maya_johnson_v1:wardrobe", to: "equip:nebulizer", kind: "wardrobe_to_equipment" },
    ];
    const { edges } = await lockRowsAndEdgesViaHook(sceneGenerationPipelineQueueFixture(), evidenceCompileEdges);

    // The stored evidence edges win verbatim (same from/to/kind rows), not the
    // queue-derived body->wardrobe->equipment pairs.
    expect(edges).toEqual(evidenceCompileEdges);
  });

  it("falls back to scene-pipeline queue pairs when no evidence compileEdges are attached", async () => {
    const { edges } = await lockRowsAndEdgesViaHook(sceneGenerationPipelineQueueFixture());

    expect(edges.length).toBeGreaterThan(0);
    expect(edges.every((edge) => edge.kind === "body_to_clothing" || edge.kind === "wardrobe_to_equipment")).toBe(true);
    expect(edges).toContainEqual({ from: "actor:patient_actor_v1:body", to: "actor:patient_actor_v1:wardrobe", kind: "body_to_clothing" });
  });

  it("renders an empty compile graph state when no compile edges are attached", async () => {
    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
      />,
    );

    const graph = screen.getByLabelText("Compile/materialization dependency graph");
    expect(graph).toHaveTextContent("0 compile dependency edges");
    expect(graph).toHaveTextContent("read-only view; writes stay on the faculty compile lock table.");
    expect(graph).toHaveTextContent("no write path, Mongo persistence, or lock-API enforcement is implied");
    expect(assertSafeClaimLanguage(graph.textContent ?? "")).toBe(graph.textContent ?? "");
  });

  it("renders a single compile edge as a read-only graph view", async () => {
    render(
      <EnvironmentGenerationQueuePanel
        environmentGenerationQueue={environmentGenerationQueueFixture()}
        sceneGenerationPipelineQueue={sceneGenerationPipelineQueueFixture()}
        compileEdges={[{ from: "actor:patient_maya_johnson_v1:body", to: "actor:patient_maya_johnson_v1:wardrobe", kind: "body_to_clothing" }]}
      />,
    );

    const graph = screen.getByLabelText("Compile/materialization dependency graph");
    expect(graph).toHaveTextContent("1 compile dependency edge");
    expect(await screen.findByText(/^Body\s/)).toBeInTheDocument();
    expect(await screen.findByText(/^Wardrobe\s/)).toBeInTheDocument();
    expect((await screen.findAllByText(/patient_maya/)).length).toBe(2);
    expect(await screen.findByText("body_to_clothing")).toBeInTheDocument();
    expect(assertSafeClaimLanguage(graph.textContent ?? "")).toBe(graph.textContent ?? "");
  });

  it("renders compile graph nodes as read-only (not connectable or draggable)", async () => {
    render(
      <CompileGraphCanvas
        compileEdges={[
          { from: "actor:patient_maya_johnson_v1:body", to: "actor:patient_maya_johnson_v1:wardrobe", kind: "body_to_clothing" },
        ]}
      />,
    );

    const bodyNode = (await screen.findByText(/^Body\s/)).closest(".react-flow__node");
    expect(bodyNode).not.toBeNull();
    expect(bodyNode).not.toHaveClass("draggable");
    const handles = bodyNode?.querySelectorAll(".react-flow__handle") ?? [];
    expect(handles.length).toBeGreaterThan(0);
    for (const handle of handles) {
      expect(handle).not.toHaveClass("connectable");
    }
  });

  it("builds a deterministic three-column body/wardrobe/equipment DAG model from compile edges", () => {
    expect(buildCompileGraphModel([])).toEqual({ nodes: [], edges: [] });

    const model = buildCompileGraphModel([
      { from: "actor:patient_maya_johnson_v1:body", to: "actor:patient_maya_johnson_v1:wardrobe", kind: "body_to_clothing" },
      { from: "actor:patient_maya_johnson_v1:wardrobe", to: "equip:nebulizer_mask_equipment", kind: "wardrobe_to_equipment" },
      { from: "actor:patient_maya_johnson_v1:wardrobe", to: "equip:12-lead ECG machine", kind: "wardrobe_to_equipment" },
    ]);

    expect(model.nodes.map((node) => node.id).sort()).toEqual([
      "actor:patient_maya_johnson_v1:body",
      "actor:patient_maya_johnson_v1:wardrobe",
      "equip:12-lead ECG machine",
      "equip:nebulizer_mask_equipment",
    ]);
    // Body, wardrobe, and equipment bakes sit in three distinct columns.
    const bodyNode = model.nodes.find((node) => node.id === "actor:patient_maya_johnson_v1:body");
    const wardrobeNode = model.nodes.find((node) => node.id === "actor:patient_maya_johnson_v1:wardrobe");
    const equipmentNode = model.nodes.find((node) => node.id === "equip:nebulizer_mask_equipment");
    expect(bodyNode?.position.x).toBe(24);
    expect(wardrobeNode?.position.x).toBe(460);
    expect(equipmentNode?.position.x).toBe(896);
    expect(bodyNode?.position.x).toBeLessThan(wardrobeNode?.position.x ?? Number.POSITIVE_INFINITY);
    expect(wardrobeNode?.position.x).toBeLessThan(equipmentNode?.position.x ?? Number.POSITIVE_INFINITY);
    // Labels carry the baker family title plus a shortened subject.
    expect(bodyNode?.data["label"]).toBe("Body\npatient_maya…");
    expect(equipmentNode?.data["label"]).toBe("Equipment\nnebulizer_ma…");
    expect(model.edges).toEqual([
      expect.objectContaining({ source: "actor:patient_maya_johnson_v1:body", target: "actor:patient_maya_johnson_v1:wardrobe", label: "body_to_clothing" }),
      expect.objectContaining({ source: "actor:patient_maya_johnson_v1:wardrobe", target: "equip:nebulizer_mask_equipment", label: "wardrobe_to_equipment" }),
      expect.objectContaining({ source: "actor:patient_maya_johnson_v1:wardrobe", target: "equip:12-lead ECG machine", label: "wardrobe_to_equipment" }),
    ]);
  });
});

function environmentGenerationQueueFixture(): EnvironmentGenerationQueue {
  return {
    scenarioCount: 12,
    packetCount: 12,
    readyForGenerationReviewScenarioIds: [],
    blockedScenarioIds: Array.from({ length: 12 }, (_, index) => `scenario_${index + 1}`),
    nextReviewGateCounts: { attach_environment_generation_evidence: 12 },
    packets: [
      {
        scenarioId: "ed_chest_pain_priority_v1",
        environmentAssetId: "ed_exam_bay_environment",
        displayName: "ED chest pain exam bay",
        targetRuntime: "quest3_webxr",
        claimBoundary: "environment_generation_plan_not_generated_asset",
        requiredAssetIds: ["ed_exam_bay_environment", "patient_robert_hayes_character"],
        optionalContextAssetIds: ["ecg_cart_equipment"],
        spatialZones: [
          {
            zoneId: "patient_bedside",
            label: "Patient bedside interaction",
            purpose: "Anchor history and focused exam interaction.",
            assetIds: ["ed_exam_bay_environment", "patient_robert_hayes_character"],
            spatialAnchors: ["patient_head_position"],
            clinicalFidelityNotes: ["Keep bedside interaction readable."],
          },
          {
            zoneId: "learner_entry",
            label: "Learner entry",
            purpose: "Start the station safely.",
            assetIds: ["ed_exam_bay_environment"],
            spatialAnchors: ["doorway_panel"],
            clinicalFidelityNotes: ["Clear entry sightline."],
          },
          {
            zoneId: "nurse_workflow",
            label: "Nurse workflow",
            purpose: "Support handoff pressure.",
            assetIds: ["nurse_maria_alvarez_character"],
            spatialAnchors: ["nurse_standing_zone"],
            clinicalFidelityNotes: ["Visible from bedside."],
          },
          {
            zoneId: "family_interrupt",
            label: "Family interruption",
            purpose: "Support family pressure beats.",
            assetIds: ["spouse_anna_hayes_character"],
            spatialAnchors: ["doorway_interrupt_position"],
            clinicalFidelityNotes: ["Do not block bedside access."],
          },
          {
            zoneId: "diagnostic_equipment",
            label: "Diagnostic equipment",
            purpose: "Support ECG and monitor trace events.",
            assetIds: ["ecg_cart_equipment"],
            spatialAnchors: ["ecg_cart_parking_spot"],
            clinicalFidelityNotes: ["Readable low-poly silhouettes."],
          },
        ],
        stationBudget: {
          totalTriangles: 60000,
          totalTextureMegabytes: 80,
          totalDrawCalls: 28,
          blockers: [],
        },
        authoringToolIds: ["blender"],
        sidecarToolIds: ["skintokens_tokenrig"],
        blockedToolIds: ["stablegen"],
        productionRuntimeToolIds: [],
        reviewGates: [
          {
            gate: "attach_environment_generation_evidence",
            status: "blocked",
            evidenceRefs: [],
            blockers: ["environment_generation_evidence_missing"],
            recommendedAction: "Attach Blender/manual-modeling export evidence.",
          },
        ],
        nextReviewGate: "attach_environment_generation_evidence",
        readyForGenerationReview: false,
      },
    ],
  };
}

function sceneGenerationPipelineQueueFixture(): ScenarioSceneGenerationPipelineWorkOrderQueue {
  return {
    scenarioCount: 1,
    workOrderCount: 1,
    pendingStageCount: 9,
    claimBoundary: "scene_generation_pipeline_queue_not_asset_production",
    featuredFactoryPlanningScenarioId: "peds_asthma_parent_anxiety_v1",
    featuredFactoryPlanningWorkOrderId: "scene_generation_pipeline:peds_asthma_parent_anxiety_v1",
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
        actorWorkOrders: [sceneGenerationActorWorkOrderFixture("patient")],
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
      {
        workOrderId: "scene_generation_pipeline:peds_asthma_parent_anxiety_v1",
        scenarioId: "peds_asthma_parent_anxiety_v1",
        scenarioStatus: "draft",
        approvalBoundary: "scenario_status_preserved_no_generation_approval_inferred",
        initiatedFrom: "admin_scenario_configuration",
        claimBoundary: "admin_initiated_pipeline_contract_not_generated_asset",
        targetRuntime: "quest3_webxr",
        storageTarget: {
          storeKind: "azurite_blob",
          containerName: "openclinxr-assets",
          blobPrefix: "scenario-assets/peds_asthma_parent_anxiety_v1/",
          emulatorAllowed: true,
        },
        scenarioAssetIds: ["peds_asthma_patient_character"],
        characterAssetIds: ["peds_asthma_patient_character"],
        environmentAssetIds: ["peds_exam_room_environment"],
        equipmentAssetIds: ["nebulizer"],
        actorWorkOrders: [sceneGenerationActorWorkOrderFixture("patient")],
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
  };
}

function sceneGenerationActorWorkOrderFixture(actorRole: string): ScenarioSceneGenerationPipelineWorkOrderQueue["workOrders"][number]["actorWorkOrders"][number] {
  return {
    workOrderId: `actor_asset_work_order:peds_asthma_parent_anxiety_v1:${actorRole}`,
    actorId: `${actorRole}_actor_v1`,
    actorRole,
    displayName: actorRole,
    characterAssetId: `${actorRole}_character_pending_definition`,
    source: "scenario_actor_definition",
    ageBand: "adult",
    appearanceCues: {
      roleAppropriateClothing: [`${actorRole}_role_appropriate_clothing`],
      hairOrHeadCovering: [`${actorRole}_hair_or_head_covering_profile`],
      skinMaterial: [`${actorRole}_skin_material_or_morph_target_profile`],
    },
    riggingAndAnimationCues: ["canonical_skeleton_contract"],
    humanoidRuntimeReadinessHandoff: {
      claimBoundary: "case_definition_humanoid_runtime_handoff_metadata_only",
      actorRole,
      requiredSignalIds: [
        "animated_humanoid_runtime_playback",
        "dialogue_viseme_and_gaze_mapping",
        "emotion_aligned_expression_transition_cue",
        "dialogue_eye_micro_saccade_blink_cue",
        "generated_eyelid_blink_control_cue",
      ],
      locomotionRequired: true,
      expressionRequired: true,
      gazeRequired: true,
      lipSyncRequired: true,
      interactiveRequired: true,
      blockers: [
        "runtime_realism_evidence_not_attached_to_encounter_bundle",
        "visual_qa_evidence_not_attached_to_encounter_bundle",
      ],
      notEvidenceFor: [
        "generated_humanoid_asset_readiness",
        "animation_quality",
        "quest_readiness",
        "runtime_readiness",
        "clinical_validity",
        "scoring_validity",
      ],
    },
    humanoidRealismMetadata: {} as never,
    provenanceAndLicensingRefs: [],
    optimizationAndPerformanceRefs: [],
    requiredEvidenceIds: [],
    evidenceGateRefs: [],
    claimBoundary: "metadata_work_order_not_generated_asset",
  };
}
