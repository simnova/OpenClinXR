import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it } from "vitest";
import { buildActorModelContext, createMultiActorClinicalSession, type DurableClinicalEventRecord, projectDurableClinicalEventForReview, recordClinicalAction, routeActorInteraction } from "./index.js";
import { createActorInteractionRoutedMessage, createActorInteractionRouteMessage, createSessionStateClinicalEventMessage, createSessionStateSnapshotMessage, createSpatialActorTransformMessage, evaluateSessionStateWebSocketMessageDesign } from "./session-messaging.js";
import type { DurableClinicalEventKind } from "./types.js";

describe("session state", () => {
  it("creates actor state from scenario actors without claiming realtime sync or clinical validity", () => {
    const session = createMultiActorClinicalSession({
      scenario: edChestPainScenario,
      stationRunId: "station_run_session_state_001",
    });

    expect(session.actors.map((actor) => [actor.actorId, actor.role, actor.memory.privateFacts.length])).toEqual([
      ["patient_robert_hayes_v1", "patient", 2],
      ["spouse_anna_hayes_v1", "family", 1],
      ["nurse_maria_alvarez_v1", "nurse", 1],
    ]);
    expect(session.evidence).toEqual({
      architecture: "custom-domain-state-baseline",
      dependencyPosture: "no_new_runtime_dependencies",
      readyForProductionAdoption: false,
      notEvidenceFor: [
        "production_realtime_state_sync",
        "production_persistence",
        "llm_actor_quality",
        "quest_spatial_sync",
        "clinical_assessment_validity",
      ],
    });
  });

  it("routes addressed learner utterances to the intended actor and preserves private memory boundaries", () => {
    const session = createMultiActorClinicalSession({
      scenario: edChestPainScenario,
      stationRunId: "station_run_session_state_002",
    });

    const routed = routeActorInteraction(session, {
      atSecond: 120,
      learnerUtterance: "Nurse, can you repeat the blood pressure and get an ECG?",
      traceContextTags: ["vitals_review", "ecg_request"],
    });
    const nurseContext = buildActorModelContext(routed.updatedSession, routed.routedActorId);
    const patientContext = buildActorModelContext(routed.updatedSession, "patient_robert_hayes_v1");

    expect(routed.routedActorId).toBe("nurse_maria_alvarez_v1");
    expect(routed.routingReason).toBe("addressed_role_keyword");
    expect(nurseContext.conversationTurn).toBe(1);
    expect(nurseContext.privateMemory.factRefs).toEqual(["fact:nurse_maria_alvarez_v1:0"]);
    expect(nurseContext.privateMemory.factsForServerModelOnly).toContain(
      "Repeat blood pressure is falling and patient looks worse at minute seven",
    );
    expect(patientContext.conversationTurn).toBe(0);
    expect(patientContext.privateMemory.factsForServerModelOnly.join(" ")).not.toContain("Repeat blood pressure");
  });

  it("records final voice transcript provenance without storing raw audio", () => {
    const session = createMultiActorClinicalSession({
      scenario: edChestPainScenario,
      stationRunId: "station_run_session_state_voice_001",
    });

    const routed = routeActorInteraction(session, {
      atSecond: 142,
      learnerUtterance: "Anna, can you tell me exactly when his pain started?",
      traceContextTags: ["history_onset", "family_collateral"],
      source: {
        kind: "voice_transcript",
        streamId: "voice_stream_station_001",
        transcriptSegmentId: "segment_0007_final",
        finalTranscriptText: "Anna, can you tell me exactly when his pain started?",
        provider: "local_fastapi_transport_echo",
        provenanceRefs: ["trace:voice_stream_station_001:segment_0007_final"],
      },
    });

    expect(routed.routedActorId).toBe("spouse_anna_hayes_v1");
    expect(routed.updatedSession.interactionLog.at(-1)).toEqual({
      atSecond: 142,
      learnerUtterance: "Anna, can you tell me exactly when his pain started?",
      routedActorId: "spouse_anna_hayes_v1",
      routingReason: "addressed_actor_name",
      traceContextTags: ["history_onset", "family_collateral"],
      source: {
        kind: "voice_transcript",
        streamId: "voice_stream_station_001",
        transcriptSegmentId: "segment_0007_final",
        finalTranscriptText: "Anna, can you tell me exactly when his pain started?",
        provider: "local_fastapi_transport_echo",
        provenanceRefs: ["trace:voice_stream_station_001:segment_0007_final"],
        rawAudioStored: false,
      },
    });
  });

  // Spatial-transform updates via the unpublished spatial updater (IS85) are no longer
  // exercised here: no production code calls it. Clinical actions stay covered through
  // the public `recordClinicalAction`.
  it("tracks clinical actions as session state only", () => {
    let session = createMultiActorClinicalSession({
      scenario: edChestPainScenario,
      stationRunId: "station_run_session_state_003",
    });

    session = recordClinicalAction(session, {
      atSecond: 185,
      actorId: "nurse_maria_alvarez_v1",
      traceTag: "ecg_request",
      actionType: "order_requested",
      label: "12-lead ECG requested",
    });

    expect(session.clinicalState.completedTraceTags).toContain("ecg_request");
    expect(session.clinicalState.orders).toEqual([
      {
        actorId: "nurse_maria_alvarez_v1",
        atSecond: 185,
        label: "12-lead ECG requested",
        orderId: "order_1_ecg_request",
        status: "requested",
        traceTag: "ecg_request",
      },
    ]);
  });

  // IS85 (2026-12-27): the in-memory spike store is unpublished, so this test no longer
  // saves/lists/summarises records through it. Clinical-event validation and the
  // review-projection redaction are production behaviour (`projectDurableClinicalEventForReview`
  // is used by @openclinxr/data-mongodb), so records are constructed directly and projected.
  // Store-only behaviour (idempotency, replay ordering, conversation-turn separation and the
  // internal review summary) is not covered here — see logs-is85/pilot-internal-report.md.
  it("projects durable clinical events for review and redacts private payload", () => {
    const stationRunId = "station_run_durable_clinical_event_001";

    const records: DurableClinicalEventRecord[] = [
      clinicalEvent({
        clinicalEventId: "event_001_ecg_order_requested",
        stationRunId,
        actorId: "nurse_maria_alvarez_v1",
        atSecond: 180,
        eventKind: "order_status_changed",
        traceTag: "ecg_request",
        label: "12-lead ECG",
        status: "requested",
        payload: {
          public: {
            orderId: "order_1_ecg_request",
            requestedOrder: "12-lead ECG",
          },
          private: {
            hiddenFactRefs: ["fact:patient_robert_hayes_v1:1"],
            serverOnlyNotes: ["Recent cocaine use remains hidden until elicited."],
          },
        },
      }),
      clinicalEvent({
        clinicalEventId: "event_002_finding_diaphoresis",
        stationRunId,
        actorId: "patient_robert_hayes_v1",
        atSecond: 190,
        eventKind: "finding_recorded",
        traceTag: "physical_exam_general",
        label: "Patient appears diaphoretic",
        payload: {
          public: {
            findingId: "finding_1_diaphoretic",
            observed: true,
          },
        },
      }),
      clinicalEvent({
        clinicalEventId: "event_001_ecg_order_completed",
        stationRunId,
        actorId: "nurse_maria_alvarez_v1",
        atSecond: 205,
        eventKind: "order_status_changed",
        traceTag: "ecg_request",
        label: "12-lead ECG",
        status: "completed",
        payload: {
          public: {
            orderId: "order_1_ecg_request",
            requestedOrder: "12-lead ECG",
            resultSummary: "ST elevation present.",
            hiddenFactRefs: ["fact:patient_robert_hayes_v1:1"],
            nested: {
              hiddenClinicalTruth: "Recent cocaine use remains hidden until elicited.",
              displayHint: "show ECG result after completion",
            },
          },
          private: {
            hiddenFactRefs: ["fact:patient_robert_hayes_v1:1"],
            serverOnlyNotes: ["Recent cocaine use remains hidden until elicited."],
          },
        },
        provenanceRefs: [
          "trace:station_run_durable_clinical_event_001:180",
          "review:cardiology:ecg-overread",
        ],
      }),
      clinicalEvent({
        clinicalEventId: "event_003_checklist_airway",
        stationRunId,
        atSecond: 210,
        eventKind: "checklist_item_updated",
        label: "Airway and breathing assessed",
        status: "completed",
        payload: {
          public: {
            checklistItemId: "primary_survey_airway_breathing",
            checked: true,
          },
        },
      }),
      clinicalEvent({
        clinicalEventId: "event_004_rubric_acs",
        stationRunId,
        atSecond: 240,
        eventKind: "rubric_progress_updated",
        traceTag: "diagnostic_reasoning_acs",
        label: "ACS considered",
        status: "met",
        payload: {
          public: {
            rubricItemId: "diagnostic_reasoning_acs",
            scoreDraft: "met",
          },
        },
      }),
      clinicalEvent({
        clinicalEventId: "event_005_case_escalation",
        stationRunId,
        atSecond: 300,
        eventKind: "case_status_changed",
        traceTag: "escalation_to_attending",
        label: "Case escalated to attending",
        status: "escalated",
        payload: {
          public: {
            casePhase: "escalated_care",
          },
        },
      }),
      clinicalEvent({
        clinicalEventId: "event_006_clinical_action",
        stationRunId,
        actorId: "nurse_maria_alvarez_v1",
        atSecond: 320,
        eventKind: "clinical_action_recorded",
        traceTag: "team_communication",
        label: "Nurse repeats closed-loop instruction",
        status: "observed",
        payload: {
          public: {
            actionId: "closed_loop_communication_001",
            communicationPattern: "closed_loop",
          },
        },
      }),
    ];

    const projections = records.map(projectDurableClinicalEventForReview);

    expect(projections.map((event) => [event.clinicalEventId, event.eventKind, event.status])).toEqual([
      ["event_001_ecg_order_requested", "order_status_changed", "requested"],
      ["event_002_finding_diaphoresis", "finding_recorded", undefined],
      ["event_001_ecg_order_completed", "order_status_changed", "completed"],
      ["event_003_checklist_airway", "checklist_item_updated", "completed"],
      ["event_004_rubric_acs", "rubric_progress_updated", "met"],
      ["event_005_case_escalation", "case_status_changed", "escalated"],
      ["event_006_clinical_action", "clinical_action_recorded", "observed"],
    ]);
    expect(new Set(projections.map((event) => event.eventKind))).toEqual(new Set<DurableClinicalEventKind>([
      "clinical_action_recorded",
      "order_status_changed",
      "finding_recorded",
      "checklist_item_updated",
      "rubric_progress_updated",
      "case_status_changed",
    ]));
    expect(projections.filter((event) => event.privatePayloadRedacted).map((event) => event.clinicalEventId)).toEqual([
      "event_001_ecg_order_requested",
      "event_001_ecg_order_completed",
    ]);

    const completedOrderProjection = projections.find((event) => event.clinicalEventId === "event_001_ecg_order_completed");
    if (!completedOrderProjection) {
      throw new Error("Expected completed order clinical event for projection");
    }
    expect(completedOrderProjection).toMatchObject({
      clinicalEventId: "event_001_ecg_order_completed",
      stationRunId,
      eventKind: "order_status_changed",
      payload: {
        orderId: "order_1_ecg_request",
        requestedOrder: "12-lead ECG",
        resultSummary: "ST elevation present.",
        nested: {
          displayHint: "show ECG result after completion",
        },
      },
      provenanceRefs: [
        "trace:station_run_durable_clinical_event_001:180",
        "review:cardiology:ecg-overread",
      ],
      privatePayloadRedacted: true,
      durableStore: "database_source_of_truth",
    });
    expect(JSON.stringify(completedOrderProjection)).not.toContain("Recent cocaine use");
    expect(JSON.stringify(completedOrderProjection)).not.toContain("serverOnlyNotes");
    expect(JSON.stringify(completedOrderProjection)).not.toContain("hiddenFactRefs");
    expect(JSON.stringify(completedOrderProjection)).not.toContain("hiddenClinicalTruth");
    expect(JSON.stringify(projections)).not.toContain("Recent cocaine use");
    expect(JSON.stringify(projections)).not.toContain("hiddenFactRefs");
    expect(JSON.stringify(projections)).not.toContain("hiddenClinicalTruth");
  });

  it("rejects non-database durable-store posture for clinical events in review projection", () => {
    const stationRunId = "station_run_durable_clinical_event_store_posture_001";
    const invalidRecord = {
      ...clinicalEvent({
        clinicalEventId: "event_invalid_store_posture_001",
        stationRunId,
        atSecond: 260,
        eventKind: "clinical_action_recorded",
        label: "Invalid cache-backed clinical event",
      }),
      durableStore: "redis_redka_ephemeral_cache" as never,
    };

    expect(() => projectDurableClinicalEventForReview(invalidRecord))
      .toThrow("durable clinical-event records must use durableStore database_source_of_truth");
  });

  it("creates design-only WebSocket snapshot messages without leaking private actor memory", () => {
    const session = createMultiActorClinicalSession({
      scenario: edChestPainScenario,
      stationRunId: "station_run_websocket_design_001",
    });

    const message = createSessionStateSnapshotMessage(session, {
      messageId: "ws_msg_001_snapshot",
      sequence: 1,
      atSecond: 0,
      sentAt: "2026-05-05T23:30:00.000Z",
    });

    expect(message).toMatchObject({
      type: "session.snapshot",
      direction: "server_to_client",
      transport: "websocket_design_contract",
      schemaVersion: 1,
      stationRunId: "station_run_websocket_design_001",
      evidence: {
        runtimeSyncImplemented: false,
        readyForProductionAdoption: false,
        notEvidenceFor: [
          "apps_api_websocket_route",
          "production_realtime_state_sync",
          "redis_redka_adapter",
          "quest_network_performance",
          "clinical_assessment_validity",
        ],
      },
    });
    expect(message.actors.map((actor) => [actor.actorId, actor.role, actor.conversationTurn])).toEqual([
      ["patient_robert_hayes_v1", "patient", 0],
      ["spouse_anna_hayes_v1", "family", 0],
      ["nurse_maria_alvarez_v1", "nurse", 0],
    ]);
    expect(JSON.stringify(message)).not.toContain("Recent cocaine use");
    expect(JSON.stringify(message)).not.toContain("Repeat blood pressure is falling");
    expect(message.spatial.actorTransforms['patient_robert_hayes_v1']?.position).toEqual({ x: 0, y: 0, z: -1.15 });
  });

  it("models route, routed, clinical-event, and spatial messages as design-only deltas", () => {
    let session = createMultiActorClinicalSession({
      scenario: edChestPainScenario,
      stationRunId: "station_run_websocket_design_002",
    });
    const routeMessage = createActorInteractionRouteMessage({
      messageId: "ws_msg_002_route",
      sequence: 2,
      stationRunId: session.stationRunId,
      atSecond: 142,
      sentAt: "2026-05-05T23:31:00.000Z",
      learnerUtterance: "Nurse, please repeat the blood pressure and start the ECG.",
      traceContextTags: ["vitals_review", "ecg_request"],
      source: {
        kind: "voice_transcript",
        streamId: "voice_stream_ws_design_001",
        transcriptSegmentId: "segment_001_final",
        finalTranscriptText: "Nurse, please repeat the blood pressure and start the ECG.",
        provider: "local_fastapi_transport_echo",
        provenanceRefs: ["trace:voice_stream_ws_design_001:segment_001_final"],
      },
    });
    const routed = routeActorInteraction(session, routeMessage.payload);
    session = routed.updatedSession;
    const routedMessage = createActorInteractionRoutedMessage(session, {
      messageId: "ws_msg_003_routed",
      sequence: 3,
      atSecond: 142,
      sentAt: "2026-05-05T23:31:01.000Z",
      routedActorId: routed.routedActorId,
      routingReason: routed.routingReason,
      traceContextTags: ["vitals_review", "ecg_request"],
    });
    const nurseTransform = session.spatialState.actorTransforms['nurse_maria_alvarez_v1'];
    if (!nurseTransform) {
      throw new Error("Expected nurse_maria_alvarez_v1 transform to exist before creating spatial actor transform message.");
    }
    const transformMessage = createSpatialActorTransformMessage(nurseTransform, {
      messageId: "ws_msg_004_transform",
      sequence: 4,
      stationRunId: session.stationRunId,
      sentAt: "2026-05-05T23:31:02.000Z",
      direction: "server_to_client",
    });
    const clinicalMessage = createSessionStateClinicalEventMessage(clinicalEvent({
      clinicalEventId: "event_ws_design_001",
      stationRunId: session.stationRunId,
      actorId: "nurse_maria_alvarez_v1",
      atSecond: 180,
      eventKind: "order_status_changed",
      traceTag: "ecg_request",
      label: "12-lead ECG",
      status: "completed",
      payload: {
        public: {
          orderId: "order_1_ecg_request",
          resultSummary: "ST elevation present.",
          hiddenFactRefs: ["fact:patient_robert_hayes_v1:1"],
        },
        private: {
          hiddenFactRefs: ["fact:patient_robert_hayes_v1:1"],
          serverOnlyNotes: ["Recent cocaine use remains hidden until elicited."],
        },
      },
    }), {
      messageId: "ws_msg_005_clinical_event",
      sequence: 5,
      sentAt: "2026-05-05T23:31:03.000Z",
    });

    expect(routeMessage).toMatchObject({
      type: "actor.interaction.route",
      direction: "client_to_server",
      transport: "websocket_design_contract",
      payload: {
        source: {
          kind: "voice_transcript",
          rawAudioStored: false,
        },
      },
    });
    expect(routedMessage).toMatchObject({
      type: "actor.interaction.routed",
      direction: "server_to_client",
      routedActorId: "nurse_maria_alvarez_v1",
      conversationTurn: 1,
    });
    expect(transformMessage).toMatchObject({
      type: "spatial.actor.transform",
      direction: "server_to_client",
      actorId: "nurse_maria_alvarez_v1",
      transform: {
        interactionState: "addressed",
        lastUpdatedAtSecond: 142,
      },
    });
    expect(clinicalMessage).toMatchObject({
      type: "clinical.event.appended",
      direction: "server_to_client",
      event: {
        clinicalEventId: "event_ws_design_001",
        privatePayloadRedacted: true,
        payload: {
          orderId: "order_1_ecg_request",
          resultSummary: "ST elevation present.",
        },
      },
    });
    expect(JSON.stringify(clinicalMessage)).not.toContain("Recent cocaine use");
    expect(JSON.stringify(clinicalMessage)).not.toContain("hiddenFactRefs");
  });

  it("documents WebSocket message design posture without runtime adoption claims", () => {
    const design = evaluateSessionStateWebSocketMessageDesign();

    expect(design).toMatchObject({
      generatedAt: "2026-05-05",
      approvedProposal: "proposals/approved/proposal-multi-actor-runtime-promotion.md",
      transportPosture: "websocket_design_contract_only",
      runtimeImplemented: false,
      apiWiringIncluded: false,
      redisRedkaIncluded: false,
      databasePersistenceIncluded: false,
    });
    expect(design.messageFamilies).toEqual([
      "session.snapshot.request",
      "session.snapshot",
      "actor.interaction.route",
      "actor.interaction.routed",
      "clinical.event.appended",
      "spatial.actor.transform",
      "session.resync.required",
    ]);
    expect(design.notEvidenceFor).toEqual([
      "apps_api_websocket_route",
      "production_realtime_state_sync",
      "redis_redka_adapter",
      "quest_network_performance",
      "clinical_assessment_validity",
    ]);
  });

});

