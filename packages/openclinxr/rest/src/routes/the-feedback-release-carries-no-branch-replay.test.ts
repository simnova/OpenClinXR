import { createHash } from "node:crypto";
import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import type {
  ASSEMBLED_EXAM_PHASE_TRANSITION_TYPES,
  AssembledExamReviewPacket,
  AssembledExamReviewTraceInput,
} from "@openclinxr/review-workflow";
import { describe, expect, it } from "vitest";
import {
  ApiApplication,
  registerAssembledExamDispositionRoutes,
  registerAssembledExamReviewRoutes,
  type RuntimeTraceEvents,
} from "@openclinxr/rest";
import { signAuthToken } from "../../test/test-auth-token.js";

const EXAM_RUN_ID = "exam_run_branch_release_001";
const STATION_RUN_ID = "run_branch_release_001";
const PACKET_PATH = `/exam-runs/${EXAM_RUN_ID}/assembled-review-packet`;
const DISPOSITION_PATH = `/exam-runs/${EXAM_RUN_ID}/assembled-review-disposition`;
const RELEASE_PATH = `/exam-runs/${EXAM_RUN_ID}/feedback-release`;
const LEARNER_ID = "learner_branch_release_001";
const REVIEWER_ID = "faculty_disposition_001";

/** The server's own stored trace for this station: sealing reads branch decisions from here, never from the posted copy. */
function serverTraceEvents(): RuntimeTraceEvents {
  return [
    { stationRunId: STATION_RUN_ID, sequence: 0, eventType: "station.started", source: "system", atSecond: 0, occurredAt: "2026-09-04T10:00:00.000Z", payload: {} },
    {
      stationRunId: STATION_RUN_ID,
      sequence: 7,
      eventType: "learner.order",
      source: "learner",
      tag: "ecg_request",
      atSecond: 480,
      occurredAt: "2026-09-04T10:08:00.000Z",
      payload: {
        branchScheduling: {
          ok: true,
          decision: {
            seedId: "case-seed-ed-chest-pain-v1",
            scenarioId: "ed_chest_pain_priority_v1",
            stationRunId: STATION_RUN_ID,
            policyVersion: "branch-policy-v1",
            fromBranchId: "stem",
            toBranchId: "acs_workup",
            selectedTransitionId: "t_acs_workup",
            evaluatedPredicates: [
              { transitionId: "t_acs_workup", predicateId: "p_ecg", kind: "tag_admitted", result: true },
            ],
            withheldAlternatives: [
              {
                transitionId: "t_watchful",
                toBranchId: "watchful_waiting",
                hiddenFromLearner: true,
                matched: false,
                reason: "predicates_unsatisfied",
              },
            ],
            environmentCue: { cueId: "monitor_on", kind: "environment", payload: { prop: "cardiac_monitor" } },
            actorCue: { cueId: "nurse_alert", kind: "actor", payload: { line: "I'll get the ECG." } },
            eventPrefixFingerprint: '{"seedId":"case-seed-ed-chest-pain-v1"}',
            claimScope: "deterministic_branch_scheduler",
            notEvidenceFor: ["exam_equivalence"],
          },
        },
      },
    },
    { stationRunId: STATION_RUN_ID, sequence: 9, eventType: "note.submitted", source: "learner", tag: "patient_note_submitted", atSecond: 1260, occurredAt: "2026-09-04T10:21:00.000Z", payload: {} },
  ];
}

function compose() {
  return ApiApplication.create()
    .withContext(undefined, {
      loadTraceEvents: (stationRunId) => stationRunId === STATION_RUN_ID ? serverTraceEvents() : undefined,
    })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerAssembledExamReviewRoutes(app, ctx);
      registerAssembledExamDispositionRoutes(app, ctx);
    })
    .build();
}

