import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { assembledExamReviewNotEvidenceFor, buildAssembledExamReviewPacket } from "@openclinxr/review-workflow";
import { afterEach, describe, expect, it } from "vitest";
import { FacultyAdjudicationWorkspace } from "@ui-route-admin-lib/faculty-adjudication";

describe("FacultyAdjudicationWorkspace", () => {
  afterEach(() => {
    cleanup();
  });

  it("stays idle until an exam run id is supplied and maps packet stations into the known-good replay projection", async () => {
    render(<FacultyAdjudicationWorkspace />);
    const workspace = screen.getByLabelText("Faculty adjudication workspace");
    expect(workspace).toHaveTextContent("Assembled exam run required");
    expect(screen.queryByLabelText("Assembled exam replay timeline")).not.toBeInTheDocument();

    const packet = buildAssembledExamReviewPacket({
      examRunId: "exam_run_map_001",
      stations: [
        {
          stationRunId: "run_map_001",
          scenarioId: "ed_chest_pain_priority_v1",
          stationOrder: 1,
          requiredTraceTags: [],
          traceEvents: [{ stationRunId: "run_map_001", sequence: 0, eventType: "station.started", source: "system", atSecond: 0 }],
          phaseTransitions: [],
          facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
        },
      ],
    });
    // The projection is observed through the rendered workspace: the loaded
    // packet renders its timeline with the gate/not-evidence posture intact.
    cleanup();
    render(<FacultyAdjudicationWorkspace examRunId="exam_run_map_001" loadPacket={async () => packet} />);
    const loaded = await screen.findByLabelText("Faculty adjudication workspace");
    expect(await within(loaded).findByLabelText("Assembled exam replay timeline")).toBeInTheDocument();
    expect(loaded).toHaveTextContent("examEquivalenceGate false");
    expect(loaded).toHaveTextContent("Station 1: ed_chest_pain_priority_v1");
    expect(loaded).toHaveTextContent(`not evidence for ${assembledExamReviewNotEvidenceFor.join(", ")}`);
    expect(loaded).toHaveTextContent("run_map_001");
  });
});