it("rejects durable clinical events with blank identity fields before review projection", () => {
  const stationRunId = "station_run_durable_clinical_event_identity_001";
  const validEvent = clinicalEvent({
    clinicalEventId: "event_identity_guard_001",
    stationRunId,
    atSecond: 1,
    eventKind: "clinical_action_recorded",
    label: "Identity guard action",
  });

  expect(() => projectDurableClinicalEventForReview({ ...validEvent, clinicalEventId: " " }))
    .toThrow("durable clinical-event records require nonblank clinicalEventId");
  expect(() => projectDurableClinicalEventForReview({ ...validEvent, stationRunId: " " }))
    .toThrow("durable clinical-event records require nonblank stationRunId");
  expect(() => projectDurableClinicalEventForReview({ ...validEvent, label: " " }))
    .toThrow("durable clinical-event records require nonblank label");
  expect(() => projectDurableClinicalEventForReview({ ...validEvent, atSecond: Number.NaN }))
    .toThrow("durable clinical-event records require a nonnegative finite atSecond");
  expect(() => projectDurableClinicalEventForReview({ ...validEvent, traceTag: " " }))
    .toThrow("durable clinical-event records require nonblank traceTag");
});

it("rejects durable clinical events whose trace provenance refs point at another station run", () => {
  const stationRunId = "station_run_durable_clinical_event_provenance_001";
  const validEvent = clinicalEvent({
    clinicalEventId: "event_provenance_guard_001",
    stationRunId,
    atSecond: 1,
    eventKind: "clinical_action_recorded",
    label: "Provenance guard action",
    provenanceRefs: [
      `trace:${stationRunId}:1`,
      "review:faculty:manual-overread",
    ],
  });
  const invalidEvent = {
    ...validEvent,
    clinicalEventId: "event_provenance_guard_cross_run",
    provenanceRefs: [
      "trace:station_run_other:1",
      "review:faculty:manual-overread",
    ],
  };

  expect(() => projectDurableClinicalEventForReview(validEvent)).not.toThrow();
  expect(() => projectDurableClinicalEventForReview(invalidEvent))
    .toThrow("durable clinical-event provenanceRefs trace ref trace:station_run_other:1 must match stationRunId station_run_durable_clinical_event_provenance_001");
});

