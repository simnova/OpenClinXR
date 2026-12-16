import type { OpenClinXrExamFlowEvidence } from "@openclinxr/xr-exam-flow";
import type { RemoteAssembledPhaseSyncResult } from "@openclinxr/xr-station";

type TextSink = { textContent: string | null };
type AdvanceEvidence = Pick<OpenClinXrExamFlowEvidence, "canAdvanceToNextEncounter" | "fallbackLabel" | "lastAdvanceReason">;

export function createExamFlowAdvanceStatus(): {
  handleRemoteSyncResult: (result: RemoteAssembledPhaseSyncResult, sink: TextSink, refresh: () => void) => void;
  write: (sink: TextSink, evidence: AdvanceEvidence, nextScenarioId: string | null) => void;
} {
  let remoteSyncWarning: string | null = null;

  return {
    handleRemoteSyncResult(result, sink, refresh): void {
      if (result.ok) {
        remoteSyncWarning = null;
        refresh();
        return;
      }
      remoteSyncWarning = `Remote sync failed at ${result.step}: ${result.errorMessage}`;
      sink.textContent = remoteSyncWarning;
    },
    write(sink, evidence, nextScenarioId): void {
      sink.textContent = remoteSyncWarning ?? (evidence.canAdvanceToNextEncounter
        ? `ready for ${nextScenarioId ?? "completion"}`
        : [evidence.fallbackLabel, evidence.lastAdvanceReason ?? "complete encounter, then submit a non-empty patient note"].filter(Boolean).join(" — "));
    },
  };
}
