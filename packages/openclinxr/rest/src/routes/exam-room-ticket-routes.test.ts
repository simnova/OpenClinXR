import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { ApiApplication, registerExamRoomTicketRoutes, registerPlatformRoutes } from "@openclinxr/rest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signAuthToken } from "../../test/test-auth-token.js";

type Identity = { subject: string; role: "learner" | "faculty" | "admin"; learnerId?: string };

const LEARNER: Identity = { subject: "learner_a", role: "learner", learnerId: "learner_a" };
const FACULTY: Identity = { subject: "faculty_1", role: "faculty" };
const HOSTED_SECRET = "hosted-test-secret-0123456789abcdef";

function stubLocalEnv(): void {
  vi.stubEnv("OPENCLINXR_HOSTED", "");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("WEBSITE_SITE_NAME", "");
  vi.stubEnv("FUNCTIONS_WORKER_RUNTIME", "");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", "");
  vi.stubEnv("OPENCLINXR_CORS_ALLOWED_ORIGINS", "");
}

function stubHostedEnv(overrides: Record<string, string> = {}): void {
  stubLocalEnv();
  vi.stubEnv("OPENCLINXR_HOSTED", "1");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", HOSTED_SECRET);
  vi.stubEnv("OPENCLINXR_CORS_ALLOWED_ORIGINS", "https://admin.example.com");
  for (const [name, value] of Object.entries(overrides)) {
    vi.stubEnv(name, value);
  }
}

function compose(options?: { auth?: { allowDevDefaultIdentity?: boolean } }, enabled = false) {
  return ApiApplication.create()
    .withContext(undefined, {}, options ?? {})
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerPlatformRoutes(app, ctx);
      registerExamRoomTicketRoutes(app, ctx, enabled);
    })
    .build();
}

function bearer(identity: Identity, secret: string = DEFAULT_DEV_AUTH_SECRET): Record<string, string> {
  return { authorization: `Bearer ${signAuthToken({ identity, secret })}` };
}