it("rejects durable clinical events with malformed trace provenance refs", () => {
  const stationRunId = "station_run_durable_clinical_event_malformed_provenance_001";
  const invalidEvent = clinicalEvent({
    clinicalEventId: "event_malformed_provenance_guard_001",
    stationRunId,
    atSecond: 1,
    eventKind: "clinical_action_recorded",
    label: "Malformed provenance guard action",
    provenanceRefs: [`trace:${stationRunId}`],
  });

  expect(() => projectDurableClinicalEventForReview(invalidEvent))
    .toThrow(`durable clinical-event provenanceRefs trace ref trace:${stationRunId} must include stationRunId and sequence`);
});

function clinicalEvent(input: {
  clinicalEventId: string;
  stationRunId: string;
  atSecond: number;
  eventKind: DurableClinicalEventKind;
  label: string;
  actorId?: string;
  traceTag?: string;
  status?: string;
  payload?: DurableClinicalEventRecord["payload"];
  provenanceRefs?: string[];
}): DurableClinicalEventRecord {
  return {
    clinicalEventId: input.clinicalEventId,
    stationRunId: input.stationRunId,
    atSecond: input.atSecond,
    eventKind: input.eventKind,
    label: input.label,
    payload: input.payload ?? { public: {} },
    provenanceRefs: input.provenanceRefs ?? [`trace:${input.stationRunId}:${input.atSecond}`],
    durableStore: "database_source_of_truth",
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.traceTag ? { traceTag: input.traceTag } : {}),
    ...(input.status ? { status: input.status } : {}),
  };
}

