import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// C49 RED B: C48 folded `let replayClock = false;` onto the #station-clock line and the replayAnchor / onReplay deps onto the
// long startEncounterSyncFromUrl line, which hid the wiring. Each now sits on a line of its own, and main.ts is no longer than at
// C48 (4766 lines; the ui-xr app ceiling stays frozen). main.ts cannot be imported (it boots the page), so the source is pinned.
// F4 2026-12-25: built-bundle play wiring landed (boot fetch/synthesize, refusal guard, cast/equipment/rig overrides), 4766 -> 4776.
// P1 2026-12-25: F4 wiring moved into xr-scene's builtBundlePlay entry; main.ts keeps only adapters (boot deps, refused-learner early return, tick/Enter-VR guards, cast/rig/equipment/deck/stretcher adapters, after-start failure adapter), 4776 -> 4719 after P1; 4719 -> 4693 on 2026-12-25 (P2): conversation panel formatter moved to @openclinxr/xr-runtime-state and the formatUnknownError wrapper deleted for the direct package import (-26).
const MAIN = readFileSync(fileURLToPath(new URL("./main.ts", import.meta.url)), "utf8");
const LINES = MAIN.split("\n");
const C48_MAIN_LINES = 4419; // LAY2 2026-12-26: planned-layout adapters net 0 (see trace-counter fence) // PHY12 2026-12-26: direct-question wiring moved to xr-station createDirectActorUtteranceSubmit (22 readable lines replace the packed line, +21) and the dead _recordExamRunStationOutcome wrapper + its 2 import specifiers deleted (-41): 4693 -> 4673 // #800 2026-12-28: clinical-touch cluster extracted to apps/ui-xr/src/clinical-touch-runtime.ts behind createClinicalTouchRuntime deps (227-line block replaced by 15-line factory wiring, 9 now-unused imports dropped): 4673 -> 4453 // R2 load-telemetry 2026-12-28: boot/bundle load-timing helpers extracted to load-telemetry-runtime.ts behind createLoadTelemetryRuntime: 4453 -> 4419

describe("the replay wiring has its own lines in main.ts (C49)", () => {
  it("replayClock is declared on a line of its own", () => {
    expect(LINES.filter((line) => /^\s*let replayClock = false;\s*$/.test(line))).toHaveLength(1);
  });

  it("the onReplay dep sits on a line of its own", () => {
    expect(LINES.filter((line) => /^\s*onReplay: \(\) => \{ replayClock = true; clock\.textContent = "Replay"; \},?\s*$/.test(line))).toHaveLength(1);
  });

  it("the replayAnchor dep sits on a line of its own", () => {
    expect(LINES.filter((line) => /^\s*replayAnchor: .*\.ehr-panel.*,?\s*$/.test(line))).toHaveLength(1);
  });

  it("the tick writer is still guarded and the clock has exactly four writers (replay, break, phase, tick)", () => {
    expect(MAIN).toContain("if (!replayClock && !breakClock && !syncedServerPhase) clock.textContent = formatStationClock(state.elapsedSecond);");
    expect(MAIN.match(/\bclock\.textContent =/g)).toHaveLength(4);
  });

  it("main.ts is no longer than it was at C48", () => {
    expect(LINES.length - (MAIN.endsWith("\n") ? 1 : 0)).toBeLessThanOrEqual(C48_MAIN_LINES);
  });
});
