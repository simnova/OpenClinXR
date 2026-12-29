/**
 * SIGN2 exam-room ticket gate for the xr-sync rooms (server-side only).
 *
 * The matchmaking static `onAuth(token, options, context)` of each room class
 * runs `authenticateRoomTicket` with the per-server state built in server.ts:
 * ticket-mode servers verify the ticket (signature, audience, expiry, room
 * name, single use) and derive role and learner from its claims, so join
 * options can never widen them. Every refusal throws the same one plain line
 * and is counted per client address; after a few failures in a minute an
 * address is slowed down before its next attempt is even looked at.
 *
 * Ticket-less loopback servers never reach this module for a decision: their
 * static onAuth returns true and the rooms' onJoin keeps the local behaviour.
 * Server-issued seat reservations (station rotation, lobby launch) carry the
 * verified claims as their auth data instead of a fresh ticket, which is how
 * a station move or a lobby launch works without a new sign-in.
 */
import { resolveClientAddressFromForwardedFor, verifyExamRoomTicket } from "@openclinxr/auth";

/** The one plain line a refused join carries back to the client. */
export const ROOM_AUTH_REFUSED_MESSAGE = "You are not signed in for this exam." as const;

/** Verified ticket claims carried as `client.auth` inside the rooms. */
export interface RoomTicketClaims {
  subject: string;
  role: string;
  learnerId: string;
  purpose: "learner" | "observer" | "review";
  room: string;
  jti: string;
  expiresAt: number;
}

/** Per-server ticket state: secret, room name, used ticket ids, failure counter. */
export interface RoomTicketAuthState {
  secret: string | null;
  examRoomName: string;
  usedJti: Map<string, number>;
  failures: Map<string, { windowStartedAtMs: number; count: number }>;
  nowSeconds: () => number;
  /** Hosted servers key failures by the front end's own forwarded entry (the last one). */
  hosted: boolean;
}

const FAILURE_WINDOW_MS = 60_000;
const FAILURE_SLOW_AFTER = 5;
const FAILURE_DELAY_STEP_MS = 250;
const FAILURE_DELAY_MAX_MS = 1_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Build the per-server ticket state (secret null = ticket-less local mode). */
export function createRoomTicketAuth(options: {
  secret: string | null;
  examRoomName: string;
  nowSeconds?: () => number;
  hosted?: boolean;
}): RoomTicketAuthState {
  return {
    secret: options.secret,
    examRoomName: options.examRoomName,
    usedJti: new Map(),
    failures: new Map(),
    nowSeconds: options.nowSeconds ?? (() => Math.floor(Date.now() / 1000)),
    hosted: options.hosted ?? false,
  };
}

/**
 * Failure-counter key for one matchmaking attempt. Locally the framework's
 * resolved client address stands (today's behaviour); hosted, the last
 * forwarded entry wins so an invented first entry cannot rotate the key.
 */
export function roomTicketFailureKey(context: { ip: string | undefined; headers: Headers }, hosted: boolean): string {
  if (hosted) {
    const forwarded = resolveClientAddressFromForwardedFor(context.headers.get("x-forwarded-for"), true);
    if (forwarded !== undefined) {
      return forwarded;
    }
  }
  return context.ip ?? "unknown";
}

/** Structural guard for verified claims carried on a server-side client. */
export function ticketClaimsOf(auth: unknown): RoomTicketClaims | null {
  if (!isRecord(auth)) {
    return null;
  }
  const purpose = auth["purpose"];
  if (purpose !== "learner" && purpose !== "observer" && purpose !== "review") {
    return null;
  }
  const subject = auth["subject"];
  const role = auth["role"];
  const learnerId = auth["learnerId"];
  const room = auth["room"];
  const jti = auth["jti"];
  const expiresAt = auth["expiresAt"];
  if (
    typeof subject !== "string" || subject === ""
    || typeof role !== "string" || role === ""
    || typeof learnerId !== "string" || learnerId === ""
    || typeof room !== "string" || room === ""
    || typeof jti !== "string" || jti === ""
    || typeof expiresAt !== "number" || !Number.isFinite(expiresAt)
  ) {
    return null;
  }
  return { subject, role, learnerId, purpose, room, jti, expiresAt };
}

