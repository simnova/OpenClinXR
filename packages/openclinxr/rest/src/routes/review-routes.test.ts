import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";
import { describe, expect, it } from "vitest";
import { ApiApplication } from "../api-application.js";
import type { ApiPersistenceSink, RuntimeReviewPacket, RuntimeTraceEvents } from "../api-types.js";
import { registerReviewRoutes } from "./review-routes.js";
import { registerSessionRoutes } from "./session-routes.js";

function compose(persistence: ApiPersistenceSink = {}) {
  return ApiApplication.create()
    .withContext(createDefaultScenarioRuntime(), persistence)
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerSessionRoutes(app, ctx);
      registerReviewRoutes(app, ctx);
    })
    .build().app;
}

async function startSession(app: ReturnType<typeof compose>, scenarioId?: string): Promise<string> {
  const response = await app.request("/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ learnerId: "review-route-test", consentAccepted: true, ...(scenarioId ? { scenarioId } : {}) }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { stationRunId: string }).stationRunId;
}

describe("review routes", () => {
  it("exports packet and trace for a session started with an explicit scenario", async () => {
    const app = compose();
    const stationRunId = await startSession(app, "peds_asthma_parent_anxiety_v1");

    const [packet, trace] = await Promise.all([
      app.request(`/sessions/${stationRunId}/review-packet`),
      app.request(`/sessions/${stationRunId}/trace-events`),
    ]);

    expect(packet.status).toBe(200);
    expect(trace.status).toBe(200);
  });

  it("loads persisted packet and trace when a fresh app has no live session", async () => {
    const packets = new Map<string, RuntimeReviewPacket>();
    const traces = new Map<string, RuntimeTraceEvents>();
    const sink: ApiPersistenceSink = {
      saveReviewPacket: (sinkRunId, packet) => {
        packets.set(sinkRunId, packet);
      },
      loadReviewPacket: (sinkRunId) => packets.get(sinkRunId),
      saveTraceEvents: (sinkRunId, events) => {
        traces.set(sinkRunId, events);
      },
      loadTraceEvents: (sinkRunId) => traces.get(sinkRunId),
    };
    const liveApp = compose(sink);
    const stationRunId = await startSession(liveApp);
    const livePacketResponse = await liveApp.request(`/sessions/${stationRunId}/review-packet`);
    const liveTraceResponse = await liveApp.request(`/sessions/${stationRunId}/trace-events`);
    const livePacket = await livePacketResponse.json();
    const liveTrace = await liveTraceResponse.json();

    const restartedApp = compose(sink);
    const restartedPacketResponse = await restartedApp.request(`/sessions/${stationRunId}/review-packet`);
    const restartedTraceResponse = await restartedApp.request(`/sessions/${stationRunId}/trace-events`);

    expect(restartedPacketResponse.status).toBe(200);
    expect(await restartedPacketResponse.json()).toEqual(livePacket);
    expect(restartedTraceResponse.status).toBe(200);
    expect(await restartedTraceResponse.json()).toEqual(liveTrace);
  });
});
