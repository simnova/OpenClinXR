import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBearerTokenVerifier, DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { startFakeEntraServer } from "../test/fake-entra-server.js";
import type { FakeEntraServer } from "../test/fake-entra-server.js";
import { signAuthToken } from "../test/test-auth-token.js";

describe("createBearerTokenVerifier with Entra RS256 tokens", () => {
  let fake: FakeEntraServer;

  beforeAll(async () => {
    fake = await startFakeEntraServer();
  });

  afterAll(async () => {
    await fake.close();
  });

  function verifier(entraOverrides: Record<string, unknown> = {}) {
    return createBearerTokenVerifier({
      secret: DEFAULT_DEV_AUTH_SECRET,
      entra: {
        tenantId: fake.tenantId,
        apiClientId: fake.apiClientId,
        authorityBaseUrl: fake.authorityBaseUrl,
        ...entraOverrides,
      },
    });
  }

  it("accepts a Faculty app-role token and uses the object id as the subject", async () => {
    const token = fake.sign({ oid: "faculty-oid-9", roles: ["Faculty"] });
    const result = await verifier().verify(token);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.identity).toEqual({ subject: "faculty-oid-9", role: "faculty" });
      expect(result.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
    }
  });

  it("accepts an Admin app-role token, and Admin wins when both roles are present", async () => {
    const admin = await verifier().verify(fake.sign({ roles: ["Admin"] }));
    expect(admin.ok).toBe(true);
    if (admin.ok) {
      expect(admin.identity.role).toBe("admin");
    }
    const both = await verifier().verify(fake.sign({ roles: ["Faculty", "Admin"] }));
    expect(both.ok).toBe(true);
    if (both.ok) {
      expect(both.identity.role).toBe("admin");
    }
  });

  it("refuses a valid token with no Faculty or Admin app role, whatever the name or email says", async () => {
    const verify = verifier();
    await expect(verify.verify(fake.sign({ roles: [] }))).resolves.toEqual({ ok: false, error: "entra_role_required" });
    await expect(verify.verify(fake.sign({ roles: ["Learner"] }))).resolves.toEqual({ ok: false, error: "entra_role_required" });
    await expect(
      verify.verify(
        fake.sign({ roles: undefined, name: "Faculty Member", email: "faculty@example.test", preferred_username: "faculty@example.test" }),
      ),
    ).resolves.toEqual({ ok: false, error: "entra_role_required" });
    await expect(verify.verify(fake.sign({ roles: ["faculty"] }))).resolves.toEqual({ ok: false, error: "entra_role_required" });
  });

  it("still accepts the API's own HS256 tokens beside Entra tokens", async () => {
    const own = signAuthToken({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: { subject: "faculty_1", role: "faculty" },
    });
    const result = await verifier().verify(own);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.identity).toEqual({ subject: "faculty_1", role: "faculty" });
    }
  });

  it("never lets an HS256 token signed with the Entra public key through (algorithm confusion)", async () => {
    const confused = fake.signHs256WithPublicKey({ roles: ["Admin"], oid: "attacker" });
    await expect(verifier().verify(confused)).resolves.toEqual({ ok: false, error: "invalid_token" });
  });

  it("refuses RS256 tokens when Entra is not configured, and own tickets never pass", async () => {
    const ownOnly = createBearerTokenVerifier({ secret: DEFAULT_DEV_AUTH_SECRET });
    await expect(ownOnly.verify(fake.sign({ roles: ["Admin"] }))).resolves.toEqual({ ok: false, error: "invalid_token" });
  });

  it("refuses a token from another tenant", async () => {
    const verify = verifier();
    const otherTenant = "22222222-3333-4444-5555-666666666666";
    await expect(
      verify.verify(fake.sign({ tid: otherTenant, iss: `${fake.authorityBaseUrl}/${otherTenant}/v2.0` })),
    ).resolves.toEqual({ ok: false, error: "invalid_claims" });
    await expect(verify.verify(fake.sign({ tid: otherTenant }))).resolves.toEqual({ ok: false, error: "invalid_claims" });
    await expect(verify.verify(fake.sign({ iss: "https://evil.example.test/tenant/v2.0" }))).resolves.toEqual({
      ok: false,
      error: "invalid_claims",
    });
  });

  it("refuses a token minted for another audience and accepts the api:// audience form", async () => {
    const verify = verifier();
    await expect(verify.verify(fake.sign({ aud: "someone-else" }))).resolves.toEqual({ ok: false, error: "invalid_claims" });
    const apiUriAud = await verify.verify(fake.sign({ aud: `api://${fake.apiClientId}` }));
    expect(apiUriAud.ok).toBe(true);
    const arrayAud = await verify.verify(fake.sign({ aud: ["other", fake.apiClientId] }));
    expect(arrayAud.ok).toBe(true);
  });

  it("refuses expired, not-yet-valid and future-issued tokens", async () => {
    const verify = verifier();
    const now = Math.floor(Date.now() / 1000);
    await expect(verify.verify(fake.sign({ exp: now - 120, nbf: now - 600, iat: now - 600 }))).resolves.toEqual({
      ok: false,
      error: "token_expired",
    });
    await expect(verify.verify(fake.sign({ nbf: now + 600 }))).resolves.toEqual({ ok: false, error: "invalid_token" });
    await expect(verify.verify(fake.sign({ iat: now + 600, nbf: now - 10 }))).resolves.toEqual({ ok: false, error: "invalid_token" });
  });

  it("refuses tokens signed by another key and tampered tokens", async () => {
    const verify = verifier();
    const foreign = fake.signWith(fake.otherKey(), { roles: ["Admin"] });
    await expect(verify.verify(foreign)).resolves.toEqual({ ok: false, error: "invalid_token" });
    const good = fake.sign({ roles: ["Admin"] });
    const tampered = `${good.slice(0, -2)}aa`;
    await expect(verify.verify(tampered)).resolves.toEqual({ ok: false, error: "invalid_token" });
  });

  it("refuses a token without an object id", async () => {
    await expect(verifier().verify(fake.sign({ oid: undefined }))).resolves.toEqual({ ok: false, error: "invalid_claims" });
    await expect(verifier().verify(fake.sign({ oid: "   " }))).resolves.toEqual({ ok: false, error: "invalid_claims" });
  });

  it("caches the published keys and limits refreshes for unknown key ids", async () => {
    const verify = verifier();
    const before = { ...fake.counts };
    expect((await verify.verify(fake.sign())).ok).toBe(true);
    expect(fake.counts.jwks).toBe(before.jwks + 1);
    expect((await verify.verify(fake.sign())).ok).toBe(true);
    expect(fake.counts.jwks).toBe(before.jwks + 1);

    const unknownKid = fake.signWith({ kid: "no-such-key", privateKey: fake.otherKey().privateKey });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(verify.verify(unknownKid)).resolves.toEqual({ ok: false, error: "invalid_token" });
    }
    expect(fake.counts.jwks).toBe(before.jwks + 2);
  });

  it("keeps known keys while the key server is down and does not ask it again for every bad token", async () => {
    let down = false;
    let refused = 0;
    const fetchFn: typeof fetch = async (input, init) => {
      if (down) {
        refused += 1;
        throw new Error("key server down");
      }
      return fetch(input, init);
    };
    const routine = verifier({ fetchFn, cacheSeconds: 0 });
    const steady = verifier({ fetchFn });
    expect((await routine.verify(fake.sign())).ok).toBe(true);
    expect((await steady.verify(fake.sign())).ok).toBe(true);
    down = true;
    expect((await routine.verify(fake.sign())).ok).toBe(true);
    refused = 0;
    const unknownKid = fake.signWith({ kid: "no-such-key", privateKey: fake.otherKey().privateKey });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(steady.verify(unknownKid)).resolves.toEqual({ ok: false, error: "invalid_token" });
    }
    expect(refused).toBe(1);
  });

  it("picks up rotated keys on a refresh when the cooldown allows it", async () => {
    const verify = verifier({ refreshCooldownSeconds: 0 });
    expect((await verify.verify(fake.sign())).ok).toBe(true);
    fake.rotateKeys();
    const rotated = await verify.verify(fake.sign({ roles: ["Admin"] }));
    expect(rotated.ok).toBe(true);
    if (rotated.ok) {
      expect(rotated.identity.role).toBe("admin");
    }
  });

  it("requires both Entra settings and never echoes a setting value in the error", () => {
    expect(() =>
      createBearerTokenVerifier({ secret: DEFAULT_DEV_AUTH_SECRET, entra: { tenantId: " ", apiClientId: fake.apiClientId } }),
    ).toThrow("entra_tenant_id_required");
    expect(() =>
      createBearerTokenVerifier({ secret: DEFAULT_DEV_AUTH_SECRET, entra: { tenantId: fake.tenantId, apiClientId: "" } }),
    ).toThrow("entra_api_client_id_required");
    let message = "";
    try {
      createBearerTokenVerifier({
        secret: DEFAULT_DEV_AUTH_SECRET,
        entra: { tenantId: "not a tenant/../x", apiClientId: fake.apiClientId },
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe("entra_tenant_id_invalid");
    expect(message).not.toContain("not a tenant");
  });
});
