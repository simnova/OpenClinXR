import { ApiApplication, registerExamCodeRoutes, registerExamRoomTicketRoutes, registerPlatformRoutes } from "@openclinxr/rest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { startFakeEntraServer } from "../test/fake-entra-server.js";
import type { FakeEntraServer } from "../test/fake-entra-server.js";
import { signAuthToken } from "../test/test-auth-token.js";

// SIGN4: a faculty Entra token works beside the API's own tokens through the
// public routes (app.request). The authority is a local fake with generated
// keys; nothing calls Microsoft and no token is printed or echoed.

const HOSTED_SECRET = "hosted-test-secret-0123456789abcdef";
const ROLE_REQUIRED_LINE = "This account does not have the Faculty or Admin role.";

let fake: FakeEntraServer;

beforeAll(async () => {
  fake = await startFakeEntraServer();
});

afterAll(async () => {
  await fake.close();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function stubBaseEnv(): void {
  vi.stubEnv("OPENCLINXR_HOSTED", "1");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("WEBSITE_SITE_NAME", "");
  vi.stubEnv("FUNCTIONS_WORKER_RUNTIME", "");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", HOSTED_SECRET);
  vi.stubEnv("OPENCLINXR_CORS_ALLOWED_ORIGINS", "https://admin.example.com");
  vi.stubEnv("OPENCLINXR_ENTRA_TENANT_ID", fake.tenantId);
  vi.stubEnv("OPENCLINXR_ENTRA_API_CLIENT_ID", fake.apiClientId);
}

function composeEntra(entraOverrides: Record<string, unknown> = {}) {
  return ApiApplication.create()
    .withContext(undefined, {}, {
      auth: {
        entra: {
          authorityBaseUrl: fake.authorityBaseUrl,
          ...entraOverrides,
        },
      },
    })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerPlatformRoutes(app, ctx);
      registerExamRoomTicketRoutes(app, ctx);
      registerExamCodeRoutes(app, ctx);
    })
    .build();
}

function composeWithoutEntra() {
  return ApiApplication.create()
    .withContext(undefined, {}, {})
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerPlatformRoutes(app, ctx);
      registerExamRoomTicketRoutes(app, ctx);
      registerExamCodeRoutes(app, ctx);
    })
    .build();
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

async function providersHealth(app: ReturnType<typeof composeEntra>["app"], token: string): Promise<Response> {
  return app.request("/providers/health", { headers: bearer(token) });
}

