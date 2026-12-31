import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FacultyAdjudicationWorkspace } from "@ui-route-admin-lib/faculty-adjudication";

const EXAM = "exam_run_1";

function step(eventType: string, reportedFormSecond: number, serverFormSecond: number | null, lateBySeconds = 0) {
  return { stationOrder: 1, scenarioId: "ed_chest_pain_priority_v1", eventType, reportedFormSecond, serverFormSecond, lateBySeconds };
}

/** The review packet is missing, as it is for every exam taken in the app today. */
async function openWorkspace(answer: unknown) {
  const requested: string[] = [];
  render(
    <FacultyAdjudicationWorkspace
      examRunId={EXAM}
      loadPacket={async () => {
        throw new Error("no packet");
      }}
      loadStepTimes={async ({ examRunId }) => {
        requested.push(examRunId);
        if (answer instanceof Error) throw answer;
        return answer;
      }}
    />,
  );
  return { requested, section: await screen.findByLabelText("Exam step times") };
}

describe("faculty see which steps came late", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the server's time beside the app's, and marks only the late step", async () => {
    const { requested, section } = await openWorkspace([
      step("encounter.started", 60, 60),
      step("encounter.ended", 200, 1060, 100),
      step("note.started", 200, null),
    ]);

    const rows = within(await within(section).findByLabelText("Step times")).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Encounter started server 1:00, app 1:00");
    expect(rows[0]).not.toHaveTextContent("late");
    expect(rows[1]).toHaveTextContent("Encounter ended server 17:40, app 3:20 1:40 late");
    expect(rows[2]).toHaveTextContent("Note started app 3:20, server time not recorded");
    expect(requested).toEqual([EXAM]);
  });

  it("says so when the server has no record of the run, or no steps yet", async () => {
    const missing = await openWorkspace(new Error("GET /exam-runs/x 404 assembled_exam_run_not_found"));
    expect(await within(missing.section).findByText("The server has no time record for this exam run.")).toBeInTheDocument();
    cleanup();
    const empty = await openWorkspace([]);
    expect(await within(empty.section).findByText("No step has reached the server yet.")).toBeInTheDocument();
  });

  it("never shows a failure or an unknown answer as an on-time exam", async () => {
    const failed = await openWorkspace(new Error("GET /exam-runs/x 503 unknown_error"));
    expect(await within(failed.section).findByText(/503/)).toBeInTheDocument();
    cleanup();
    const unknown = await openWorkspace([{ eventType: "encounter.ended" }]);
    expect(await within(unknown.section).findByText("The server sent step times in an unknown form.")).toBeInTheDocument();
  });
});
