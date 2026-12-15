import type { TelemetryRecorder } from "@openclinxr/telemetry";
import { describe, expect, it, vi } from "vitest";
import { recordGraphqlOperationSpan } from "./api-route-support.js";
import { recordApiRouteSpan } from "./api-support.js";

const rejectingTelemetry = (message: string): TelemetryRecorder => ({
  recordSpan: async () => {
    throw new Error(message);
  },
});

describe("telemetry failure signaling", () => {
  it("warns once while allowing an API route to complete when recordSpan rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(recordApiRouteSpan(rejectingTelemetry("api telemetry offline"), {
      method: "GET",
      url: "http://localhost/api/health",
      statusCode: 200,
      durationMs: 3,
    })).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "[openclinxr:rest] API route telemetry failed:",
      "api telemetry offline",
    );
    warn.mockRestore();
  });

  it("warns once while allowing a GraphQL route to complete when recordSpan rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(recordGraphqlOperationSpan(rejectingTelemetry("graphql telemetry offline"), {
      operationName: "ScenarioBank",
      statusCode: 200,
      durationMs: 4,
      hasErrors: false,
    })).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "[openclinxr:rest] GraphQL operation telemetry failed:",
      "graphql telemetry offline",
    );
    warn.mockRestore();
  });
});