function authHeader(identity: { subject: string; role: "learner" | "faculty" | "admin"; learnerId?: string }): Record<string, string> {
  return {
    authorization: `Bearer ${signAuthToken({ identity, secret: DEFAULT_DEV_AUTH_SECRET })}`,
  };
}

function durableEventRef(stationRunId: string, sequence: number): string {
  return `durable://station-runs/${stationRunId}/events/${sequence}`;
}

function phaseTransition(input: {
  eventType: (typeof ASSEMBLED_EXAM_PHASE_TRANSITION_TYPES)[number];
  sequence: number;
  atSecond: number;
  phase: "encounter" | "note" | "complete";
  advanceReason?: string;
}): AssembledExamReviewTraceInput {
  return {
    stationRunId: STATION_RUN_ID,
    sequence: input.sequence,
    eventType: input.eventType,
    source: "system",
    atSecond: input.atSecond,
    payload: {
      scenarioId: "ed_chest_pain_priority_v1",
      examRunId: EXAM_RUN_ID,
      stationOrder: 1,
      phase: input.phase,
      formAtSecond: input.atSecond,
      durableEventRef: durableEventRef(STATION_RUN_ID, input.sequence),
      ...(input.advanceReason ? { advanceReason: input.advanceReason } : {}),
    },
  };
}

function canonicalPhaseTransitions(): AssembledExamReviewTraceInput[] {
  return [
    phaseTransition({ eventType: "encounter.started", sequence: 10, atSecond: 60, phase: "encounter" }),
    phaseTransition({ eventType: "encounter.ended", sequence: 11, atSecond: 900, phase: "encounter" }),
    phaseTransition({ eventType: "note.started", sequence: 12, atSecond: 900, phase: "note" }),
    phaseTransition({ eventType: "note.submitted", sequence: 13, atSecond: 1260, phase: "note" }),
    phaseTransition({
      eventType: "station.advanced",
      sequence: 14,
      atSecond: 1260,
      phase: "complete",
      advanceReason: "patient_note_submitted_advancing",
    }),
  ];
}

function packetBody(): string {
  return JSON.stringify({
    examRunId: EXAM_RUN_ID,
    learnerId: LEARNER_ID,
    stations: [
      {
        stationRunId: STATION_RUN_ID,
        scenarioId: "ed_chest_pain_priority_v1",
        stationOrder: 1,
        requiredTraceTags: ["patient_note_submitted"],
        traceEvents: [
          { stationRunId: STATION_RUN_ID, sequence: 0, eventType: "station.started", source: "system", atSecond: 0 },
          {
            stationRunId: STATION_RUN_ID,
            sequence: 7,
            eventType: "learner.order",
            source: "learner",
            tag: "ecg_request",
            atSecond: 480,
            payload: {
              branchScheduling: {
                ok: true,
                decision: {
                  seedId: "case-seed-ed-chest-pain-v1",
                  scenarioId: "ed_chest_pain_priority_v1",
                  stationRunId: STATION_RUN_ID,
                  policyVersion: "branch-policy-v1",
                  fromBranchId: "stem",
                  toBranchId: "acs_workup",
                  selectedTransitionId: "t_acs_workup",
                  evaluatedPredicates: [
                    { transitionId: "t_acs_workup", predicateId: "p_ecg", kind: "tag_admitted", result: true },
                  ],
                  withheldAlternatives: [
                    {
                      transitionId: "t_watchful",
                      toBranchId: "watchful_waiting",
                      hiddenFromLearner: true,
                      matched: false,
                      reason: "predicates_unsatisfied",
                    },
                  ],
                  environmentCue: { cueId: "monitor_on", kind: "environment", payload: { prop: "cardiac_monitor" } },
                  actorCue: { cueId: "nurse_alert", kind: "actor", payload: { line: "I'll get the ECG." } },
                  eventPrefixFingerprint: '{"seedId":"case-seed-ed-chest-pain-v1"}',
                  claimScope: "deterministic_branch_scheduler",
                  notEvidenceFor: ["exam_equivalence"],
                },
              },
            },
          },
          {
            stationRunId: STATION_RUN_ID,
            sequence: 9,
            eventType: "note.submitted",
            source: "learner",
            tag: "patient_note_submitted",
            atSecond: 1260,
          },
        ],
        phaseTransitions: canonicalPhaseTransitions(),
        patientNote: {
          stationRunId: STATION_RUN_ID,
          submittedAtSecond: 1260,
          text: "Local debrief note.",
        },
        blockers: [],
        advanceReason: "patient_note_submitted_advancing",
        facultyScoreDraft: {
          reviewerId: "faculty_001",
          status: "draft",
          comments: "Station review.",
        },
      },
    ],
  });
}

