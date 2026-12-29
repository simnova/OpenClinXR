import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canReadStationRun,
  DEFAULT_DEV_AUTH_IDENTITY,
  DEFAULT_DEV_AUTH_SECRET,
  hasFacultyAccess,
  parseBearerAuthorization,
  resolveSessionLearnerId,
  signExamCodeLearnerToken,
  signExamRoomTicket,
  verifyAuthToken,
  verifyExamRoomTicket,
} from "@openclinxr/auth";
import { signAuthToken } from "../test/test-auth-token.js";

/** Changes the first signature character; the last one has spare bits, so changing it can decode to the same signature. */
function tamperSignature(token: string): string {
  return token.replace(/\.([^.])([^.]*)$/u, (_whole, first: string, rest: string) => `.${first === "a" ? "b" : "a"}${rest}`);
}

describe("@openclinxr/auth HMAC-JWT", () => {
  it("signs and verifies learner identity claims", () => {
    const token = signAuthToken({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: { subject: "learner_a", role: "learner", learnerId: "learner_a" },
    });

    const result = verifyAuthToken({ token, secret: DEFAULT_DEV_AUTH_SECRET });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.identity).toEqual({
      subject: "learner_a",
      role: "learner",
      learnerId: "learner_a",
    });
  });

  it("rejects tampered tokens and wrong secrets", () => {
    const token = signAuthToken({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: { subject: "faculty_1", role: "faculty" },
    });

    expect(verifyAuthToken({ token: `${token}x`, secret: DEFAULT_DEV_AUTH_SECRET }).ok).toBe(false);
    expect(verifyAuthToken({ token, secret: "other-secret" }).ok).toBe(false);
    expect(verifyAuthToken({ token: "not.a.jwt", secret: DEFAULT_DEV_AUTH_SECRET })).toEqual({
      ok: false,
      error: "invalid_token",
    });
  });

  it("rejects expired tokens", () => {
    const token = signAuthToken({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: { subject: "learner_a", role: "learner", learnerId: "learner_a" },
      issuedAt: 1_700_000_000,
      expiresInSeconds: 60,
    });

    expect(
      verifyAuthToken({
        token,
        secret: DEFAULT_DEV_AUTH_SECRET,
        now: 1_700_000_000 + 120,
        clockToleranceSeconds: 0,
      }),
    ).toEqual({ ok: false, error: "token_expired" });
  });

  it("parses bearer headers and enforces role/ownership helpers", () => {
    expect(parseBearerAuthorization("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(parseBearerAuthorization("Basic nope")).toBeUndefined();
    expect(hasFacultyAccess({ subject: "f1", role: "faculty" })).toBe(true);
    expect(hasFacultyAccess({ subject: "a1", role: "admin" })).toBe(true);
    expect(hasFacultyAccess({ subject: "l1", role: "learner", learnerId: "l1" })).toBe(false);

    expect(canReadStationRun({ subject: "l1", role: "learner", learnerId: "l1" }, "l1")).toBe(true);
    expect(canReadStationRun({ subject: "l1", role: "learner", learnerId: "l1" }, "l2")).toBe(false);
    expect(canReadStationRun({ subject: "f1", role: "faculty" }, "l2")).toBe(true);

    expect(resolveSessionLearnerId({ subject: "l1", role: "learner", learnerId: "l1" }, "other")).toBe("l1");
    expect(resolveSessionLearnerId({ subject: "f1", role: "faculty" }, "learner_from_body")).toBe("learner_from_body");
    expect(resolveSessionLearnerId({ subject: "f1", role: "faculty" }, "   ")).toBe("   ");
    expect(resolveSessionLearnerId(DEFAULT_DEV_AUTH_IDENTITY)).toBe("learner_001");
  });

  it("keeps the dev identity conservative", () => {
    expect(DEFAULT_DEV_AUTH_IDENTITY.role).toBe("admin");
  });
});

function decodeTicketPayload(ticket: string): Record<string, unknown> {
  const payload = ticket.split(".")[1];
  if (!payload) {
    throw new Error("ticket payload missing");
  }
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

describe("@openclinxr/auth exam-room tickets", () => {
  const learner = { subject: "learner_a", role: "learner", learnerId: "learner_a" } as const;

  it("signs a 60-second ticket carrying audience, one-time id, subject, role, learnerId, purpose and room", () => {
    const before = Math.floor(Date.now() / 1000);
    const issued = signExamRoomTicket({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: learner,
      purpose: "learner",
      room: "exam-room-1",
      learnerId: "learner_a",
    });
    const after = Math.floor(Date.now() / 1000);

    expect(issued.expiresAt).toBeGreaterThanOrEqual(before + 60);
    expect(issued.expiresAt).toBeLessThanOrEqual(after + 60);
    const payload = decodeTicketPayload(issued.ticket);
    expect(payload).toMatchObject({
      aud: "openclinxr-exam-room",
      sub: "learner_a",
      role: "learner",
      learnerId: "learner_a",
      purpose: "learner",
      room: "exam-room-1",
      exp: issued.expiresAt,
    });
    expect(typeof payload["jti"]).toBe("string");
    expect((payload["jti"] as string).length).toBeGreaterThan(0);
    expect((payload["exp"] as number) - (payload["iat"] as number)).toBe(60);
  });

  it("gives every ticket a distinct one-time id", () => {
    const first = signExamRoomTicket({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: learner,
      purpose: "learner",
      room: "exam-room-1",
      learnerId: "learner_a",
    });
    const second = signExamRoomTicket({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: learner,
      purpose: "learner",
      room: "exam-room-1",
      learnerId: "learner_a",
    });
    expect(decodeTicketPayload(first.ticket)["jti"]).not.toBe(decodeTicketPayload(second.ticket)["jti"]);
    expect(first.ticket).not.toBe(second.ticket);
  });

  it("refuses a ticket presented as an API token", () => {
    const issued = signExamRoomTicket({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: { subject: "faculty_1", role: "faculty" },
      purpose: "observer",
      room: "exam-room-1",
      learnerId: "learner_001",
    });
    expect(verifyAuthToken({ token: issued.ticket, secret: DEFAULT_DEV_AUTH_SECRET })).toEqual({
      ok: false,
      error: "invalid_claims",
    });
  });

  it("refuses observer and review tickets for a learner identity", () => {
    expect(() =>
      signExamRoomTicket({
        secret: DEFAULT_DEV_AUTH_SECRET,
        identity: learner,
        purpose: "observer",
        room: "exam-room-1",
        learnerId: "learner_a",
      }),
    ).toThrow("exam_room_ticket_faculty_role_required");
    expect(() =>
      signExamRoomTicket({
        secret: DEFAULT_DEV_AUTH_SECRET,
        identity: learner,
        purpose: "review",
        room: "exam-room-1",
        learnerId: "learner_a",
      }),
    ).toThrow("exam_room_ticket_faculty_role_required");
  });

  it("verifies a signed ticket and returns its claims", () => {
    const issued = signExamRoomTicket({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: learner,
      purpose: "learner",
      room: "exam-room-1",
      learnerId: "learner_a",
    });
    const result = verifyExamRoomTicket({ token: issued.ticket, secret: DEFAULT_DEV_AUTH_SECRET });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.ticket).toMatchObject({
      subject: "learner_a",
      role: "learner",
      learnerId: "learner_a",
      purpose: "learner",
      room: "exam-room-1",
      expiresAt: issued.expiresAt,
    });
    expect(result.ticket.jti.length).toBeGreaterThan(0);
    expect(result.ticket.expiresAt - result.ticket.issuedAt).toBe(60);
  });

  it("refuses a ticket with a bad signature or the wrong secret", () => {
    const issued = signExamRoomTicket({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: learner,
      purpose: "learner",
      room: "exam-room-1",
      learnerId: "learner_a",
    });
    const tampered = tamperSignature(issued.ticket);
    expect(verifyExamRoomTicket({ token: tampered, secret: DEFAULT_DEV_AUTH_SECRET })).toEqual({
      ok: false,
      error: "invalid_token",
    });
    expect(verifyExamRoomTicket({ token: issued.ticket, secret: "other-secret" })).toEqual({
      ok: false,
      error: "invalid_token",
    });
    expect(verifyExamRoomTicket({ token: "", secret: DEFAULT_DEV_AUTH_SECRET })).toEqual({
      ok: false,
      error: "invalid_token",
    });
  });

  it("refuses an expired ticket and honours an explicit clock tolerance", () => {
    const issued = signExamRoomTicket({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: learner,
      purpose: "learner",
      room: "exam-room-1",
      learnerId: "learner_a",
      now: 1_700_000_000,
    });
    expect(verifyExamRoomTicket({ token: issued.ticket, secret: DEFAULT_DEV_AUTH_SECRET, now: 1_700_000_061 })).toEqual({
      ok: false,
      error: "token_expired",
    });
    expect(
      verifyExamRoomTicket({ token: issued.ticket, secret: DEFAULT_DEV_AUTH_SECRET, now: 1_700_000_061, clockToleranceSeconds: 30 }).ok,
    ).toBe(true);
  });

  it("refuses an API token presented as a ticket", () => {
    const token = signAuthToken({
      secret: DEFAULT_DEV_AUTH_SECRET,
      identity: { subject: "learner_a", role: "learner", learnerId: "learner_a" },
    });
    expect(verifyExamRoomTicket({ token, secret: DEFAULT_DEV_AUTH_SECRET })).toEqual({
      ok: false,
      error: "invalid_claims",
    });
  });

  it("refuses a correctly signed ticket whose claims the signer would never write", () => {
    const craft = (payload: Record<string, unknown>): string => {
      const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
      const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
      const signingInput = `${header}.${body}`;
      const signature = createHmac("sha256", DEFAULT_DEV_AUTH_SECRET).update(signingInput, "utf8").digest("base64url");
      return `${signingInput}.${signature}`;
    };
    const base = {
      aud: "openclinxr-exam-room",
      jti: "test-jti-1",
      sub: "learner_a",
      role: "learner",
      learnerId: "learner_a",
      purpose: "learner",
      room: "exam-room-1",
      iat: 1_700_000_000,
      exp: 1_700_000_060,
    };
    const now = 1_700_000_010;
    expect(verifyExamRoomTicket({ token: craft({ ...base, purpose: "observe" }), secret: DEFAULT_DEV_AUTH_SECRET, now })).toEqual({
      ok: false,
      error: "invalid_claims",
    });
    expect(verifyExamRoomTicket({ token: craft({ ...base, purpose: "observer" }), secret: DEFAULT_DEV_AUTH_SECRET, now })).toEqual({
      ok: false,
      error: "invalid_claims",
    });
    const withoutJti: Record<string, unknown> = { ...base };
    delete withoutJti["jti"];
    expect(verifyExamRoomTicket({ token: craft(withoutJti), secret: DEFAULT_DEV_AUTH_SECRET, now })).toEqual({
      ok: false,
      error: "invalid_claims",
    });
    expect(verifyExamRoomTicket({ token: craft({ ...base, aud: "someone-else" }), secret: DEFAULT_DEV_AUTH_SECRET, now })).toEqual({
      ok: false,
      error: "invalid_claims",
    });
  });

  it("rejects empty learner scope and room without leaking the secret", () => {
    expect(() =>
      signExamRoomTicket({
        secret: DEFAULT_DEV_AUTH_SECRET,
        identity: learner,
        purpose: "learner",
        room: "exam-room-1",
        learnerId: "   ",
      }),
    ).toThrow("exam_room_ticket_learner_id_required");
    expect(() =>
      signExamRoomTicket({
        secret: DEFAULT_DEV_AUTH_SECRET,
        identity: learner,
        purpose: "learner",
        room: "  ",
        learnerId: "learner_a",
      }),
    ).toThrow("exam_room_ticket_room_required");
    expect(() =>
      signExamRoomTicket({
        secret: "",
        identity: learner,
        purpose: "learner",
        room: "exam-room-1",
        learnerId: "learner_a",
      }),
    ).toThrow("auth_secret_required");
  });
});

describe("signExamCodeLearnerToken (SIGN3)", () => {
  const SECRET = "exam-code-token-test-secret-0123456789";

  function craftApiToken(payload: Record<string, unknown>, secret: string = SECRET): string {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const signingInput = `${header}.${body}`;
    const signature = createHmac("sha256", secret).update(signingInput, "utf8").digest("base64url");
    return `${signingInput}.${signature}`;
  }

  it("signs a learner token carrying the exam scope and verifies it back", () => {
    const issued = signExamCodeLearnerToken({
      secret: SECRET,
      learnerId: "learner_random_1",
      examFormId: "form_openclinxr_pilot_001",
      examCodeId: "code_public_1",
      ttlSeconds: 3600,
      now: 1_700_000_000,
    });
    expect(issued.expiresAt).toBe(1_700_003_600);
    const payload = JSON.parse(Buffer.from(issued.token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
    expect(payload).toMatchObject({
      sub: "learner_random_1",
      role: "learner",
      learnerId: "learner_random_1",
      examFormId: "form_openclinxr_pilot_001",
      examCodeId: "code_public_1",
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    });
    expect(payload["aud"]).toBeUndefined();
    expect(verifyAuthToken({ token: issued.token, secret: SECRET, now: 1_700_000_100 })).toEqual({
      ok: true,
      identity: {
        subject: "learner_random_1",
        role: "learner",
        learnerId: "learner_random_1",
        examFormId: "form_openclinxr_pilot_001",
        examCodeId: "code_public_1",
      },
      expiresAt: 1_700_003_600,
    });
  });

  it("refuses a lifetime over 12 hours or under one second", () => {
    const base = { secret: SECRET, learnerId: "l1", examFormId: "form_1", examCodeId: "code_1" };
    expect(() => signExamCodeLearnerToken({ ...base, ttlSeconds: 12 * 3600 + 1 })).toThrow("exam_code_token_ttl_invalid");
    expect(() => signExamCodeLearnerToken({ ...base, ttlSeconds: 0 })).toThrow("exam_code_token_ttl_invalid");
    expect(() => signExamCodeLearnerToken({ ...base, ttlSeconds: 1.5 })).toThrow("exam_code_token_ttl_invalid");
    expect(signExamCodeLearnerToken({ ...base, ttlSeconds: 12 * 3600, now: 100 }).expiresAt).toBe(100 + 12 * 3600);
  });

  it("requires learner, exam form and code id", () => {
    const base = { secret: SECRET, learnerId: "l1", examFormId: "form_1", examCodeId: "code_1", ttlSeconds: 60 };
    expect(() => signExamCodeLearnerToken({ ...base, learnerId: "  " })).toThrow("exam_code_token_learner_id_required");
    expect(() => signExamCodeLearnerToken({ ...base, examFormId: "" })).toThrow("exam_code_token_exam_form_id_required");
    expect(() => signExamCodeLearnerToken({ ...base, examCodeId: " " })).toThrow("exam_code_token_exam_code_id_required");
  });

  it("refuses half a scope, a faculty token carrying a scope, and unknown claim shapes", () => {
    const now = 1_700_000_010;
    const base = { sub: "l1", role: "learner", learnerId: "l1", iat: 1_700_000_000, exp: 1_700_003_600 };
    expect(verifyAuthToken({ token: craftApiToken({ ...base, examFormId: "form_1" }), secret: SECRET, now })).toEqual({ ok: false, error: "invalid_claims" });
    expect(verifyAuthToken({ token: craftApiToken({ ...base, examCodeId: "code_1" }), secret: SECRET, now })).toEqual({ ok: false, error: "invalid_claims" });
    expect(verifyAuthToken({ token: craftApiToken({ ...base, role: "faculty", examFormId: "form_1", examCodeId: "code_1" }), secret: SECRET, now })).toEqual({ ok: false, error: "invalid_claims" });
    expect(verifyAuthToken({ token: craftApiToken({ ...base, examFormId: " ", examCodeId: "code_1" }), secret: SECRET, now })).toEqual({ ok: false, error: "invalid_claims" });
    expect(verifyAuthToken({ token: craftApiToken({ ...base, examFormId: "form_1", examCodeId: "code_1" }), secret: SECRET, now: 1_700_004_000 })).toEqual({ ok: false, error: "token_expired" });
  });

  it("keeps ordinary tokens unchanged: no scope claims, no scope on the identity", () => {
    const verified = verifyAuthToken({
      token: signAuthToken({ secret: SECRET, identity: { subject: "faculty_1", role: "faculty" }, issuedAt: 1_700_000_000 }),
      secret: SECRET,
      now: 1_700_000_010,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.identity.examFormId).toBeUndefined();
      expect(verified.identity.examCodeId).toBeUndefined();
    }
  });
});
