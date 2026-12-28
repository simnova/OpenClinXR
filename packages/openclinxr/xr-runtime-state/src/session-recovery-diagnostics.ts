/**
 * Pure clinical session reconnect and recovery diagnostics.
 *
 * Tracks the disconnect -> reconnect attempt -> recovered/failed lifecycle with a monotonic
 * clock, a bounded event ring buffer, deterministic (jitter-free) exponential backoff, and
 * a sanitized snapshot. Reason strings are reduced to a small allowlist so caller-supplied
 * errors can never leak tokens, URLs, credentials, or stack traces into diagnostics.
 *
 * No timers, network I/O, or wall-clock dependence beyond the injectable `now` hook.
 */

type ConnectionState = "connected" | "reconnecting" | "degraded" | "failed";

type RecoveryEventType = "disconnect" | "attempt" | "recovered" | "failed";

type RecoveryEvent = {
  type: RecoveryEventType;
  at: number;
  reason?: string;
};

export type SessionRecoveryDiagnosticsOptions = {
  /** Maximum events retained by the bounded ring buffer. Defaults to 50. */
  maxEvents?: number;
  /** Jitter-free exponential backoff base in milliseconds. Defaults to 500. */
  baseBackoffMs?: number;
  /** Jitter-free exponential backoff cap in milliseconds. Defaults to 30_000. */
  maxBackoffMs?: number;
  /** Consecutive failed attempts before state becomes "failed". Defaults to 3. */
  failureThreshold?: number;
  /** Monotonic clock source (ms). Defaults to Date.now; readings are clamped to never go back. */
  now?: () => number;
};

export type SessionRecoveryDiagnostics = {
  recordDisconnect: (reason?: string) => void;
  recordAttempt: () => void;
  recordRecovered: () => void;
  recordFailed: (reason?: string) => void;
  /** Next recommended retry delay: min(maxBackoffMs, baseBackoffMs * 2^consecutiveFailures). */
  nextBackoffMs: () => number;
  getSnapshot: () => {
    state: ConnectionState;
    totalDisconnects: number;
    totalRecoveries: number;
    consecutiveFailures: number;
    meanRecoveryMs: number | null;
    p95RecoveryMs: number | null;
    lastReason: string | null;
    nextBackoffMs: number;
    events: readonly RecoveryEvent[];
  };
};

const DEFAULT_MAX_EVENTS = 50;
const DEFAULT_BASE_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 30_000;
const DEFAULT_FAILURE_THRESHOLD = 3;

/**
 * Safe canonical reason codes. `sanitizeReason` maps arbitrary caller text onto this set and
 * never returns the raw input, so allowlisted values are the only reason strings exposed.
 */
const SAFE_REASONS = new Set([
  "network",
  "timeout",
  "heartbeat",
  "transport",
  "server",
  "client",
  "auth",
  "visibility",
  "manual",
  "unknown",
]);

function sanitizeReason(reason: string | undefined): string | null {
  if (typeof reason !== "string") {
    return null;
  }
  const trimmed = reason.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const normalized = trimmed.toLowerCase();
  if (SAFE_REASONS.has(normalized)) {
    return normalized;
  }
  if (/timed?[ -]?out|timeout/u.test(normalized)) {
    return "timeout";
  }
  if (/heartbeat|keepalive|keep-alive|\bping\b/u.test(normalized)) {
    return "heartbeat";
  }
  if (/auth|unauthori[sz]ed|forbidden|credential|token|401|403/u.test(normalized)) {
    return "auth";
  }
  if (/network|offline|unreachable|dns/u.test(normalized)) {
    return "network";
  }
  if (/visibility|background|foreground|\bhidden\b|suspend/u.test(normalized)) {
    return "visibility";
  }
  if (/server|upstream|500|502|503|504/u.test(normalized)) {
    return "server";
  }
  if (/websocket|socket|\bws\b|transport|closed|disconnect|connection|\bice\b|peer|\brtc\b/u.test(normalized)) {
    return "transport";
  }
  if (/client|400|404|policy|invalid/u.test(normalized)) {
    return "client";
  }
  if (/manual|user|learner/u.test(normalized)) {
    return "manual";
  }
  return "unknown";
}

function positiveIntegerOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

function nonNegativeMsOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function createSessionRecoveryDiagnostics(
  options: SessionRecoveryDiagnosticsOptions = {},
): SessionRecoveryDiagnostics {
  const maxEvents = positiveIntegerOr(options.maxEvents, DEFAULT_MAX_EVENTS);
  const baseBackoffMs = nonNegativeMsOr(options.baseBackoffMs, DEFAULT_BASE_BACKOFF_MS);
  const maxBackoffMs = nonNegativeMsOr(options.maxBackoffMs, DEFAULT_MAX_BACKOFF_MS);
  const failureThreshold = positiveIntegerOr(options.failureThreshold, DEFAULT_FAILURE_THRESHOLD);
  const clock = options.now ?? Date.now;

  let state: ConnectionState = "connected";
  let totalDisconnects = 0;
  let totalRecoveries = 0;
  let consecutiveFailures = 0;
  let activeOutageStartedAt: number | null = null;
  let lastReason: string | null = null;
  let lastTimestamp: number | null = null;

  const eventRing: Array<RecoveryEvent | undefined> = new Array(maxEvents);
  let ringStart = 0;
  let ringSize = 0;
  const recentRecoveryDurations: number[] = [];

  const readMonotonicTimestamp = (): number => {
    const raw = clock();
    const finiteRaw = Number.isFinite(raw) ? raw : (lastTimestamp ?? 0);
    const next = lastTimestamp === null ? finiteRaw : Math.max(lastTimestamp, finiteRaw);
    lastTimestamp = next;
    return next;
  };

  const pushEvent = (event: RecoveryEvent): void => {
    if (ringSize < maxEvents) {
      eventRing[(ringStart + ringSize) % maxEvents] = event;
      ringSize += 1;
      return;
    }
    eventRing[ringStart] = event;
    ringStart = (ringStart + 1) % maxEvents;
  };

  const snapshotEvents = (): RecoveryEvent[] => {
    const copy: RecoveryEvent[] = [];
    for (let i = 0; i < ringSize; i += 1) {
      const event = eventRing[(ringStart + i) % maxEvents];
      if (event !== undefined) {
        copy.push({ ...event });
      }
    }
    return copy;
  };

  const recordReason = (reason: string | undefined): string | null => {
    const sanitized = sanitizeReason(reason);
    if (sanitized !== null) {
      lastReason = sanitized;
    }
    return sanitized;
  };

  const eventFor = (type: RecoveryEventType, at: number, reason: string | null): RecoveryEvent =>
    reason === null ? { type, at } : { type, at, reason };

  const computeNextBackoffMs = (): number => {
    if (baseBackoffMs === 0 || maxBackoffMs === 0) {
      return 0;
    }
    return Math.min(maxBackoffMs, baseBackoffMs * 2 ** consecutiveFailures);
  };

  const recordDisconnect = (reason?: string): void => {
    const at = readMonotonicTimestamp();
    const sanitized = recordReason(reason);
    if (state === "connected" || activeOutageStartedAt === null) {
      totalDisconnects += 1;
      consecutiveFailures = 0;
      activeOutageStartedAt = at;
    }
    state = "reconnecting";
    pushEvent(eventFor("disconnect", at, sanitized));
  };

  const recordAttempt = (): void => {
    const at = readMonotonicTimestamp();
    if (activeOutageStartedAt === null) {
      activeOutageStartedAt = at;
    }
    state = "reconnecting";
    pushEvent(eventFor("attempt", at, null));
  };

  const recordRecovered = (): void => {
    const at = readMonotonicTimestamp();
    const wasDisconnected = state !== "connected" || activeOutageStartedAt !== null;
    if (wasDisconnected) {
      const startedAt = activeOutageStartedAt ?? at;
      const duration = Math.max(0, at - startedAt);
      recentRecoveryDurations.push(duration);
      if (recentRecoveryDurations.length > maxEvents) {
        recentRecoveryDurations.shift();
      }
      totalRecoveries += 1;
      consecutiveFailures = 0;
      activeOutageStartedAt = null;
      state = "connected";
    }
    pushEvent(eventFor("recovered", at, null));
  };

  const recordFailed = (reason?: string): void => {
    const at = readMonotonicTimestamp();
    const sanitized = recordReason(reason);
    if (activeOutageStartedAt === null) {
      activeOutageStartedAt = at;
    }
    consecutiveFailures += 1;
    state = consecutiveFailures >= failureThreshold ? "failed" : "degraded";
    pushEvent(eventFor("failed", at, sanitized));
  };

  const computeRecoveryStats = (): { meanRecoveryMs: number | null; p95RecoveryMs: number | null } => {
    const samples = recentRecoveryDurations.length;
    if (samples === 0) {
      return { meanRecoveryMs: null, p95RecoveryMs: null };
    }
    let sum = 0;
    for (const duration of recentRecoveryDurations) {
      sum += duration;
    }
    const sorted = [...recentRecoveryDurations].sort((a, b) => a - b);
    const p95Index = Math.max(0, Math.min(samples - 1, Math.ceil(samples * 0.95) - 1));
    return {
      meanRecoveryMs: sum / samples,
      p95RecoveryMs: sorted[p95Index] ?? null,
    };
  };

  const getSnapshot = () => {
    const { meanRecoveryMs, p95RecoveryMs } = computeRecoveryStats();
    return {
      state,
      totalDisconnects,
      totalRecoveries,
      consecutiveFailures,
      meanRecoveryMs,
      p95RecoveryMs,
      lastReason,
      nextBackoffMs: computeNextBackoffMs(),
      events: snapshotEvents(),
    };
  };

  return {
    recordDisconnect,
    recordAttempt,
    recordRecovered,
    recordFailed,
    nextBackoffMs: computeNextBackoffMs,
    getSnapshot,
  };
}
