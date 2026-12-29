import { describe, expect, it } from "vitest";
import {
  canReadStationRun,
  DEFAULT_DEV_AUTH_IDENTITY,
  DEFAULT_DEV_AUTH_SECRET,
  hasFacultyAccess,
  parseBearerAuthorization,
  resolveSessionLearnerId,
  signExamRoomTicket,
  verifyAuthToken,
} from "@openclinxr/auth";
import { signAuthToken } from "../test/test-auth-token.js";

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