function decodePayload(token: string): Record<string, unknown> {
  const payload = token.split(".")[1];
  if (!payload) {
    throw new Error("token payload missing");
  }
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

describe("Entra faculty sign-in at the API (hosted)", () => {
  it("lets a Faculty app-role token reach a faculty route and an observer ticket scoped to the object id", async () => {
    stubBaseEnv();
    const { app } = composeEntra();
    const token = fake.sign({ oid: "faculty-oid-1", roles: ["Faculty"] });

    const health = await providersHealth(app, token);
    expect(health.status).toBe(200);

    const ticket = await app.request("/exam-room/tickets", {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer(token) },
      body: JSON.stringify({ purpose: "observer", room: "exam-room-1" }),
    });
    expect(ticket.status).toBe(200);
    const { ticket: issued } = (await ticket.json()) as { ticket: string };
    expect(decodePayload(issued)).toMatchObject({ sub: "faculty-oid-1", role: "faculty", purpose: "observer" });
  });

  it("lets an Admin app-role token make an exam code", async () => {
    stubBaseEnv();
    const { app } = composeEntra();
    const token = fake.sign({ oid: "admin-oid-1", roles: ["Admin"] });

    const response = await app.request("/exam-codes", {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer(token) },
      body: JSON.stringify({ examFormId: "form_openclinxr_pilot_001", learnerLabel: "Seat 1" }),
    });
    expect(response.status).toBe(201);
  });

  it("answers a valid token without the Faculty or Admin app role with one plain 403 line", async () => {
    stubBaseEnv();
    const { app } = composeEntra();

    for (const overrides of [
      { roles: [] },
      { roles: ["Learner"] },
      { roles: ["faculty"] },
      { roles: undefined, name: "Faculty Member", email: "faculty@example.test" },
    ]) {
      const token = fake.sign(overrides);
      const response = await providersHealth(app, token);
      expect(response.status).toBe(403);
      const text = await response.text();
      expect(text).toBe(ROLE_REQUIRED_LINE);
      expect(text).not.toContain(token);
    }
  });

  it("still refuses token-less hosted requests and still accepts the API's own tokens", async () => {
    stubBaseEnv();
    const { app } = composeEntra();

    expect((await app.request("/providers/health")).status).toBe(401);

    const ownToken = signAuthToken({
      secret: HOSTED_SECRET,
      identity: { subject: "faculty_1", role: "faculty" },
    });
    expect((await providersHealth(app, ownToken)).status).toBe(200);
  });

  it("refuses an HS256 token signed with the Entra public key (algorithm confusion)", async () => {
    stubBaseEnv();
    const { app } = composeEntra();
    const confused = fake.signHs256WithPublicKey({ roles: ["Admin"], oid: "attacker" });

    const response = await providersHealth(app, confused);
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(confused);
  });

  it("refuses Entra tokens of another tenant or audience, expired and bad-signature tokens", async () => {
    stubBaseEnv();
    const { app } = composeEntra();
    const now = Math.floor(Date.now() / 1000);
    const otherTenant = "22222222-3333-4444-5555-666666666666";

    const cases: Array<{ token: string; reason: string }> = [
      { token: fake.sign({ tid: otherTenant, iss: `${fake.authorityBaseUrl}/${otherTenant}/v2.0` }), reason: "invalid_claims" },
      { token: fake.sign({ aud: "someone-else" }), reason: "invalid_claims" },
      { token: fake.sign({ exp: now - 120, nbf: now - 600, iat: now - 600 }), reason: "token_expired" },
      { token: fake.sign({ nbf: now + 600 }), reason: "invalid_token" },
      { token: fake.signWith(fake.otherKey(), { roles: ["Admin"] }), reason: "invalid_token" },
    ];
    for (const { token, reason } of cases) {
      const response = await providersHealth(app, token);
      expect(response.status).toBe(401);
      const text = await response.text();
      expect(text).not.toContain(token);
      expect(JSON.parse(text) as Record<string, unknown>).toMatchObject({ error: "unauthorized", reason });
    }
  });

  it("refuses RS256 tokens when no Entra settings are configured, while own tokens still work", async () => {
    stubBaseEnv();
    vi.stubEnv("OPENCLINXR_ENTRA_TENANT_ID", "");
    vi.stubEnv("OPENCLINXR_ENTRA_API_CLIENT_ID", "");
    const { app } = composeWithoutEntra();

    const entraToken = fake.sign({ roles: ["Admin"] });
    const refused = await providersHealth(app, entraToken);
    expect(refused.status).toBe(401);
    expect(await refused.text()).not.toContain(entraToken);

    const ownToken = signAuthToken({ secret: HOSTED_SECRET, identity: { subject: "faculty_1", role: "faculty" } });
    expect((await providersHealth(app, ownToken)).status).toBe(200);
  });

  it("fails start-up when only one Entra setting is present, without printing either value", () => {
    stubBaseEnv();
    vi.stubEnv("OPENCLINXR_ENTRA_API_CLIENT_ID", "");
    let message = "";
    try {
      composeEntra();
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("OPENCLINXR_ENTRA_TENANT_ID");
    expect(message).toContain("OPENCLINXR_ENTRA_API_CLIENT_ID");
    expect(message).not.toContain(fake.tenantId);
    expect(message).not.toContain(fake.apiClientId);
  });

  it("caches the published keys and limits refreshes for unknown key ids", async () => {
    stubBaseEnv();
    const { app } = composeEntra();
    const before = { ...fake.counts };

    expect((await providersHealth(app, fake.sign())).status).toBe(200);
    expect((await providersHealth(app, fake.sign())).status).toBe(200);
    expect(fake.counts.jwks).toBe(before.jwks + 1);

    const unknownKid = fake.signWith({ kid: "no-such-key", privateKey: fake.otherKey().privateKey });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await providersHealth(app, unknownKid)).status).toBe(401);
    }
    expect(fake.counts.jwks).toBe(before.jwks + 2);
  });

  it("accepts tokens from rotated keys after a refresh", async () => {
    stubBaseEnv();
    const { app } = composeEntra({ refreshCooldownSeconds: 0 });
    expect((await providersHealth(app, fake.sign())).status).toBe(200);

    fake.rotateKeys();
    expect((await providersHealth(app, fake.sign({ roles: ["Admin"] }))).status).toBe(200);
  });
});
