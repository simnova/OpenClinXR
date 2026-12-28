import type { FacultyReviewPath } from "@openclinxr/review-workflow";
import { Tag, Typography } from "antd";
import type { ReactElement } from "react";
import type { AdminAssembledExamReviewPacket } from "./faculty-adjudication-workspace.js";

type AssembledStation = AdminAssembledExamReviewPacket["stations"][number];

export const ASSEMBLED_DURABLE_SUMMARY_STATUS_UNKNOWN =
  "durable_summary_not_in_assembled_packet" as const;

export type AssembledStationFacultyReviewPath = FacultyReviewPath & {
  durableSummaryStatus: "unknown_not_in_assembled_packet";
  durableSummaryNote: string;
};

export function buildAssembledStationFacultyReviewPath(
  station: AssembledStation,
): AssembledStationFacultyReviewPath {
  const packet = station.reviewPacket;
  const traceEventCount = packet.traceQuality.eventCount;
  const hasReplayEvidence = packet.timeline.length > 0 || traceEventCount > 0;
  const missingBehaviorCount = packet.missingRequiredTraceTags.length;
  const lateBehaviorCount = packet.lateTraceTags.length;
  const safetyFlagLabels = packet.unsafeEvents;
  const safetySignalCount = safetyFlagLabels.length;
  const hasIterationSignals = missingBehaviorCount > 0
    || lateBehaviorCount > 0
    || safetySignalCount > 0;

  const durableSummaryNote =
    "Durable clinical-event summary status is not included in this assembled exam packet. Confirm summary presence and redaction safety in the station replay/readiness view before learner-facing use.";

  const blockers = [
    hasReplayEvidence ? undefined : "review_replay_evidence_missing",
    ...packet.missingRequiredTraceTags.map((traceTag) => `missing_required_behavior:${traceTag}`),
    ...packet.lateTraceTags.map((traceTag) => `late_behavior:${traceTag}`),
    ...safetyFlagLabels.map((label) => `safety_signal:${label}`),
  ].filter((blocker): blocker is string => Boolean(blocker));

  const reasons = [
    hasReplayEvidence
      ? `${packet.timeline.length} replay timeline ${pluralize(packet.timeline.length, "entry")} and ${traceEventCount} trace metadata ${pluralize(traceEventCount, "event")} are available.`
      : "Replay timeline and trace metadata are missing for this station run.",
    durableSummaryNote,
    missingBehaviorCount === 0
      ? "Required behavior coverage has no visible missing trace tags."
      : `${missingBehaviorCount} required ${pluralize(missingBehaviorCount, "behavior")} still needs faculty review.`,
    lateBehaviorCount === 0
      ? "No late required behavior signals are visible."
      : `${lateBehaviorCount} late ${pluralize(lateBehaviorCount, "behavior")} should be reviewed for scenario timing.`,
    safetySignalCount === 0
      ? "No unsafe or safety-labelled replay signals are visible."
      : `${safetySignalCount} safety ${pluralize(safetySignalCount, "signal")} should be resolved before learner-facing use.`,
  ];

  const decision = !hasReplayEvidence
    ? {
        title: "Blocked by missing evidence" as const,
        color: "red" as const,
        guidance:
          "Faculty should not treat this replay as ready for debrief until the missing review-safe evidence is attached. Durable-summary safety is also not verifiable from this assembled packet.",
        reasons,
        blockers,
        nextActions: [
          "Attach review packet replay evidence before faculty debrief.",
          "Confirm durable clinical-event summary presence and redaction safety in the station replay/readiness view.",
          "Keep learner launch and score-use gates blocked until missing evidence is resolved.",
        ],
      }
    : hasIterationSignals
      ? {
          title: "Needs scenario iteration" as const,
          color: "gold" as const,
          guidance:
            "The replay is useful for local faculty review, but visible gaps or safety signals should drive scenario iteration before learner-facing use. Durable-summary safety is not verifiable from this assembled packet.",
          reasons,
          blockers,
          nextActions: [
            missingBehaviorCount > 0
              ? "Review missing required behavior evidence before using this replay for debrief."
              : "Confirm required behavior evidence with the faculty reviewer before debrief.",
            lateBehaviorCount > 0
              ? "Review late behavior timing and decide whether the scenario should be revised."
              : "Keep timeline timing visible for debrief preparation.",
            safetySignalCount > 0
              ? "Resolve safety signals or document scenario-iteration changes before learner-facing use."
              : "Confirm durable clinical-event summary presence and redaction safety in the station replay/readiness view before learner-facing use.",
          ],
        }
      : {
          title: "Ready for faculty debrief" as const,
          color: "green" as const,
          guidance:
            "Replay evidence and visible behavior/safety signals support local debrief preparation. Durable clinical-event summary safety is not included in this assembled packet, so confirm it in the station replay/readiness view before learner-facing use.",
          reasons,
          blockers,
          nextActions: [
            "Use this replay as a local debrief preparation aid while score-use validation remains gated.",
            "Confirm durable clinical-event summary presence and redaction safety in the station replay/readiness view.",
            "Keep faculty notes summary-only and preserve scenario status, score-use, and learner-launch gates for downstream decisions.",
          ],
        };

  const hasPatientNote = packet.traceQuality.hasPatientNote || packet.patientNote != null;
  const actionChecklist = [
    {
      label: "Address missing required behavior evidence",
      status: missingBehaviorCount === 0 ? "complete" : "action needed",
      detail: missingBehaviorCount === 0 ? "All required trace tags are present." : packet.missingRequiredTraceTags.join(", "),
      color: missingBehaviorCount === 0 ? ("green" as const) : ("gold" as const),
    },
    {
      label: "Review safety flags before debrief",
      status: safetySignalCount === 0 ? "clear" : "action needed",
      detail: safetySignalCount === 0 ? "No safety flags are visible in this replay." : safetyFlagLabels.join(", "),
      color: safetySignalCount === 0 ? ("green" as const) : ("red" as const),
    },
    {
      label: "Review late time-critical behaviors",
      status: lateBehaviorCount === 0 ? "on time" : "action needed",
      detail: lateBehaviorCount === 0 ? "No late time-critical behaviors are visible." : packet.lateTraceTags.join(", "),
      color: lateBehaviorCount === 0 ? ("green" as const) : ("orange" as const),
    },
    {
      label: "Use patient note during debrief review",
      status: hasPatientNote ? "available" : "missing",
      detail: packet.patientNote ? `Patient note submitted at ${packet.patientNote.submittedAtSecond}s.` : "No patient note is available for this station run.",
      color: hasPatientNote ? ("green" as const) : ("gold" as const),
    },
    {
      label: "Confirm durable clinical-event summary status",
      status: "unknown in assembled packet",
      detail: durableSummaryNote,
      color: "gold" as const,
    },
  ];

  return {
    decision,
    posture: {
      title: hasIterationSignals || !hasReplayEvidence
        ? "Changes requested draft recommended"
        : "Ready for faculty scoring draft preparation",
      color: hasIterationSignals || !hasReplayEvidence ? "gold" : "green",
      guidance: hasIterationSignals || !hasReplayEvidence
        ? "Use this posture as a local faculty-review aid: address missing behaviors, safety flags, late behaviors, and evidence gaps before marking the station ready for scoring review."
        : "No missing required behaviors, safety flags, or late behaviors are visible in this assembled replay packet; confirm durable-summary status in station replay before learner-facing use.",
      checks: [
        {
          label: "Required behavior coverage",
          status: missingBehaviorCount === 0 ? "complete" : "needs review",
          detail: `${missingBehaviorCount} missing required trace ${pluralize(missingBehaviorCount, "tag")}`,
          color: missingBehaviorCount === 0 ? "green" : "gold",
        },
        {
          label: "Safety flag review",
          status: safetySignalCount === 0 ? "clear" : "needs review",
          detail: `${safetySignalCount} safety ${pluralize(safetySignalCount, "flag")}`,
          color: safetySignalCount === 0 ? "green" : "red",
        },
        {
          label: "Time-critical behavior review",
          status: lateBehaviorCount === 0 ? "on time" : "late behavior present",
          detail: `${lateBehaviorCount} late ${pluralize(lateBehaviorCount, "behavior")}`,
          color: lateBehaviorCount === 0 ? "green" : "orange",
        },
        {
          label: "Patient note evidence",
          status: hasPatientNote ? "available" : "missing",
          detail: hasPatientNote ? "Patient note available for faculty review." : "No patient note is available in this replay packet.",
          color: hasPatientNote ? "green" : "gold",
        },
        {
          label: "Durable clinical-event summary (assembled packet)",
          status: "unknown",
          detail: "Not included in assembled exam packet; confirm in station replay/readiness view.",
          color: "gold",
        },
      ],
    },
    actionChecklist,
    durableSummaryStatus: "unknown_not_in_assembled_packet",
    durableSummaryNote,
  };
}

