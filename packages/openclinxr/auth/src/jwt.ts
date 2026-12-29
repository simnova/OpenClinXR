import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { AuthIdentity, AuthRole, VerifyTokenInput, VerifyTokenResult } from "./types.js";

const DEFAULT_CLOCK_TOLERANCE_SECONDS = 30;

/** Audience carried only by exam-room tickets; API tokens never carry an audience. */
const EXAM_ROOM_TICKET_AUDIENCE = "openclinxr-exam-room";

const EXAM_ROOM_TICKET_TTL_SECONDS = 60;

export type ExamRoomTicketPurpose = "learner" | "observer" | "review";

export type SignExamRoomTicketInput = {
  secret: string;
  identity: AuthIdentity;
  purpose: ExamRoomTicketPurpose;
  room: string;
  /** Learner scope for the ticket, resolved by the caller from the identity (never from a request body). */
  learnerId: string;
  /** Optional issued-at override (unix seconds), for tests. */
  now?: number;
};

export type SignExamRoomTicketResult = {
  ticket: string;
  /** Expiry as unix seconds (the `exp` claim), 60 seconds after issue. */
  expiresAt: number;
};

/**
 * Sign a short-lived exam-room ticket (HS256, same construction the API token
 * verifier accepts). Error messages are fixed codes and never include the
 * secret or the ticket.
 */
