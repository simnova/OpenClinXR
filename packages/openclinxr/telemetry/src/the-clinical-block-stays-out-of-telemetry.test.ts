import { describe, expect, it } from "vitest";
import { createInMemoryTelemetryRecorder, telemetryRouteAttributes } from "./index.js";

describe("the clinical block stays out of telemetry (U6 secrecy)", () => {
  it("route attributes carry only the allowlisted ids, never clinical content", async () => {
    const tainted = {
      scenarioId: "breathlessness_case_v1",
      scenarioVersion: 1,
      clinical: {
        history: ["CANARY-U6-HISTORY-11"],
        medications: ["CANARY-U6-MEDS-22"],
        allergies: ["CANARY-U6-ALLERGIES-33"],
        initialVitals: { heartRateBpm: 247, temperatureC: 41.7 },
        examination: ["CANARY-U6-EXAM-44"],
        investigations: ["CANARY-U6-TESTS-55"],
      },
    } as unknown as Parameters<typeof telemetryRouteAttributes>[0];

    const attributes = telemetryRouteAttributes(tainted);
    const serialized = JSON.stringify(attributes);
    expect(serialized).toContain("breathlessness_case_v1");
    expect(serialized).not.toContain("CANARY-U6");
    expect(serialized).not.toContain("247");
    expect(serialized).not.toContain("clinical");

    const recorder = createInMemoryTelemetryRecorder();
    await recorder.recordSpan({
      name: "openclinxr.api.route",
      attributes,
      durationMs: 3,
      statusCode: 200,
    });
    expect(JSON.stringify(recorder.spans())).not.toContain("CANARY-U6");
  });
});
