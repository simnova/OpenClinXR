import { Alert, Tag, Typography } from "antd";
import { type ReactElement, useEffect, useRef, useState } from "react";

/** When each exam step reached the server, beside the time the learner's browser reported. */

const STEP_LABELS: Record<string, string> = {
  "encounter.started": "Encounter started",
  "encounter.ended": "Encounter ended",
  "note.started": "Note started",
  "note.submitted": "Note submitted",
  "station.advanced": "Moved on",
};

type StepTime = {
  stationOrder: number;
  scenarioId: string;
  eventType: string;
  reportedFormSecond: number;
  serverFormSecond: number | null;
  lateBySeconds: number;
};

type StepTimesState =
  | { status: "loading" }
  | { status: "unrecorded" }
  | { status: "error"; message: string }
  | { status: "ready"; steps: StepTime[] };

function isStepTime(value: unknown): value is StepTime {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const step = value as Record<string, unknown>;
  return typeof step["stationOrder"] === "number"
    && typeof step["scenarioId"] === "string"
    && typeof step["eventType"] === "string"
    && typeof step["reportedFormSecond"] === "number"
    && (step["serverFormSecond"] === null || typeof step["serverFormSecond"] === "number")
    && typeof step["lateBySeconds"] === "number";
}

type LoadStepTimes = (input: { examRunId: string }) => Promise<unknown>;

function readStepTimes(value: unknown): StepTimesState {
  return Array.isArray(value) && value.every(isStepTime)
    ? { status: "ready", steps: value }
    : { status: "error", message: "The server sent step times in an unknown form." };
}

function readFailure(error: unknown): StepTimesState {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("assembled_exam_run_not_found") ? { status: "unrecorded" } : { status: "error", message };
}

function clockText(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

export function ExamStepTimes({ examRunId, load }: { examRunId: string; load: LoadStepTimes }): ReactElement {
  const [state, setState] = useState<StepTimesState>({ status: "loading" });

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    void loadRef.current({ examRunId }).then(readStepTimes).catch(readFailure).then((next) => {
      if (active) {
        setState(next);
      }
    });
    return () => {
      active = false;
    };
  }, [examRunId]);

  return (
    <section aria-label="Exam step times">
      <Typography.Text strong>Step times by the server's clock</Typography.Text>
      <Typography.Paragraph type="secondary">
        Late means the step reached the server after its time was up. A slow connection can also cause it. Nothing was
        cut off or marked down because of it.
      </Typography.Paragraph>
      {state.status === "error" ? (
        <Alert type="warning" title="Step times unavailable" description={state.message} showIcon />
      ) : null}
      {state.status === "unrecorded" ? (
        <Typography.Text type="secondary">The server has no time record for this exam run.</Typography.Text>
      ) : null}
      {state.status === "ready" && state.steps.length === 0 ? (
        <Typography.Text type="secondary">No step has reached the server yet.</Typography.Text>
      ) : null}
      {state.status === "ready" && state.steps.length > 0 ? (
        <ol className="compact-list" aria-label="Step times">
          {state.steps.map((step) => (
            <li key={`${step.stationOrder}:${step.eventType}`}>
              <Typography.Text>
                {`Station ${step.stationOrder}, ${step.scenarioId}: ${STEP_LABELS[step.eventType] ?? step.eventType}`}
              </Typography.Text>{" "}
              <span>
                <Typography.Text type="secondary">
                  {step.serverFormSecond === null
                    ? `app ${clockText(step.reportedFormSecond)}, server time not recorded`
                    : `server ${clockText(step.serverFormSecond)}, app ${clockText(step.reportedFormSecond)}`}
                </Typography.Text>{" "}
                {step.lateBySeconds > 0 ? <Tag color="orange">{`${clockText(step.lateBySeconds)} late`}</Tag> : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