export function signExamRoomTicket(input: SignExamRoomTicketInput): SignExamRoomTicketResult {
  const secret = requireNonEmptySecret(input.secret);
  const subject = typeof input.identity.subject === "string" ? input.identity.subject.trim() : "";
  if (subject.length === 0) {
    throw new Error("auth_identity_subject_required");
  }
  if (!isAuthRole(input.identity.role)) {
    throw new Error("auth_identity_role_invalid");
  }
  if (!isExamRoomTicketPurpose(input.purpose)) {
    throw new Error("exam_room_ticket_purpose_invalid");
  }
  if ((input.purpose === "observer" || input.purpose === "review") && !hasFacultyAccess(input.identity)) {
    throw new Error("exam_room_ticket_faculty_role_required");
  }
  const room = typeof input.room === "string" ? input.room.trim() : "";
  if (room.length === 0) {
    throw new Error("exam_room_ticket_room_required");
  }
  const learnerId = typeof input.learnerId === "string" ? input.learnerId.trim() : "";
  if (learnerId.length === 0) {
    throw new Error("exam_room_ticket_learner_id_required");
  }
  const iat = input.now ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(iat)) {
    throw new Error("exam_room_ticket_now_invalid");
  }
  const exp = iat + EXAM_ROOM_TICKET_TTL_SECONDS;
  const encodedHeader = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
  const encodedPayload = Buffer.from(
    JSON.stringify({
      aud: EXAM_ROOM_TICKET_AUDIENCE,
      jti: randomUUID(),
      sub: subject,
      role: input.identity.role,
      learnerId,
      purpose: input.purpose,
      room,
      iat,
      exp,
    }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  return { ticket: `${signingInput}.${hmacSha256Base64Url(signingInput, secret)}`, expiresAt: exp };
}

/** Longest lifetime of a learner token issued by an exam code: 12 hours. */
const EXAM_CODE_LEARNER_TOKEN_MAX_TTL_SECONDS = 12 * 60 * 60;

export type SignExamCodeLearnerTokenInput = {
  secret: string;
  /** Random learner id stored on the exam-code record (never the faculty label). */
  learnerId: string;
  /** Exam form the code was made for. */
  examFormId: string;
  /** Public id of the exam code record, so use of the token can re-check withdrawal. */
  examCodeId: string;
  /** Lifetime in seconds; the caller caps it at the code window end and 12 hours. */
  ttlSeconds: number;
  /** Optional issued-at override (unix seconds), for tests. */
  now?: number;
};

export type SignExamCodeLearnerTokenResult = {
  token: string;
  /** Expiry as unix seconds (the `exp` claim). */
  expiresAt: number;
};

/**
 * Sign the API bearer token handed to a learner who signed in with an exam
 * code. It is an ordinary API token (no audience, so the verifier accepts it)
 * plus the exam scope claims; the code and its hash never enter the token.
 * Error messages are fixed codes and never include the secret or the token.
 */
export function signExamCodeLearnerToken(input: SignExamCodeLearnerTokenInput): SignExamCodeLearnerTokenResult {
  const secret = requireNonEmptySecret(input.secret);
  const learnerId = typeof input.learnerId === "string" ? input.learnerId.trim() : "";
  if (learnerId.length === 0) {
    throw new Error("exam_code_token_learner_id_required");
  }
  const examFormId = typeof input.examFormId === "string" ? input.examFormId.trim() : "";
  if (examFormId.length === 0) {
    throw new Error("exam_code_token_exam_form_id_required");
  }
  const examCodeId = typeof input.examCodeId === "string" ? input.examCodeId.trim() : "";
  if (examCodeId.length === 0) {
    throw new Error("exam_code_token_exam_code_id_required");
  }
  if (!Number.isInteger(input.ttlSeconds) || input.ttlSeconds < 1 || input.ttlSeconds > EXAM_CODE_LEARNER_TOKEN_MAX_TTL_SECONDS) {
    throw new Error("exam_code_token_ttl_invalid");
  }
  const iat = input.now ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(iat)) {
    throw new Error("exam_code_token_now_invalid");
  }
  const exp = iat + input.ttlSeconds;
  const encodedHeader = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
  const encodedPayload = Buffer.from(
    JSON.stringify({
      sub: learnerId,
      role: "learner",
      learnerId,
      examFormId,
      examCodeId,
      iat,
      exp,
    }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  return { token: `${signingInput}.${hmacSha256Base64Url(signingInput, secret)}`, expiresAt: exp };
}

function isExamRoomTicketPurpose(value: unknown): value is ExamRoomTicketPurpose {
  return value === "learner" || value === "observer" || value === "review";
}

export type VerifyExamRoomTicketInput = {
  token: string;
  secret: string;
  /** Clock skew tolerance in seconds for expiry (default 0: tickets live 60 seconds). */
  clockToleranceSeconds?: number;
  /** Optional now override (unix seconds). */
  now?: number;
};

/** Claims carried by a verified exam-room ticket. Never includes the ticket itself. */
export type ExamRoomTicketClaims = {
  subject: string;
  role: AuthRole;
  learnerId: string;
  purpose: ExamRoomTicketPurpose;
  room: string;
  jti: string;
  issuedAt: number;
  expiresAt: number;
};

export type VerifyExamRoomTicketResult =
  | { ok: true; ticket: ExamRoomTicketClaims }
  | { ok: false; error: "invalid_token" | "token_expired" | "invalid_claims" };

/**
 * Verify an exam-room ticket: HS256 signature with the shared secret, the
 * exam-room audience, every claim the signer writes, and expiry. A plain API
 * token (no audience) is refused here just as a ticket is refused as an API
 * token. Error codes are fixed and never include the secret or the ticket.
 */
export function verifyExamRoomTicket(input: VerifyExamRoomTicketInput): VerifyExamRoomTicketResult {
  const secret = requireNonEmptySecret(input.secret);
  if (typeof input.token !== "string" || input.token.length === 0) {
    return { ok: false, error: "invalid_token" };
  }
  const parts = input.token.split(".");
  if (parts.length !== 3) {
    return { ok: false, error: "invalid_token" };
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  if (!encodedHeader || !encodedPayload || !encodedSignature) {
    return { ok: false, error: "invalid_token" };
  }
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  if (!safeEqualBase64Url(encodedSignature, hmacSha256Base64Url(signingInput, secret))) {
    return { ok: false, error: "invalid_token" };
  }
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(base64UrlDecodeToString(encodedHeader));
    payload = JSON.parse(base64UrlDecodeToString(encodedPayload));
  } catch {
    return { ok: false, error: "invalid_token" };
  }
  if (!isRecord(header) || header["alg"] !== "HS256" || header["typ"] !== "JWT") {
    return { ok: false, error: "invalid_token" };
  }
  if (!isRecord(payload)) {
    return { ok: false, error: "invalid_claims" };
  }
  if (payload["aud"] !== EXAM_ROOM_TICKET_AUDIENCE) {
    return { ok: false, error: "invalid_claims" };
  }
  const sub = payload["sub"];
  const role = payload["role"];
  const learnerId = payload["learnerId"];
  const purpose = payload["purpose"];
  const room = payload["room"];
  const jti = payload["jti"];
  const iat = payload["iat"];
  const exp = payload["exp"];
  if (typeof sub !== "string" || sub.trim().length === 0) {
    return { ok: false, error: "invalid_claims" };
  }
  if (!isAuthRole(role)) {
    return { ok: false, error: "invalid_claims" };
  }
  if (typeof learnerId !== "string" || learnerId.trim().length === 0) {
    return { ok: false, error: "invalid_claims" };
  }
  if (!isExamRoomTicketPurpose(purpose)) {
    return { ok: false, error: "invalid_claims" };
  }
  if ((purpose === "observer" || purpose === "review") && role === "learner") {
    return { ok: false, error: "invalid_claims" };
  }
  if (typeof room !== "string" || room.trim().length === 0) {
    return { ok: false, error: "invalid_claims" };
  }
  if (typeof jti !== "string" || jti.trim().length === 0) {
    return { ok: false, error: "invalid_claims" };
  }
  if (typeof iat !== "number" || !Number.isFinite(iat)) {
    return { ok: false, error: "invalid_claims" };
  }
  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    return { ok: false, error: "invalid_claims" };
  }
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const tolerance = input.clockToleranceSeconds ?? 0;
  if (now > exp + tolerance) {
    return { ok: false, error: "token_expired" };
  }
  return {
    ok: true,
    ticket: { subject: sub, role, learnerId, purpose, room, jti, issuedAt: iat, expiresAt: exp },
  };
}

/**
 * Verify compact HMAC-SHA256 JWT and extract identity claims.
 */
export function verifyAuthToken(input: VerifyTokenInput): VerifyTokenResult {
  const secret = requireNonEmptySecret(input.secret);
  const parts = input.token.split(".");
  if (parts.length !== 3) {
    return { ok: false, error: "invalid_token" };
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  if (!encodedHeader || !encodedPayload || !encodedSignature) {
    return { ok: false, error: "invalid_token" };
  }

  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expected = hmacSha256Base64Url(signingInput, secret);
  if (!safeEqualBase64Url(encodedSignature, expected)) {
    return { ok: false, error: "invalid_token" };
  }

  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(base64UrlDecodeToString(encodedHeader));
    payload = JSON.parse(base64UrlDecodeToString(encodedPayload));
  } catch {
    return { ok: false, error: "invalid_token" };
  }

  if (!isRecord(header) || header["alg"] !== "HS256" || header["typ"] !== "JWT") {
    return { ok: false, error: "invalid_token" };
  }
  if (!isRecord(payload)) {
    return { ok: false, error: "invalid_claims" };
  }
  // API tokens carry no audience. A token with one (an exam-room ticket) is
  // for the room only and must never be honoured as an API bearer token.
  if (payload["aud"] !== undefined) {
    return { ok: false, error: "invalid_claims" };
  }

  const sub = payload["sub"];
  const role = payload["role"];
  const iat = payload["iat"];
  const exp = payload["exp"];
  const learnerId = payload["learnerId"];

  if (typeof sub !== "string" || sub.trim().length === 0) {
    return { ok: false, error: "invalid_claims" };
  }
  if (!isAuthRole(role)) {
    return { ok: false, error: "invalid_claims" };
  }
  if (typeof iat !== "number" || !Number.isFinite(iat)) {
    return { ok: false, error: "invalid_claims" };
  }
  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    return { ok: false, error: "invalid_claims" };
  }
  if (learnerId !== undefined && (typeof learnerId !== "string" || learnerId.trim().length === 0)) {
    return { ok: false, error: "invalid_claims" };
  }
  if (role === "learner" && (typeof learnerId !== "string" || learnerId.trim().length === 0)) {
    return { ok: false, error: "invalid_claims" };
  }
  // Exam-code scope claims travel as a pair on learner tokens only: a token
  // carrying just one of them (or either on a faculty token) is not a token
  // the exam-code signer would have written.
  const examFormId = payload["examFormId"];
  const examCodeId = payload["examCodeId"];
  if (examFormId !== undefined && (typeof examFormId !== "string" || examFormId.trim().length === 0)) {
    return { ok: false, error: "invalid_claims" };
  }
  if (examCodeId !== undefined && (typeof examCodeId !== "string" || examCodeId.trim().length === 0)) {
    return { ok: false, error: "invalid_claims" };
  }
  if ((examFormId === undefined) !== (examCodeId === undefined)) {
    return { ok: false, error: "invalid_claims" };
  }
  if (examCodeId !== undefined && role !== "learner") {
    return { ok: false, error: "invalid_claims" };
  }

  const now = input.now ?? Math.floor(Date.now() / 1000);
  const skew = input.clockToleranceSeconds ?? DEFAULT_CLOCK_TOLERANCE_SECONDS;
  if (now > exp + skew) {
    return { ok: false, error: "token_expired" };
  }

  const identity: AuthIdentity = {
    subject: sub,
    role,
    ...(typeof learnerId === "string" ? { learnerId } : role === "learner" ? { learnerId: sub } : {}),
    ...(typeof examFormId === "string" && typeof examCodeId === "string" ? { examFormId, examCodeId } : {}),
  };

  return { ok: true, identity, expiresAt: exp };
}

