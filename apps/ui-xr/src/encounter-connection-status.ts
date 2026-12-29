/**
 * Station status line for the synced connection's own lifecycle events.
 *
 * xr-sync-client forwards room transitions (drop, reconnect attempt,
 * recovery); this handler feeds them into the session-recovery diagnostics
 * and writes the short line a learner can act on. No timers of its own:
 * the line changes only when the connection reports a transition, and a
 * "connected" with no preceding outage writes nothing.
 */
import {
  createSessionRecoveryDiagnostics,
  type SessionRecoveryDiagnostics,
  type SessionRecoveryDiagnosticsOptions,
} from "@openclinxr/xr-runtime-state";

/** Builds the onConnectionState handler that keeps `el` (the station status strip's connection span) current. */
export function createEncounterConnectionStatusHandler(el: { textContent: string | null }): (state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere") => void {
  const options: SessionRecoveryDiagnosticsOptions = {};
  const diagnostics: SessionRecoveryDiagnostics = createSessionRecoveryDiagnostics(options);
  return (state) => {
    if (state === "signed-in-elsewhere") { el.textContent = "You are signed in on another device."; } else if (state === "disconnected") {
      diagnostics.recordDisconnect("transport");
      el.textContent = "Connection lost";
    } else if (state === "reconnecting") {
      diagnostics.recordAttempt();
      el.textContent = "Trying again";
    } else {
      const wasOutage = diagnostics.getSnapshot().state !== "connected";
      diagnostics.recordRecovered();
      el.textContent = wasOutage ? "Back" : "";
    }
  };
}
