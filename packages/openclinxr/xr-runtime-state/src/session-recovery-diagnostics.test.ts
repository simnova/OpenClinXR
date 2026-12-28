import { describe, expect, it } from "vitest";
import {
  createSessionRecoveryDiagnostics,
  type SessionRecoveryDiagnosticsOptions,
} from "./session-recovery-diagnostics.js";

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

function manualClock(initial = 0) {
  let current = initial;
  return {
    now: () => current,
    set(value: number): void {
      current = value;
    },
    advance(ms: number): void {
      current += ms;
    },
  };
}

function createWithClock(
  clock: ReturnType<typeof manualClock>,
  options: Omit<SessionRecoveryDiagnosticsOptions, "now"> = {},
) {
  return createSessionRecoveryDiagnostics({ ...options, now: clock.now });
}

describe("createSessionRecoveryDiagnostics", () => {
  it("starts connected with empty metrics and default deterministic backoff", () => {
    const diagnostics = createSessionRecoveryDiagnostics();
    expect(diagnostics.getSnapshot()).toEqual({
      state: "connected",
      totalDisconnects: 0,
      totalRecoveries: 0,
      consecutiveFailures: 0,
      meanRecoveryMs: null,
      p95RecoveryMs: null,
      lastReason: null,
      nextBackoffMs: 500,
      events: [],
    });
    expect(diagnostics.nextBackoffMs()).toBe(500);

    const configured = createSessionRecoveryDiagnostics({
      baseBackoffMs: 250,
      maxBackoffMs: 1_000,
    });
    expect(configured.nextBackoffMs()).toBe(250);
  });

  it("tracks the disconnect -> attempt -> recovered lifecycle with monotonic timestamps", () => {
    const clock = manualClock(1_000);
    const base = { baseBackoffMs: 100, maxBackoffMs: 1_000 };
    const diagnostics = createWithClock(clock, base);

    clock.set(1_000);
    diagnostics.recordDisconnect("network");
    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "reconnecting",
      totalDisconnects: 1,
      totalRecoveries: 0,
      consecutiveFailures: 0,
      meanRecoveryMs: null,
      p95RecoveryMs: null,
      lastReason: "network",
      nextBackoffMs: base.baseBackoffMs,
    });

    clock.set(1_250);
    diagnostics.recordAttempt();
    expect(diagnostics.getSnapshot().state).toBe("reconnecting");

    clock.set(2_000);
    diagnostics.recordRecovered();
    expect(diagnostics.getSnapshot()).toEqual({
      state: "connected",
      totalDisconnects: 1,
      totalRecoveries: 1,
      consecutiveFailures: 0,
      meanRecoveryMs: 1_000,
      p95RecoveryMs: 1_000,
      lastReason: "network",
      nextBackoffMs: 100,
      events: [
        { type: "disconnect", at: 1_000, reason: "network" },
        { type: "attempt", at: 1_250 },
        { type: "recovered", at: 2_000 },
      ],
    });
  });

  it("degrades after failures, marks failed at the threshold, and resets on recovery", () => {
    const clock = manualClock(10_000);
    const diagnostics = createWithClock(clock, {
      baseBackoffMs: 100,
      maxBackoffMs: 500,
      failureThreshold: 3,
    });

    diagnostics.recordDisconnect("transport");
    expect(diagnostics.nextBackoffMs()).toBe(100);

    diagnostics.recordFailed("timeout");
    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "degraded",
      consecutiveFailures: 1,
      lastReason: "timeout",
      nextBackoffMs: 200,
    });
    expect(diagnostics.nextBackoffMs()).toBe(200);

    diagnostics.recordFailed("timeout");
    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "degraded",
      consecutiveFailures: 2,
      nextBackoffMs: 400,
    });

    diagnostics.recordFailed("upstream 503");
    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "failed",
      consecutiveFailures: 3,
      lastReason: "server",
      nextBackoffMs: 500,
    });

    diagnostics.recordFailed("network");
    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "failed",
      consecutiveFailures: 4,
      lastReason: "network",
      nextBackoffMs: 500,
    });

    diagnostics.recordAttempt();
    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "reconnecting",
      consecutiveFailures: 4,
      nextBackoffMs: 500,
    });

    clock.advance(5_000);
    diagnostics.recordRecovered();
    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "connected",
      totalRecoveries: 1,
      consecutiveFailures: 0,
      meanRecoveryMs: 5_000,
      p95RecoveryMs: 5_000,
      nextBackoffMs: 100,
    });
  });

  it("computes mean and p95 recovery latency over recent recoveries", () => {
    const clock = manualClock(0);
    const diagnostics = createWithClock(clock);
    let cursor = 0;
    for (let i = 1; i <= 20; i += 1) {
      const duration = i * 10;
      clock.set(cursor);
      diagnostics.recordDisconnect("network");
      clock.set(cursor + duration);
      diagnostics.recordRecovered();
      cursor += 1_000;
    }

    const snapshot = diagnostics.getSnapshot();
    expect(snapshot.totalRecoveries).toBe(20);
    expect(snapshot.meanRecoveryMs).toBe(105);
    expect(snapshot.p95RecoveryMs).toBe(190);
  });

  it("badges the ring buffer at maxEvents and keeps only the newest events in order", () => {
    const clock = manualClock(0);
    const diagnostics = createWithClock(clock, { maxEvents: 3 });
      diagnostics.recordDisconnect("network");
      clock.advance(10);
      diagnostics.recordAttempt();
      clock.advance(10);
      diagnostics.recordFailed("timeout");
      clock.advance(10);
      diagnostics.recordAttempt();
      clock.advance(10);
      diagnostics.recordRecovered();

    expect(diagnostics.getSnapshot().events).toEqual([
      { type: "failed", at: 20, reason: "timeout" },
      { type: "attempt", at: 30 },
      { type: "recovered", at: 40 },
    ]);

    const capacityClock = manualClock(0);
    const capacityDiagnostics = createWithClock(capacityClock, { maxEvents: 4 });
    for (let i = 1; i <= 10; i += 1) {
      capacityClock.set(i);
      capacityDiagnostics.recordAttempt();
    }
    expect(capacityDiagnostics.getSnapshot().events.map((event) => event.at)).toEqual([7, 8, 9, 10]);
  });

  it("defaults the ring buffer to 50 events", () => {
    const clock = manualClock(0);
    const diagnostics = createWithClock(clock);
    for (let i = 1; i <= 60; i += 1) {
      clock.set(i);
      diagnostics.recordAttempt();
    }
    const events = diagnostics.getSnapshot().events;
    expect(events).toHaveLength(50);
    expect(events[0]?.at).toBe(11);
    expect(events[49]?.at).toBe(60);
  });

  it("clamps timestamps to stay monotonic even when the clock moves backwards", () => {
    const readings = [100, 80, 90, 120];
    let index = 0;
    const diagnostics = createSessionRecoveryDiagnostics({
      now: () => readings[index++] ?? 120,
    });

    diagnostics.recordDisconnect("network");
    diagnostics.recordAttempt();
    diagnostics.recordFailed("timeout");
    diagnostics.recordRecovered();

    expect(diagnostics.getSnapshot().events.map((event) => event.at)).toEqual([100, 100, 100, 120]);
    expect(diagnostics.getSnapshot().meanRecoveryMs).toBe(20);
    expect(diagnostics.getSnapshot().p95RecoveryMs).toBe(20);

    const rollingClock = manualClock(1_000);
    const rolling = createWithClock(rollingClock);
    rolling.recordDisconnect("network");
    rollingClock.set(400);
    rolling.recordRecovered();
    expect(rolling.getSnapshot().meanRecoveryMs).toBe(0);
    expect(rolling.getSnapshot().p95RecoveryMs).toBe(0);
  });

  it("keeps non-finite clock readings from corrupting durations", () => {
    const readings = [500, Number.NaN, Number.POSITIVE_INFINITY, 700];
    let index = 0;
    const diagnostics = createSessionRecoveryDiagnostics({
      now: () => readings[index++] ?? 700,
    });
    diagnostics.recordDisconnect("network");
    diagnostics.recordAttempt();
    diagnostics.recordFailed("timeout");
    diagnostics.recordRecovered();

    expect(diagnostics.getSnapshot().events.map((event) => event.at)).toEqual([500, 500, 500, 700]);
    expect(diagnostics.getSnapshot().meanRecoveryMs).toBe(200);
  });

  it("sanitizes reasons to an allowlist and leaks no tokens, URLs, or stack traces", () => {
    const clock = manualClock(0);
    const diagnostics = createWithClock(clock);
    expect(diagnostics.getSnapshot().lastReason).toBeNull();

    diagnostics.recordDisconnect("  NETWORK  ");
    expect(diagnostics.getSnapshot().lastReason).toBe("network");

    diagnostics.recordFailed("request timed out after 5000ms");
    expect(diagnostics.getSnapshot().lastReason).toBe("timeout");

    diagnostics.recordFailed("heartbeat missed");
    expect(diagnostics.getSnapshot().lastReason).toBe("heartbeat");

    const sensitiveInputs = [
      "wss://relay.example.com/session?token=supersecret123&peer=abc",
      "TypeError: connect failed at /Users/patrick/app.ts:42:7\n    at ws.connect (net.js:1:1)",
      "Authorization: Bearer sk-live-DO-NOT-LEAK",
      "https://user:pass@example.com/ws?auth=SECRET",
    ];
    for (const input of sensitiveInputs) {
      diagnostics.recordFailed(input);
      const snapshot = diagnostics.getSnapshot();
      expect(snapshot.lastReason).not.toBeNull();
      expect(SAFE_REASONS.has(snapshot.lastReason ?? "")).toBe(true);
      const serialized = JSON.stringify(snapshot);
      for (const forbidden of [
        "supersecret123",
        "sk-live-DO-NOT-LEAK",
        "DO-NOT-LEAK",
        "relay.example.com",
        "user:pass",
        "SECRET",
        "/Users/patrick",
        "TypeError",
        "wss://",
        "https://",
        "app.ts:42",
        "net.js:1:1",
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    }

    const eventReasons = diagnostics
      .getSnapshot()
      .events.flatMap((event) => (event.reason === undefined ? [] : [event.reason]));
    expect(eventReasons.length).toBeGreaterThan(0);
    for (const reason of eventReasons) {
      expect(SAFE_REASONS.has(reason)).toBe(true);
    }

    const previousReason = diagnostics.getSnapshot().lastReason;
    diagnostics.recordDisconnect("");
    diagnostics.recordFailed(undefined);
    expect(diagnostics.getSnapshot().lastReason).toBe(previousReason);
  });

  it("returns defensive snapshot copies that cannot mutate internal state", () => {
    const clock = manualClock(0);
    const diagnostics = createWithClock(clock);
    diagnostics.recordDisconnect("network");
    diagnostics.recordAttempt();

    const first = diagnostics.getSnapshot();
    const mutableEvents = first.events as Array<{ type: string; at: number; reason?: string }>;
    mutableEvents.push({ type: "failed", at: 999 });
    if (mutableEvents[0] !== undefined) {
      mutableEvents[0].reason = "tampered";
    }

    const second = diagnostics.getSnapshot();
    expect(second.events).toEqual([
      { type: "disconnect", at: 0, reason: "network" },
      { type: "attempt", at: 0 },
    ]);
  });

  it("treats repeated disconnect signals within one outage as a single disconnect episode", () => {
    const clock = manualClock(1_000);
    const diagnostics = createWithClock(clock);
    diagnostics.recordDisconnect("network");
    clock.set(1_100);
    diagnostics.recordDisconnect("timeout");
    clock.set(1_500);
    diagnostics.recordRecovered();

    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "connected",
      totalDisconnects: 1,
      totalRecoveries: 1,
      lastReason: "timeout",
      meanRecoveryMs: 500,
      p95RecoveryMs: 500,
    });
  });

  it("does not count a recovery when already connected", () => {
    const clock = manualClock(0);
    const diagnostics = createWithClock(clock);
    diagnostics.recordRecovered();

    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "connected",
      totalDisconnects: 0,
      totalRecoveries: 0,
      meanRecoveryMs: null,
      p95RecoveryMs: null,
    });
  });

  it("supports a failure threshold of one and caps zero backoff deterministically", () => {
    const clock = manualClock(0);
    const diagnostics = createWithClock(clock, {
      baseBackoffMs: 0,
      maxBackoffMs: 1_000,
      failureThreshold: 1,
    });
    diagnostics.recordDisconnect();
    diagnostics.recordFailed("client policy");
    expect(diagnostics.getSnapshot()).toMatchObject({
      state: "failed",
      consecutiveFailures: 1,
      lastReason: "client",
      nextBackoffMs: 0,
    });
    expect(diagnostics.nextBackoffMs()).toBe(0);
  });

  it("is deterministic across instances with identical lifecycle inputs", () => {
    const run = () => {
      const clock = manualClock(5_000);
      const diagnostics = createWithClock(clock, {
        baseBackoffMs: 125,
        maxBackoffMs: 2_000,
        failureThreshold: 2,
      });
      diagnostics.recordDisconnect("network");
      clock.advance(50);
      diagnostics.recordAttempt();
      clock.advance(50);
      diagnostics.recordFailed("timeout");
      clock.advance(50);
      diagnostics.recordAttempt();
      clock.advance(50);
      diagnostics.recordFailed("timeout");
      clock.advance(50);
      diagnostics.recordAttempt();
      clock.advance(50);
      diagnostics.recordRecovered();
      return diagnostics.getSnapshot();
    };

    expect(run()).toEqual(run());
  });
});
