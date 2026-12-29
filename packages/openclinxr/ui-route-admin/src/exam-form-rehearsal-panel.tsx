import { useState, type ReactElement } from "react";
import { Alert, Button, List, Space, Typography } from "antd";
import type { ExamStationRunQueue } from "@ui-route-admin-lib/review-promotion";

type RehearsalStation = {
  scenarioId: string;
  stationOrder: number;
  phaseTransitions?: Array<{ eventType: string }>;
};

type RehearsalState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; stations: RehearsalStation[] }
  | { status: "error"; message: string };

/**
 * "Rehearse" for the /exam-forms page: dry-runs the station queue through
 * POST /exam-forms/rehearsal and lists each station's planned phase
 * transitions, or the refusal (unknown/blocked case). A rehearsal creates
 * no learner session and is not an exam result.
 */
export function ExamFormRehearsalPanel({
  stationRunQueue,
}: {
  stationRunQueue: ExamStationRunQueue;
}): ReactElement {
  const [state, setState] = useState<RehearsalState>({ status: "idle" });
  const scenarioIds = stationRunQueue.stationQueue.flatMap((station) =>
    station.scenarioId ? [station.scenarioId] : []
  );

  const rehearse = async () => {
    setState({ status: "running" });
    try {
      const response = await fetch("/exam-forms/rehearsal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scenarioIds }),
      });
      const body = (await response.json()) as {
        stations?: RehearsalStation[];
        error?: string;
        reason?: string;
        scenarioId?: string;
      };
      if (!response.ok) {
        setState({
          status: "error",
          message: body.scenarioId
            ? `${body.error ?? "rehearsal_failed"}: ${body.scenarioId}`
            : (body.reason ?? body.error ?? `HTTP ${response.status}`),
        });
        return;
      }
      setState({ status: "done", stations: body.stations ?? [] });
    } catch (error) {
      setState({ status: "error", message: error instanceof Error ? error.message : "rehearsal_failed" });
    }
  };

  return (
    <section aria-labelledby="exam-form-rehearsal-title">
      <Space wrap>
        <Typography.Title id="exam-form-rehearsal-title" level={4}>
          Exam rehearsal
        </Typography.Title>
        <Button loading={state.status === "running"} disabled={scenarioIds.length === 0} onClick={() => void rehearse()}>
          Rehearse
        </Button>
      </Space>
      <Typography.Paragraph type="secondary">
        Dry run only: sequences the stations and plans their phase transitions. No learner session is created and
        this is not an exam result.
      </Typography.Paragraph>
      {state.status === "error" ? <Alert type="error" title="Rehearsal refused" description={state.message} showIcon /> : null}
      {state.status === "done" ? (
        <List
          dataSource={state.stations}
          renderItem={(station) => (
            <List.Item>
              <Typography.Text>
                {station.stationOrder}. {station.scenarioId} —{" "}
                {(station.phaseTransitions ?? []).map((event) => event.eventType).join(" → ")}
              </Typography.Text>
            </List.Item>
          )}
        />
      ) : null}
    </section>
  );
}
