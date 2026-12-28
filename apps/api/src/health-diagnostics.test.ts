import { describe, expect, it } from "vitest";
import { createApiApp } from "./index.js";

/** Freshly minted request ids are UUIDs; safe inbound ids may use the wider log-safe shape. */
const UUID_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe("API health diagnostics", () => {
  it("generates a fresh X-Request-Id when the request carries none", async () => {
    const app = createApiApp();
    const response = await app.request("/api/health");
    const requestId = response.headers.get("x-request-id");
    const body = await response.json() as { requestId: string };

    expect(response.status).toBe(200);
    expect(requestId).toMatch(UUID_REQUEST_ID);
    expect(body.requestId).toBe(requestId);
  });

  it("echoes a safe inbound X-Request-Id on the response", async () => {
    const app = createApiApp();
    const response = await app.request("/api/health", {
      headers: { "x-request-id": "edge-correlation_77f-AB_9" },
    });
    const body = await response.json() as { requestId: string };

    expect(response.headers.get("x-request-id")).toBe("edge-correlation_77f-AB_9");
    expect(body.requestId).toBe("edge-correlation_77f-AB_9");
  });

  it("accepts a 128-char inbound id and rejects a 129-char one", async () => {
    const app = createApiApp();
    const exact = "a".repeat(128);
    const echoed = await app.request("/api/health", {
      headers: { "x-request-id": exact },
    });
    expect(echoed.headers.get("x-request-id")).toBe(exact);

    const overLong = "a".repeat(129);
    const replaced = await app.request("/api/health", {
      headers: { "x-request-id": overLong },
    });
    const requestId = replaced.headers.get("x-request-id");
    expect(requestId).not.toBe(overLong);
    expect(requestId).toMatch(UUID_REQUEST_ID);
  });

  it("replaces an unsafe inbound X-Request-Id with a fresh id, never echoing it", async () => {
    const app = createApiApp();
    const unsafe = "bad id <script> 'quote' \"double\"";
    const response = await app.request("/api/health", {
      headers: { "x-request-id": unsafe },
    });
    const requestId = response.headers.get("x-request-id");
    const body = await response.json() as { requestId: string };

    expect(requestId).not.toBe(unsafe);
    expect(requestId).toMatch(UUID_REQUEST_ID);
    expect(body.requestId).toBe(requestId);
  });

  it("returns structured readiness metadata with cache-control no-store and no secrets", async () => {
    const app = createApiApp();
    const response = await app.request("/api/health");
    const requestId = response.headers.get("x-request-id");
    const body = await response.json() as {
      status: string;
      service: string;
      uptimeSeconds: number;
      timestamp: string;
      requestId: string;
    };

    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({
      status: "ok",
      service: "openclinxr-api",
      uptimeSeconds: expect.any(Number),
      timestamp: expect.any(String),
      requestId,
    });
    expect(Number.isFinite(body.uptimeSeconds)).toBe(true);
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(JSON.stringify(body)).not.toMatch(/(secret|token|password|\/Users\/|\/Volumes\/|\.ts\b)/i);
  });

  it("stamps a request id on every route response, not just /api/health", async () => {
    const app = createApiApp();
    const echoed = await app.request("/health", {
      headers: { "x-request-id": "legacy-route-correlation_1" },
    });
    expect(echoed.headers.get("x-request-id")).toBe("legacy-route-correlation_1");

    const generated = await app.request("/health");
    expect(generated.headers.get("x-request-id")).toMatch(UUID_REQUEST_ID);
  });

  it("stamps a generated request id on unknown routes (404s)", async () => {
    const app = createApiApp();
    const response = await app.request("/definitely-not-a-registered-route");

    expect(response.status).toBe(404);
    expect(response.headers.get("x-request-id")).toMatch(UUID_REQUEST_ID);
  });

  it("keeps the legacy /health payload contract unchanged", async () => {
    const app = createApiApp();
    const response = await app.request("/health");
    const body = await response.json() as {
      ok: boolean;
      service: string;
      providerHealth: unknown;
    };

    expect(response.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      service: "openclinxr-api",
      providerHealth: expect.anything(),
    });
  });
});