function packetDigest(packet: AssembledExamReviewPacket): string {
  return createHash("sha256").update(JSON.stringify(packet)).digest("hex");
}

const BRANCH_TOKENS = [
  "branchReplays",
  "t_acs_workup",
  "t_watchful",
  "acs_workup",
  "watchful_waiting",
  "acs workup",
  "watchful waiting",
  "I'll get the ECG",
  "cardiac_monitor",
  "monitor_on",
  "nurse_alert",
];

describe("the learner-safe feedback release carries no branch replay", () => {
  it("keeps every branch token out of the learner release and the learner packet read", async () => {
    const composed = compose();
    composed.context.sessionOwners.set(STATION_RUN_ID, LEARNER_ID);

    const created = await composed.app.request(PACKET_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: packetBody(),
    });
    expect(created.status).toBe(201);
    const packet = await (created.json() as Promise<AssembledExamReviewPacket>);
    const facultyPacket = JSON.stringify(packet);
    // Positive control: the faculty packet really carries the branch replay.
    expect(facultyPacket).toContain("branchReplays");
    expect(facultyPacket).toContain("t_acs_workup");
    expect(facultyPacket).toContain("I'll get the ECG");
    const digest = packetDigest(packet);

    const draft = await composed.app.request(DISPOSITION_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        examRunId: EXAM_RUN_ID,
        reviewerId: REVIEWER_ID,
        packetDigest: digest,
        disposition: "hold",
        status: "draft",
        rationale: "Hold for faculty debrief; no score use.",
        attestedAt: "2026-09-04T10:00:00.000Z",
      }),
    });
    expect(draft.status).toBe(201);
    const finalized = await composed.app.request(DISPOSITION_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        examRunId: EXAM_RUN_ID,
        reviewerId: REVIEWER_ID,
        packetDigest: digest,
        disposition: "local_debrief_ready",
        status: "final",
        rationale: "Final local debrief only.",
        attestedAt: "2026-09-04T11:00:00.000Z",
      }),
    });
    expect(finalized.status).toBe(201);

    const released = await composed.app.request(RELEASE_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        examRunId: EXAM_RUN_ID,
        packetDigest: digest,
        releasedBy: REVIEWER_ID,
        releasedAt: "2026-09-11T12:00:00.000Z",
      }),
    });
    expect(released.status).toBe(201);

    const learnerRelease = await composed.app.request(RELEASE_PATH, {
      headers: authHeader({ subject: LEARNER_ID, role: "learner", learnerId: LEARNER_ID }),
    });
    expect(learnerRelease.status).toBe(200);
    const learnerSerialized = JSON.stringify(await learnerRelease.json());
    for (const token of BRANCH_TOKENS) {
      expect(learnerSerialized).not.toContain(token);
    }

    const learnerPacket = await composed.app.request(PACKET_PATH, {
      headers: authHeader({ subject: LEARNER_ID, role: "learner", learnerId: LEARNER_ID }),
    });
    expect(learnerPacket.status).toBe(403);
    const learnerPacketSerialized = JSON.stringify(await learnerPacket.json());
    for (const token of BRANCH_TOKENS) {
      expect(learnerPacketSerialized).not.toContain(token);
    }
  });
});
