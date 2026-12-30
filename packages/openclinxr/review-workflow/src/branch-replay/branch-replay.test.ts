import { describe, expect, it } from "vitest";
import { facultyBranchReplayFromTraceEvents } from "@openclinxr/review-workflow";
import type { TraceEvent } from "@openclinxr/shared-schemas";

function decision() {
  return {
    seedId: "case-seed-ed-chest-pain-v1",
    scenarioId: "ed_chest_pain_priority_v1",
    stationRunId: "run_ed_001",
    policyVersion: "branch-policy-v1",
    fromBranchId: "stem",
    toBranchId: "acs_workup",
    selectedTransitionId: "t_acs_workup",
    evaluatedPredicates: [
      { transitionId: "t_acs_workup", predicateId: "p_ecg", kind: "tag_admitted", result: true },
      { transitionId: "t_watchful", predicateId: "p_reassurance", kind: "tag_admitted", result: false },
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
    actorCue: {
      cueId: "nurse_alert",
      kind: "actor",
      actorId: "nurse_maria_alvarez_v1",
      payload: { line: "I'll get the ECG." },
    },
    eventPrefixFingerprint: '{"seedId":"case-seed-ed-chest-pain-v1"}',
    claimScope: "deterministic_branch_scheduler",
    notEvidenceFor: ["exam_equivalence", "clinical_validity"],
  };
}

function traceEventWithDecision(value: unknown): TraceEvent {
  return {
    stationRunId: "run_ed_001",
    sequence: 3,
    eventType: "learner.hypothesis",
    occurredAt: "2026-05-04T10:00:00.000Z",
    atSecond: 42,
    source: "learner",
    payload: { branchScheduling: { ok: true, decision: value } },
  };
}

describe("branch replay projections", () => {
  it("exposes withheld alternatives and cues to faculty replay", () => {
    const replays = facultyBranchReplayFromTraceEvents([traceEventWithDecision(decision())]);
    expect(replays).toHaveLength(1);
    const faculty = replays[0]!;
    expect(faculty.selectedTransitionId).toBe("t_acs_workup");
    expect(faculty.withheldAlternatives).toEqual([
      expect.objectContaining({ transitionId: "t_watchful", hiddenFromLearner: true }),
    ]);
    expect(faculty.evaluatedPredicates).toHaveLength(2);
    expect(faculty.environmentCue.cueId).toBe("monitor_on");
    expect(faculty.actorCue.cueId).toBe("nurse_alert");
    expect(faculty.atSecond).toBe(42);
    expect(faculty.sequence).toBe(3);
    expect(faculty.eventType).toBe("learner.hypothesis");
    expect(faculty.tag).toBeUndefined();
    expect(faculty.claimScope).toBe("faculty_branch_replay_not_score_use");
    expect(faculty.notEvidenceFor).toEqual([
      "exam_equivalence",
      "clinical_validity",
      "scoring_validity",
      "assessment_validity",
      "learner_readiness",
      "quest_readiness",
      "production_deployment",
      "adaptive_high_stakes_scoring",
    ]);
  });

  it("skips events without an accepted, well-formed decision for this station run", () => {
    const refused = traceEventWithDecision(decision());
    refused.payload = { branchScheduling: { ok: false, reason: "stale_policy", detail: "policy mismatch" } };
    const malformed = traceEventWithDecision({ ...decision(), toBranchId: 9 });
    const crossStation = traceEventWithDecision({ ...decision(), stationRunId: "run_other_001" });
    const plain: TraceEvent = { ...traceEventWithDecision(decision()), payload: { hypothesis: "ACS" } };

    expect(facultyBranchReplayFromTraceEvents([plain, refused, malformed, crossStation])).toEqual([]);
  });
});