export function AssembledStationReviewDecision(props: {
  station: AssembledStation;
}): ReactElement {
  const reviewPath = buildAssembledStationFacultyReviewPath(props.station);
  const { decision } = reviewPath;
  const packet = props.station.reviewPacket;

  return (
    <section
      className="workbench-panel"
      aria-label={`Faculty review decision for station ${props.station.identity.stationOrder}`}
    >
      <div className="workbench-title-row">
        <div>
          <Typography.Text className="eyebrow">{`Station ${props.station.identity.stationOrder} review handoff`}</Typography.Text>
          <Typography.Title level={5}>Faculty Review Decision</Typography.Title>
        </div>
        <Tag color={decision.color}>{decision.title}</Tag>
      </div>
      <Typography.Paragraph>{decision.guidance}</Typography.Paragraph>
      <Typography.Paragraph type="secondary">
        This is a local faculty review aid for debrief preparation and scenario iteration; it is not a score-use, clinical-validity, Quest-readiness, or production-readiness claim.
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary">
        Durable clinical-event summary status is not embedded in this assembled exam packet. This decision is based only on assembled-packet evidence (replay timeline, trace metadata counts, required/late/unsafe tags, and note presence). Confirm durable-summary safety in the station replay/readiness view before learner-facing use.
      </Typography.Paragraph>
      <div className="readiness-strip review-replay-strip">
        <Metric label={`${packet.timeline.length} timeline ${pluralize(packet.timeline.length, "entry")}`} detail={`${packet.traceQuality.eventCount} trace metadata events`} />
        <Metric
          label={`${packet.missingRequiredTraceTags.length} missing required ${pluralize(packet.missingRequiredTraceTags.length, "behavior")}`}
          detail={packet.missingRequiredTraceTags.length === 0 ? "coverage complete" : packet.missingRequiredTraceTags.join(", ")}
        />
        <Metric
          label={`${packet.lateTraceTags.length} late ${pluralize(packet.lateTraceTags.length, "behavior")}`}
          detail={packet.lateTraceTags.length === 0 ? "none visible" : packet.lateTraceTags.join(", ")}
        />
        <Metric
          label={`${packet.unsafeEvents.length} unsafe ${pluralize(packet.unsafeEvents.length, "event")}`}
          detail={packet.unsafeEvents.length === 0 ? "none visible" : packet.unsafeEvents.join(", ")}
        />
      </div>
      <Typography.Text strong>Why this posture</Typography.Text>
      <ul className="compact-list" aria-label={`Faculty review reasons station ${props.station.identity.stationOrder}`}>
        {decision.reasons.map((reason) => (
          <li key={reason}>
            <Typography.Text>{reason}</Typography.Text>
          </li>
        ))}
      </ul>
      <Typography.Text strong>Review blocker IDs</Typography.Text>
      <ul className="compact-list" aria-label={`Faculty review blocker IDs station ${props.station.identity.stationOrder}`}>
        {decision.blockers.map((blocker) => (
          <li key={blocker}>
            <Typography.Text>{blocker}</Typography.Text>
          </li>
        ))}
      </ul>
      <Typography.Text strong>Recommended next actions</Typography.Text>
      <ol className="compact-list" aria-label={`Faculty review next actions station ${props.station.identity.stationOrder}`}>
        {decision.nextActions.map((action) => (
          <li key={action}>
            <Typography.Text>{action}</Typography.Text>
          </li>
        ))}
      </ol>
      <Typography.Text strong>Faculty action checklist</Typography.Text>
      <ul className="compact-list" aria-label={`Faculty review action checklist station ${props.station.identity.stationOrder}`}>
        {reviewPath.actionChecklist.map((item) => (
          <li key={item.label}>
            <Typography.Text>{`${item.label}: ${item.status}`}</Typography.Text>
            <Typography.Text type="secondary">{` - ${item.detail}`}</Typography.Text>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Metric(props: { label: string; detail: string }): ReactElement {
  return (
    <div className="readiness-metric">
      <Typography.Text strong>{props.label}</Typography.Text>
      <Typography.Text type="secondary">{props.detail}</Typography.Text>
    </div>
  );
}

function pluralize(count: number, singular: string): string {
  return count === 1 ? singular : `${singular}s`;
}
