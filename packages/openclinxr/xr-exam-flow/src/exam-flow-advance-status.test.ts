import { describe, expect, it } from "vitest";
import { createExamFlowAdvanceStatus } from "@openclinxr/xr-exam-flow";

describe("exam flow advance status", () => {
  it("shows a remote-sync failure and clears it after a successful sync", () => {
    const status = createExamFlowAdvanceStatus();
    const sink = { textContent: "ready" as string | null };
    const readyEvidence = {
      canAdvanceToNextEncounter: true,
      fallbackLabel: null,
      lastAdvanceReason: null,
    };

    status.handleRemoteSyncResult(
      { ok: false, step: "start_note", errorMessage: "request timed out" },
      sink,
      () => status.write(sink, readyEvidence, "station-2"),
    );
    expect(sink.textContent).toBe("Your last step is not saved on the server yet (start_note): request timed out");

    status.handleRemoteSyncResult(
      { ok: true },
      sink,
      () => status.write(sink, readyEvidence, "station-2"),
    );
    expect(sink.textContent).toBe("ready for station-2");
  });
});
