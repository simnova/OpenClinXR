import { Button, Input, Tag, Typography } from "antd";
import { useEffect, useState, type ReactElement } from "react";
import type {
  AdminCounterfactualCheckpoint,
  AdminCounterfactualDebrief,
  AdminCounterfactualSaveResponse,
  AdminReviewPacketReplay,
  SaveCounterfactualAlternativeInput,
} from "./admin-review-types.js";

type ReviewPacket = NonNullable<AdminReviewPacketReplay["reviewPacket"]>;

export type CounterfactualDebriefPanelProps = {
  packet: ReviewPacket;
  stationRunId: string;
  reviewerId?: string;
  checkpoints?: readonly AdminCounterfactualCheckpoint[];
  saveCounterfactualAlternative?: (input: SaveCounterfactualAlternativeInput) => Promise<AdminCounterfactualSaveResponse>;
  loadCounterfactualAlternatives?: (input: { stationRunId: string }) => Promise<AdminCounterfactualDebrief>;
  onCheckpointsChange?: (checkpoints: readonly AdminCounterfactualCheckpoint[]) => void;
};

type SaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "saved"; message: string }
  | { status: "error"; message: string };

/**
 * Faculty "what if" beside a recorded attempt: the learner's actual event
 * next to a faculty-written hypothetical alternative. Saving never changes
 * the attempt, its trace, or any score, and no model is run.
 * Learner-facing display is out of scope and not included here.
 */