async function postTicket(
  app: ReturnType<typeof compose>["app"],
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return app.request("/exam-room/tickets", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function decodePayload(ticket: string): Record<string, unknown> {
  const payload = ticket.split(".")[1];
  if (!payload) {
    throw new Error("ticket payload missing");
  }
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /exam-room", () => {
  it.each([
    [false, "http://localhost:3456", null],
    [true, "http://localhost:3456", "ws://localhost:3456/exam-room"],
    [true, "https://api.example.org", "wss://api.example.org/exam-room"],
  ] as const)("reports enabled=%s on %s without request parameters", async (enabled, origin, wsUrl) => {
    stubLocalEnv();
    const { app } = compose(undefined, enabled);
    const response = await app.request(`${origin}/exam-room?extra=ignored`, { headers: bearer(FACULTY) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled, wsUrl });
  });

  it("always gives a secure address when hosted, where the server itself sees plain http", async () => {
    stubHostedEnv();
    const { app } = compose(undefined, true);
    const response = await app.request("http://api.example.org/exam-room", { headers: bearer(FACULTY, HOSTED_SECRET) });
    expect(await response.json()).toEqual({ enabled: true, wsUrl: "wss://api.example.org/exam-room" });
  });
});

describe("POST /exam-room/tickets (local mode)", () => {
  it("issues a learner ticket scoped to the caller's own learnerId", async () => {
    stubLocalEnv();
    const { app } = compose();

    const response = await postTicket(app, { purpose: "learner", room: "exam-room-1" }, bearer(LEARNER));

    expect(response.status).toBe(200);
    const body = (await response.json()) as { ticket: string; expiresAt: number };
    const payload = decodePayload(body.ticket);
    expect(payload).toMatchObject({
      aud: "openclinxr-exam-room",
      sub: "learner_a",
      role: "learner",
      learnerId: "learner_a",
      purpose: "learner",
      room: "exam-room-1",
      exp: body.expiresAt,
    });
    expect(typeof payload["jti"]).toBe("string");
    expect((payload["exp"] as number) - (payload["iat"] as number)).toBe(60);
  });

  it("refuses a learnerId in the body instead of honouring or ignoring it", async () => {
    stubLocalEnv();
    const { app } = compose();

    const learnerResponse = await postTicket(
      app,
      { purpose: "learner", room: "exam-room-1", learnerId: "someone_else" },
      bearer(LEARNER),
    );
    expect(learnerResponse.status).toBe(400);
    await expect(learnerResponse.json()).resolves.toMatchObject({
      error: "invalid_request",
      reason: "learner_id_not_allowed",
    });

    const facultyResponse = await postTicket(
      app,
      { purpose: "observer", room: "exam-room-1", learnerId: "someone_else" },
      bearer(FACULTY),
    );
    expect(facultyResponse.status).toBe(400);
    await expect(facultyResponse.json()).resolves.toMatchObject({ reason: "learner_id_not_allowed" });
  });

  it("refuses observer and review tickets for a learner caller", async () => {
    stubLocalEnv();
    const { app } = compose();

    for (const purpose of ["observer", "review"]) {
      const response = await postTicket(app, { purpose, room: "exam-room-1" }, bearer(LEARNER));
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({
        error: "forbidden",
        reason: "faculty_role_required",
      });
    }
  });

  it("issues observer and review tickets for faculty callers", async () => {
    stubLocalEnv();
    const { app } = compose();

    for (const purpose of ["observer", "review"]) {
      const response = await postTicket(app, { purpose, room: "exam-room-1" }, bearer(FACULTY));
      expect(response.status).toBe(200);
      const body = (await response.json()) as { ticket: string };
      expect(decodePayload(body.ticket)).toMatchObject({
        aud: "openclinxr-exam-room",
        sub: "faculty_1",
        role: "faculty",
        learnerId: "learner_001",
        purpose,
        room: "exam-room-1",
      });
    }
  });

  it("issues a learner-purpose ticket for an admin carrying a learner scope", async () => {
    stubLocalEnv();
    const { app } = compose();
    const admin: Identity = { subject: "admin_1", role: "admin", learnerId: "learner_x" };

    const response = await postTicket(app, { purpose: "learner", room: "exam-room-1" }, bearer(admin));

    expect(response.status).toBe(200);
    const body = (await response.json()) as { ticket: string };
    expect(decodePayload(body.ticket)).toMatchObject({
      sub: "admin_1",
      role: "admin",
      learnerId: "learner_x",
      purpose: "learner",
    });
  });

  it("keeps local development unchanged: no token still reaches the endpoint as the dev admin", async () => {
    stubLocalEnv();
    const { app } = compose();

    const response = await postTicket(app, { purpose: "observer", room: "exam-room-1" });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { ticket: string };
    expect(decodePayload(body.ticket)).toMatchObject({ sub: "dev_admin", role: "admin", purpose: "observer" });
  });

  it("rejects unknown and missing purposes", async () => {
    stubLocalEnv();
    const { app } = compose();

    for (const body of [{ purpose: "admin", room: "exam-room-1" }, { room: "exam-room-1" }, { purpose: 7, room: "exam-room-1" }]) {
      const response = await postTicket(app, body, bearer(LEARNER));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ reason: "invalid_purpose" });
    }
  });

  it("rejects room names that are not short plain names", async () => {
    stubLocalEnv();
    const { app } = compose();

    const badRooms: unknown[] = [
      "",
      "has space",
      "slash/room",
      "dot.room",
      "../room",
      "-leading-dash",
      "x".repeat(65),
      42,
      undefined,
    ];
    for (const room of badRooms) {
      const response = await postTicket(app, { purpose: "learner", room }, bearer(LEARNER));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ reason: "invalid_room" });
    }
  });

  it("accepts boundary room names", async () => {
    stubLocalEnv();
    const { app } = compose();

    for (const room of ["a", "x".repeat(64), "Room_1-east"]) {
      const response = await postTicket(app, { purpose: "learner", room }, bearer(LEARNER));
      expect(response.status).toBe(200);
    }
  });

  it("refuses a ticket presented as an API bearer token", async () => {
    stubLocalEnv();
    const { app } = compose();
    const ticketResponse = await postTicket(app, { purpose: "learner", room: "exam-room-1" }, bearer(LEARNER));
    const { ticket } = (await ticketResponse.json()) as { ticket: string };

    const healthResponse = await app.request("/providers/health", {
      headers: { authorization: `Bearer ${ticket}` },
    });
    expect(healthResponse.status).toBe(401);

    const secondTicket = await postTicket(
      app,
      { purpose: "learner", room: "exam-room-1" },
      { authorization: `Bearer ${ticket}` },
    );
    expect(secondTicket.status).toBe(401);
  });

  it("gives successive tickets distinct one-time ids", async () => {
    stubLocalEnv();
    const { app } = compose();

    const first = (await (await postTicket(app, { purpose: "learner", room: "exam-room-1" }, bearer(LEARNER))).json()) as { ticket: string };
    const second = (await (await postTicket(app, { purpose: "learner", room: "exam-room-1" }, bearer(LEARNER))).json()) as { ticket: string };

    expect(decodePayload(first.ticket)["jti"]).not.toBe(decodePayload(second.ticket)["jti"]);
    expect(first.ticket).not.toBe(second.ticket);
  });

  it("rejects a non-object body and malformed JSON", async () => {
    stubLocalEnv();
    const { app } = compose();

    const arrayResponse = await postTicket(app, "[1,2]", bearer(LEARNER));
    expect(arrayResponse.status).toBe(400);
    await expect(arrayResponse.json()).resolves.toMatchObject({ reason: "invalid_body" });

    const malformed = await postTicket(app, "{not-json", bearer(LEARNER));
    expect(malformed.status).toBe(400);
  });

  it("reads the signing secret from OPENCLINXR_AUTH_SECRET when set in local mode", async () => {
    stubLocalEnv();
    vi.stubEnv("OPENCLINXR_AUTH_SECRET", HOSTED_SECRET);
    const { app } = compose();

    const envTokenResponse = await postTicket(
      app,
      { purpose: "learner", room: "exam-room-1" },
      bearer(LEARNER, HOSTED_SECRET),
    );
    expect(envTokenResponse.status).toBe(200);

    const defaultTokenResponse = await postTicket(
      app,
      { purpose: "learner", room: "exam-room-1" },
      bearer(LEARNER),
    );
    expect(defaultTokenResponse.status).toBe(401);
  });
});