export function parseBearerAuthorization(headerValue: string | undefined | null): string | undefined {
  if (typeof headerValue !== "string") {
    return undefined;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match?.[1];
}

export function hasFacultyAccess(identity: AuthIdentity): boolean {
  return identity.role === "faculty" || identity.role === "admin";
}

export function resolveSessionLearnerId(identity: AuthIdentity, bodyLearnerId?: string): string {
  if (identity.role === "learner") {
    const fromIdentity = identity.learnerId?.trim() || identity.subject.trim();
    return fromIdentity;
  }
  // Faculty/admin: honor explicit body learnerId (including whitespace) so API can 400 on empty.
  if (bodyLearnerId !== undefined) {
    return bodyLearnerId;
  }
  const fromIdentity = identity.learnerId?.trim();
  if (fromIdentity && fromIdentity.length > 0) {
    return fromIdentity;
  }
  return "learner_001";
}

export function canReadStationRun(identity: AuthIdentity, ownerLearnerId: string): boolean {
  if (hasFacultyAccess(identity)) {
    return true;
  }
  const learnerId = identity.learnerId?.trim() || identity.subject.trim();
  return learnerId === ownerLearnerId;
}

function requireNonEmptySecret(secret: string): string {
  if (typeof secret !== "string" || secret.trim().length === 0) {
    throw new Error("auth_secret_required");
  }
  return secret;
}

function isAuthRole(value: unknown): value is AuthRole {
  return value === "learner" || value === "faculty" || value === "admin";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hmacSha256Base64Url(signingInput: string, secret: string): string {
  return createHmac("sha256", secret).update(signingInput, "utf8").digest("base64url");
}

function base64UrlDecodeToString(value: string): string {
  return Buffer.from(value, "base64url").toString("utf8");
}

function safeEqualBase64Url(left: string, right: string): boolean {
  try {
    const leftBuf = Buffer.from(left, "base64url");
    const rightBuf = Buffer.from(right, "base64url");
    if (leftBuf.length !== rightBuf.length) {
      return false;
    }
    return timingSafeEqual(leftBuf, rightBuf);
  } catch {
    return false;
  }
}

/** Internal helper namespace so tree-shakers keep timingSafeEqual path. */
const safe = { equalBase64Url: safeEqualBase64Url };