export function CounterfactualDebriefPanel({
  packet,
  stationRunId,
  reviewerId,
  checkpoints,
  saveCounterfactualAlternative,
  loadCounterfactualAlternatives,
  onCheckpointsChange,
}: CounterfactualDebriefPanelProps): ReactElement {
  const [visible, setVisible] = useState<readonly AdminCounterfactualCheckpoint[]>(checkpoints ?? []);
  const [selectedSequence, setSelectedSequence] = useState<number | null>(packet.timeline[0]?.sequence ?? null);
  const [alternativeLabel, setAlternativeLabel] = useState("");
  const [consequence, setConsequence] = useState("");
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });

  useEffect(() => {
    setVisible(checkpoints ?? []);
  }, [checkpoints]);

  useEffect(() => {
    setSelectedSequence(packet.timeline[0]?.sequence ?? null);
    setSaveState({ status: "idle" });
    // Packet identity changes when a different replay is loaded.
  }, [stationRunId, packet]);

  const authorId = reviewerId?.trim() ? reviewerId : packet.facultyScoreDraft.reviewerId;

  const applyList = (next: readonly AdminCounterfactualCheckpoint[]) => {
    setVisible(next);
    onCheckpointsChange?.(next);
  };

  const reload = async () => {
    if (!loadCounterfactualAlternatives) return;
    const debrief = await loadCounterfactualAlternatives({ stationRunId });
    applyList(debrief.checkpoints);
  };

  const save = async () => {
    if (!saveCounterfactualAlternative) {
      setSaveState({ status: "error", message: "Saving a what-if alternative is not wired in this client." });
      return;
    }
    if (selectedSequence === null || alternativeLabel.trim().length === 0 || consequence.trim().length === 0) {
      setSaveState({ status: "error", message: "Pick a replay event and write the alternative and its expected consequence." });
      return;
    }
    setSaveState({ status: "saving" });
    try {
      const saved = await saveCounterfactualAlternative({
        stationRunId,
        sourceEventSequence: selectedSequence,
        toBranchId: alternativeLabel.trim(),
        hypotheticalConsequence: consequence.trim(),
        authorId,
        status: "active",
      });
      if (loadCounterfactualAlternatives) {
        await reload();
      } else if (saved.checkpoint) {
        applyList([
          ...visible.filter((item) => item.alternative.alternativeId !== saved.checkpoint?.alternative.alternativeId),
          saved.checkpoint,
        ]);
      }
      setConsequence("");
      setSaveState({ status: "saved", message: `What-if alternative saved (version ${saved.record.version}) by ${saved.record.authorId}.` });
    } catch (error) {
      setSaveState({ status: "error", message: error instanceof Error ? error.message : "Unknown what-if save error" });
    }
  };

  const withdraw = async (checkpoint: AdminCounterfactualCheckpoint) => {
    if (!saveCounterfactualAlternative) {
      setSaveState({ status: "error", message: "Withdrawing a what-if alternative is not wired in this client." });
      return;
    }
    setSaveState({ status: "saving" });
    try {
      await saveCounterfactualAlternative({
        stationRunId,
        alternativeId: checkpoint.alternative.alternativeId,
        authorId,
        status: "withdrawn",
      });
      if (loadCounterfactualAlternatives) {
        await reload();
      } else {
        applyList(visible.filter((item) => item.alternative.alternativeId !== checkpoint.alternative.alternativeId));
      }
      setSaveState({ status: "saved", message: "What-if alternative withdrawn; it is hidden from this replay." });
    } catch (error) {
      setSaveState({ status: "error", message: error instanceof Error ? error.message : "Unknown what-if withdraw error" });
    }
  };

  const selectedEntry = packet.timeline.find((entry) => entry.sequence === selectedSequence) ?? null;

  return (
    <section className="workbench-panel" aria-label="Faculty counterfactual what-if">
      <div className="workbench-title-row">
        <div>
          <Typography.Text className="eyebrow">Hypothetical alternative beside the recorded attempt</Typography.Text>
          <Typography.Title level={4}>What if — faculty alternative</Typography.Title>
        </div>
        <Tag color="gold">Hypothetical</Tag>
      </div>
      <Typography.Paragraph type="secondary">
        Shown only here on the faculty review page, beside what the learner actually did. Saving one never
        changes the attempt, its trace, or any score, and no model is run. Learner-facing display is not included.
      </Typography.Paragraph>

      {visible.length === 0 ? (
        <Typography.Text type="secondary">No what-if alternative saved for this attempt yet.</Typography.Text>
      ) : (
        visible.map((checkpoint) => (
          <div
            key={checkpoint.alternative.alternativeId}
            className="review-replay-grid"
            aria-label={`What-if beside event ${checkpoint.actualPath.sourceEventTag || checkpoint.actualPath.sourceEventType}`}
          >
            <div>
              <Typography.Text strong>What the learner did</Typography.Text>
              <Typography.Paragraph>
                {`${checkpoint.actualPath.sourceEventType} · ${checkpoint.actualPath.sourceEventTag || "(no tag)"} at ${checkpoint.actualPath.sourceEventAtFormSecond}s`}
              </Typography.Paragraph>
              <Typography.Text type="secondary">
                {`Before: ${checkpoint.actualPath.eventsBefore.map((event) => event.tag || event.eventType).join(", ") || "none"} · After: ${checkpoint.actualPath.eventsAfter.map((event) => event.tag || event.eventType).join(", ") || "none"}`}
              </Typography.Text>
            </div>
            <div>
              <Typography.Text strong>Hypothetical alternative</Typography.Text>{" "}
              <Tag color="gold">Hypothetical</Tag>
              <Typography.Paragraph>{checkpoint.alternative.toBranchId}</Typography.Paragraph>
              <Typography.Paragraph>{checkpoint.alternative.hypotheticalConsequence}</Typography.Paragraph>
              <Typography.Text type="secondary">
                {`by ${checkpoint.alternative.authorId} · ${checkpoint.alternative.reviewedAt}`}
              </Typography.Text>{" "}
              <Button
                aria-label={`Withdraw what-if alternative ${checkpoint.alternative.alternativeId}`}
                onClick={() => void withdraw(checkpoint)}
                disabled={saveState.status === "saving" || !saveCounterfactualAlternative}
              >
                Withdraw
              </Button>
            </div>
          </div>
        ))
      )}

      <label className="field-label" htmlFor="counterfactual-source-event">
        <Typography.Text strong>Replay event</Typography.Text>
        <select
          id="counterfactual-source-event"
          aria-label="Source event in replay"
          value={selectedSequence ?? ""}
          onChange={(event) => setSelectedSequence(Number(event.target.value))}
        >
          {packet.timeline.map((entry) => (
            <option key={`${entry.sequence}:${entry.eventType}`} value={entry.sequence}>
              {`${entry.sequence}: ${entry.tag ?? entry.eventType} at ${entry.atSecond}s — ${entry.summary}`}
            </option>
          ))}
        </select>
      </label>
      {selectedEntry ? (
        <Typography.Text type="secondary">
          {`Actual: ${selectedEntry.eventType}${selectedEntry.tag ? ` / ${selectedEntry.tag}` : ""} at ${selectedEntry.atSecond}s — ${selectedEntry.summary}`}
        </Typography.Text>
      ) : null}
      <label className="field-label" htmlFor="counterfactual-branch">
        <Typography.Text strong>Alternative branch or action</Typography.Text>
        <Input
          aria-label="Alternative branch or action"
          id="counterfactual-branch"
          name="counterfactualBranch"
          value={alternativeLabel}
          onChange={(event) => setAlternativeLabel(event.target.value)}
        />
      </label>
      <label className="field-label" htmlFor="counterfactual-consequence">
        <Typography.Text strong>Expected consequence (hypothetical)</Typography.Text>
        <Input.TextArea
          aria-label="Expected consequence if the learner had done that"
          id="counterfactual-consequence"
          name="counterfactualConsequence"
          rows={3}
          value={consequence}
          onChange={(event) => setConsequence(event.target.value)}
        />
      </label>
      <Button
        type="primary"
        loading={saveState.status === "saving"}
        disabled={saveState.status === "saving" || !saveCounterfactualAlternative}
        onClick={() => void save()}
      >
        Save what-if alternative
      </Button>
      {saveState.status === "saved" ? (
        <Typography.Text type="success">{saveState.message}</Typography.Text>
      ) : null}
      {saveState.status === "error" ? (
        <Typography.Text type="danger">{saveState.message}</Typography.Text>
      ) : null}
    </section>
  );
}
