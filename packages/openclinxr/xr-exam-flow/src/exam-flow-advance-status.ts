import type { OpenClinXrExamFlowEvidence } from "./types.js";

type TextSink = { textContent: string | null };
type AdvanceEvidence = Pick<OpenClinXrExamFlowEvidence, "canAdvanceToNextEncounter" | "fallbackLabel" | "lastAdvanceReason">;
type RemoteSyncResult =
  | { ok: true }
  | { ok: false; step: string; errorMessage: string };

export function createExamFlowAdvanceStatus(): {
  handleRemoteSyncResult: (result: RemoteSyncResult, sink: TextSink, refresh: () => void) => void;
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
      remoteSyncWarning = `Your last step is not saved on the server yet (${result.step}): ${result.errorMessage}`;
      sink.textContent = remoteSyncWarning;
    },
    write(sink, evidence, nextScenarioId): void {
      sink.textContent = remoteSyncWarning ?? (evidence.canAdvanceToNextEncounter
        ? `ready for ${nextScenarioId ?? "completion"}`
        : [evidence.fallbackLabel, evidence.lastAdvanceReason ?? "complete encounter, then submit a non-empty patient note"].filter(Boolean).join(" — "));
    },
  };
}