function optionOf(options: unknown, key: string): unknown {
  return isRecord(options) ? options[key] : undefined;
}

function pruneFailures(state: RoomTicketAuthState, nowMs: number): void {
  for (const [key, entry] of state.failures) {
    if (nowMs - entry.windowStartedAtMs >= FAILURE_WINDOW_MS) {
      state.failures.delete(key);
    }
  }
}

function recordFailure(state: RoomTicketAuthState, key: string): void {
  const nowMs = Date.now();
  pruneFailures(state, nowMs);
  const entry = state.failures.get(key) ?? { windowStartedAtMs: nowMs, count: 0 };
  entry.count += 1;
  state.failures.set(key, entry);
}

function failureDelayMs(state: RoomTicketAuthState, key: string): number {
  pruneFailures(state, Date.now());
  const entry = state.failures.get(key);
  if (entry === undefined || entry.count < FAILURE_SLOW_AFTER) {
    return 0;
  }
  return Math.min(FAILURE_DELAY_MAX_MS, (entry.count - FAILURE_SLOW_AFTER + 1) * FAILURE_DELAY_STEP_MS);
}

/**
 * The ticket is the only source of role and learner. Join options may narrow
 * nothing and widen nothing: the role option must match the purpose, replay
 * and lobby options need a review ticket, and a resume id may only name the
 * ticket's own learner.
 */
function ticketAllowsOptions(claims: RoomTicketClaims, options: unknown, kind: "live" | "replay"): boolean {
  const role = optionOf(options, "role");
  const resumeLearnerId = optionOf(options, "resumeLearnerId");
  const reviewLobby = optionOf(options, "reviewLobby") === true;
  const replayStationId = optionOf(options, "replayStationId");
  if (resumeLearnerId !== undefined && resumeLearnerId !== claims.learnerId) {
    return false;
  }
  if (kind === "live") {
    if (reviewLobby || replayStationId !== undefined) {
      return false;
    }
    if (claims.purpose === "learner") {
      return role === undefined || role === "learner";
    }
    if (claims.purpose === "observer") {
      return (role === undefined || role === "observer") && resumeLearnerId === undefined;
    }
    return false;
  }
  if (claims.purpose !== "review") {
    return false;
  }
  return role === undefined || role === "observer";
}

/**
 * Verify one matchmaking ticket for a live or replay (incl. lobby) room.
 * Resolves with the claims to carry as `client.auth`; throws the one plain
 * refusal line for every failure (missing, bad signature, expired, wrong
 * purpose or room, already used, options wider than the ticket). The ticket
 * and secret never appear in any error.
 */
export async function authenticateRoomTicket(
  state: RoomTicketAuthState,
  token: string | undefined,
  options: unknown,
  kind: "live" | "replay",
  ip: string | undefined,
): Promise<RoomTicketClaims> {
  const key = ip ?? "unknown";
  const refuse = (): never => {
    recordFailure(state, key);
    throw new Error(ROOM_AUTH_REFUSED_MESSAGE);
  };
  const delayMs = failureDelayMs(state, key);
  if (delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  if (state.secret === null || token === undefined || token === "") {
    return refuse();
  }
  const verified = verifyExamRoomTicket({ token, secret: state.secret, now: state.nowSeconds() });
  if (!verified.ok) {
    return refuse();
  }
  const claims: RoomTicketClaims = {
    subject: verified.ticket.subject,
    role: verified.ticket.role,
    learnerId: verified.ticket.learnerId,
    purpose: verified.ticket.purpose,
    room: verified.ticket.room,
    jti: verified.ticket.jti,
    expiresAt: verified.ticket.expiresAt,
  };
  if (claims.room !== state.examRoomName || !ticketAllowsOptions(claims, options, kind)) {
    return refuse();
  }
  const nowSeconds = state.nowSeconds();
  for (const [jti, expiresAt] of state.usedJti) {
    if (expiresAt < nowSeconds) {
      state.usedJti.delete(jti);
    }
  }
  if (state.usedJti.has(claims.jti)) {
    return refuse();
  }
  state.usedJti.set(claims.jti, claims.expiresAt);
  return claims;
}