describe("hosted mode", () => {
  it("fails start-up when the secret is missing, too short, or the repo constant", () => {
    stubHostedEnv({ OPENCLINXR_AUTH_SECRET: "" });
    expect(() => compose()).toThrow(/OPENCLINXR_AUTH_SECRET/);

    stubHostedEnv({ OPENCLINXR_AUTH_SECRET: "short" });
    expect(() => compose()).toThrow(/at least 32 characters/);

    stubHostedEnv({ OPENCLINXR_AUTH_SECRET: DEFAULT_DEV_AUTH_SECRET });
    expect(() => compose()).toThrow(/not the local development default/);
  });

  it("treats each hosted signal as hosted", async () => {
    const signals: Record<string, string>[] = [
      { OPENCLINXR_HOSTED: "1" },
      { NODE_ENV: "production" },
      { WEBSITE_SITE_NAME: "openclinxr-api" },
      { FUNCTIONS_WORKER_RUNTIME: "node" },
    ];
    for (const signal of signals) {
      stubHostedEnv({ OPENCLINXR_HOSTED: "", ...signal });
      const { app } = compose();
      const response = await app.request("/providers/health");
      expect(response.status).toBe(401);
      vi.unstubAllEnvs();
    }
  });

  it("lets GET /health through without a token and refuses everything else without one", async () => {
    stubHostedEnv();
    const { app } = compose();

    const health = await app.request("/health");
    expect(health.status).toBe(200);

    const providers = await app.request("/providers/health");
    expect(providers.status).toBe(401);
    await expect(providers.json()).resolves.toMatchObject({ error: "unauthorized", reason: "missing_token" });

    const ticket = await postTicket(app, { purpose: "learner", room: "exam-room-1" });
    expect(ticket.status).toBe(401);
  });

  it("issues tickets for a valid hosted token signed with the environment secret", async () => {
    stubHostedEnv();
    const { app } = compose();

    const response = await postTicket(
      app,
      { purpose: "learner", room: "exam-room-1" },
      bearer(LEARNER, HOSTED_SECRET),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ticket: string };
    expect(decodePayload(body.ticket)).toMatchObject({ sub: "learner_a", purpose: "learner" });
  });

  it("cannot be switched back to the dev identity by composition options", async () => {
    stubHostedEnv();
    const { app } = compose({ auth: { allowDevDefaultIdentity: true } });

    const providers = await app.request("/providers/health");
    expect(providers.status).toBe(401);
    const ticket = await postTicket(app, { purpose: "observer", room: "exam-room-1" });
    expect(ticket.status).toBe(401);
  });

  it("stays hosted after start-up even if the environment changes afterwards", async () => {
    stubHostedEnv();
    const { app } = compose();
    vi.unstubAllEnvs();

    const providers = await app.request("/providers/health");
    expect(providers.status).toBe(401);
  });

  it("fails hosted start-up when no CORS origin is configured", () => {
    stubHostedEnv({ OPENCLINXR_CORS_ALLOWED_ORIGINS: "" });
    expect(() => compose()).toThrow(/OPENCLINXR_CORS_ALLOWED_ORIGINS/);
  });

  it("answers only the configured origins in hosted mode", async () => {
    stubHostedEnv({ OPENCLINXR_CORS_ALLOWED_ORIGINS: "https://admin.example.com, https://review.example.com" });
    const { app } = compose();

    const allowed = await app.request("/health", { headers: { origin: "https://review.example.com" } });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://review.example.com");
    expect(allowed.headers.get("vary")).toBe("Origin");

    const refused = await app.request("/health", { headers: { origin: "https://elsewhere.example.com" } });
    expect(refused.status).toBe(200);
    expect(refused.headers.get("access-control-allow-origin")).not.toBe("https://elsewhere.example.com");
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
    expect(refused.headers.get("vary")).toBe("Origin");

    const noOrigin = await app.request("/health");
    expect(noOrigin.headers.get("vary")).toBe("Origin");
  });
});
