/**
 * Load telemetry runtime extracted from main.ts: structured progressive
 * load-phase events (start/tierReady/fallback/error/sessionReady), elapsed
 * durations, tier hit/fallback counts, the legacy boot-phase bridge
 * (window.__openClinXrBootEvidence, capped at 30) and a read-only window
 * diagnostic accessor. State lives in the factory instance, so runtimes are
 * isolated and no runtime leaks query tokens or unknown input fields into
 * its snapshot.
 */
import { describe, expect, it, vi } from "vitest";
import { createLoadTelemetryRuntime } from "@xr-asset-loading-lib/load-telemetry";

type LoadTelemetryEvent = ReturnType<ReturnType<typeof createLoadTelemetryRuntime>["getSnapshot"]>["events"][number];

function clock(startAt = 1000) {
  let now = startAt;
  return {
    nowMs: () => now,
    advance: (ms: number) => { now += ms; },
    set: (ms: number) => { now = ms; },
  };
}

describe("load-telemetry-runtime", () => {
  it("starts empty: zero counts, no session, serializable snapshot", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    const snapshot = runtime.getSnapshot();
    expect(snapshot.schemaVersion).toBe("openclinxr.load-telemetry.v1");
    expect(snapshot.app).toBe("ui-xr");
    expect(snapshot.startedAtMs).toBe(1000);
    expect(snapshot.bootStartedAtMs).toBe(1000);
    expect(snapshot.elapsedMs).toBe(0);
    expect(snapshot.sessionReady).toBe(false);
    expect(snapshot.sessionReadyElapsedMs).toBeNull();
    expect(snapshot.counts).toEqual({ start: 0, tierReady: 0, fallback: 0, error: 0, sessionReady: 0, total: 0 });
    expect(snapshot.tierHits).toEqual({ full: 0, approach: 0, room: 0 });
    expect(snapshot.fallbackCount).toBe(0);
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.events).toEqual([]);
    expect(snapshot.bootEvents).toEqual([]);
    expect(snapshot.lastPhase).toBeNull();
    expect(snapshot.notEvidenceFor).toContain("quest_readiness");
    expect(() => JSON.stringify(snapshot)).not.toThrow();
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  it("records start then tierReady with computed duration and tier hit counts per tier", () => {
    const time = clock();
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs });
    runtime.recordStart({ assetId: "patient", phase: "humanoid_load" });
    time.advance(250);
    const ready = runtime.recordTierReady({ assetId: "patient", phase: "humanoid_load", tier: "full" });
    expect(ready.kind).toBe("tierReady");
    expect(ready.elapsedMs).toBe(250);
    expect(ready.durationMs).toBe(250);
    runtime.recordStart({ assetId: "nurse", tier: "approach" });
    time.advance(100);
    runtime.recordTierReady({ assetId: "nurse", tier: "approach" });
    runtime.recordTierReady({ assetId: "spouse", tier: 2 });
    const snapshot = runtime.getSnapshot();
    expect(snapshot.counts).toEqual({ start: 2, tierReady: 3, fallback: 0, error: 0, sessionReady: 0, total: 5 });
    expect(snapshot.tierHits).toEqual({ full: 1, approach: 1, room: 1 });
    expect(snapshot.tierHitCount).toBe(3);
    expect(snapshot.tierReadyCount).toBe(3);
    expect(snapshot.elapsedMs).toBe(350);
    expect(snapshot.events.map((event) => event.kind)).toEqual(["start", "tierReady", "start", "tierReady", "tierReady"]);
    // No matching start: duration is measured from runtime start.
    expect(snapshot.events[4]?.durationMs).toBe(350);
  });

  it("tierReady without a tier counts the total hit but no known tier", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    runtime.recordTierReady({ phase: "generated_humanoid_asset_loaded" });
    const snapshot = runtime.getSnapshot();
    expect(snapshot.tierHitCount).toBe(1);
    expect(snapshot.tierHits).toEqual({ full: 0, approach: 0, room: 0, unknown: 1 });
  });

  it("honours an explicit durationMs and string shorthand inputs", () => {
    const time = clock();
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs });
    runtime.recordStart("humanoid_load");
    time.advance(500);
    const ready = runtime.recordTierReady({ phase: "humanoid_load", tier: "room", durationMs: 42 });
    expect(ready.durationMs).toBe(42);
    expect(ready.elapsedMs).toBe(500);
    expect(runtime.getSnapshot().events[0]).toMatchObject({ kind: "start", phase: "humanoid_load" });
  });

  it("fallback events count by fallback tier (quest sibling -> high tier)", () => {
    const time = clock();
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs });
    runtime.recordStart({ assetId: "patient", requestedTier: "room" });
    time.advance(80);
    runtime.recordFallback({ assetId: "patient", requestedTier: "room", fallbackTier: "high", reason: "quest_tier_unavailable" });
    runtime.recordFallback({ tier: "approach", reason: "catalog_miss" });
    const snapshot = runtime.getSnapshot();
    expect(snapshot.fallbackCount).toBe(2);
    expect(snapshot.counts.fallback).toBe(2);
    expect(snapshot.fallbackByTier).toEqual({ high: 1, approach: 1 });
    expect(snapshot.events[1]).toMatchObject({ kind: "fallback", requestedTier: "room", fallbackTier: "high", reason: "quest_tier_unavailable", durationMs: 80 });
    expect(snapshot.tierHitCount).toBe(0);
  });

  it("error events format Error and string errors without stacks, and count", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    runtime.recordError({ assetId: "hand_mesh", error: new Error("glb_404") });
    runtime.recordError({ phase: "bundle_fetch", error: "plain_reason" });
    const snapshot = runtime.getSnapshot();
    expect(snapshot.errorCount).toBe(2);
    expect(snapshot.events[0]?.error).toContain("glb_404");
    expect(snapshot.events[0]?.error).not.toContain("at ");
    expect(snapshot.events[1]?.error).toBe("plain_reason");
  });

  it("sessionReady records once UX time, counts each record, aliases work", () => {
    const time = clock();
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs });
    time.advance(1200);
    runtime.sessionReady({ phase: "station_scene_ready" });
    time.advance(300);
    runtime.recordSessionReady({ phase: "xr_session_started" });
    const snapshot = runtime.getSnapshot();
    expect(snapshot.sessionReady).toBe(true);
    expect(snapshot.sessionReadyElapsedMs).toBe(1200);
    expect(snapshot.sessionReadyCount).toBe(2);
    expect(snapshot.events[0]?.durationMs).toBe(1200);
    expect(runtime.formatStatusLine()).toContain("session ready");
  });

  it("generic record kinds dispatch, and unknown kinds fall back to start", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    runtime.record({ kind: "tierReady", tier: "full", assetId: "a" });
    runtime.recordEvent("fallback", { assetId: "b", fallbackTier: "approach" });
    runtime.record({ kind: "nonsense", phase: "boot" });
    const snapshot = runtime.getSnapshot();
    expect(snapshot.events.map((event) => event.kind)).toEqual(["tierReady", "fallback", "start"]);
    expect(snapshot.tierHitCount).toBe(1);
    expect(snapshot.fallbackCount).toBe(1);
  });

  it("never leaks sensitive data: URL queries, tokens, cookies and unknown keys are dropped/redacted", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    runtime.recordStart({
      assetId: "patient",
      assetPath: "https://x.test/generated-humanoids/lod/actor/tiers/room.glb?token=SUPERSECRET123&v=2#frag",
      url: "/tiers/approach.glb?apiKey=TOPSECRET456",
      token: "UNKNOWNSECRET789",
      cookie: "session=COOKIESECRET",
      password: "hunter2secret",
      reason: "fetch_failed token=REASONSECRET999 bearer BEARERSECRET000",
      error: new Error("boom token=ERRORSECRET111"),
    });
    runtime.recordError({ error: "authorization=AUTHSECRET222 done", apiKey: "EXTRASECRET333" });
    const serialized = JSON.stringify(runtime.getSnapshot());
    for (const secret of ["SUPERSECRET123", "TOPSECRET456", "UNKNOWNSECRET789", "COOKIESECRET", "hunter2secret", "REASONSECRET999", "BEARERSECRET000", "ERRORSECRET111", "AUTHSECRET222", "EXTRASECRET333", "x.test"]) {
      expect(serialized).not.toContain(secret);
    }
    const [start, failure] = runtime.getSnapshot().events;
    expect(start?.assetPath).toBe("/generated-humanoids/lod/actor/tiers/room.glb");
    expect(start?.reason).toContain("[redacted]");
    expect(start?.error).toContain("[redacted]");
    expect(failure?.error).toContain("[redacted]");
    expect(Object.keys(start ?? {})).not.toContain("token");
    expect(Object.keys(start ?? {})).not.toContain("cookie");
  });

  it("truncates overlong fields and ignores non-finite bytes/durations", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    runtime.recordTierReady({ phase: "p".repeat(200), assetId: "a".repeat(200), bytes: Number.NaN, durationMs: -5, tier: "FULL" });
    const [event] = runtime.getSnapshot().events;
    expect(event?.phase).toHaveLength(96);
    expect(event?.assetId).toHaveLength(96);
    expect(event?.bytes).toBeUndefined();
    expect(event?.tier).toBe("full");
    // Negative explicit duration ignored -> falls back to elapsed since start (0).
    expect(event?.durationMs).toBe(0);
  });

  it("getSnapshot returns an isolated copy: mutating it does not affect the runtime", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    runtime.recordTierReady({ tier: "full", assetId: "patient" });
    const snapshot = runtime.getSnapshot();
    snapshot.counts.tierReady = 99;
    snapshot.tierHits["full"] = 99;
    snapshot.events.push({ kind: "error", atMs: 0, elapsedMs: 0 });
    snapshot.events[0]!.tier = "room";
    const fresh = runtime.getSnapshot();
    expect(fresh.counts.tierReady).toBe(1);
    expect(fresh.tierHits["full"]).toBe(1);
    expect(fresh.events).toHaveLength(1);
    expect(fresh.events[0]?.tier).toBe("full");
  });

  it("instances are isolated", () => {
    const a = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    const b = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    a.recordTierReady({ tier: "full" });
    expect(b.getSnapshot().tierHitCount).toBe(0);
    expect(a.getSnapshot().tierHitCount).toBe(1);
  });

  it("caps retained events at maxEvents while counts reflect retained events", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs, maxEvents: 3 });
    for (let index = 0; index < 5; index += 1) runtime.recordStart({ phase: `phase_${index}` });
    const snapshot = runtime.getSnapshot();
    expect(snapshot.events.map((event) => event.phase)).toEqual(["phase_2", "phase_3", "phase_4"]);
    expect(snapshot.counts.total).toBe(3);
  });

  it("onEvent receives a copy of each event and a throwing listener cannot break recording", () => {
    const seen: LoadTelemetryEvent[] = [];
    const runtime = createLoadTelemetryRuntime({
      nowMs: clock().nowMs,
      onEvent: (event) => { seen.push(event); event.phase = "mutated_by_listener"; if (seen.length === 2) throw new Error("listener_boom"); },
    });
    runtime.recordStart({ phase: "one" });
    runtime.recordTierReady({ phase: "two", tier: "full" });
    runtime.recordSessionReady({ phase: "three" });
    expect(seen).toHaveLength(3);
    expect(runtime.getSnapshot().events.map((event) => event.phase)).toEqual(["one", "two", "three"]);
    expect(runtime.getSnapshot().counts.total).toBe(3);
  });

  it("recordBootPhase preserves legacy window boot evidence (relative atMs, capped 30, formatted error)", () => {
    const time = clock(5000);
    const target: Record<string, unknown> = {};
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs, target, attachToTarget: false });
    for (let index = 0; index < 35; index += 1) {
      time.advance(10);
      runtime.recordBootPhase(`progress_${index}`);
    }
    time.advance(5);
    runtime.recordBootPhase("learner_runtime_asset_bundle_fallback", new Error("api_down"));
    const legacy = target["__openClinXrBootEvidence"] as { app: string; events: Array<{ phase: string; atMs: number; error?: string }> };
    expect(legacy.app).toBe("ui-xr");
    expect(legacy.events).toHaveLength(30);
    expect(legacy.events[0]?.phase).toBe("progress_6");
    expect(legacy.events.at(-1)).toEqual({ phase: "learner_runtime_asset_bundle_fallback", atMs: 355, error: "Error: api_down" });
    expect(runtime.getSnapshot().bootEvents).toEqual(legacy.events);
    expect(runtime.bootStartedAtMs).toBe(5000);
  });

  it("boot phases bridge into structured telemetry: loaded -> tierReady, fallback, failed/error -> error, scene ready -> sessionReady", () => {
    const time = clock();
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs });
    runtime.recordBootPhase("station_scene_start");
    runtime.recordBootPhase("generated_humanoid_asset_loaded");
    runtime.recordBootPhase("generated_equipment_asset_load_failed", new Error("equip_boom"));
    runtime.recordBootPhase("learner_runtime_asset_bundle_fallback", new Error("api_down"));
    runtime.recordBootPhase("learner_runtime_asset_bundle_static_generated_loaded_after_api_fallback", new Error("api_down"));
    runtime.recordBootPhase("controls_ready");
    time.advance(900);
    runtime.recordBootPhase("station_scene_ready");
    const snapshot = runtime.getSnapshot();
    expect(snapshot.events.map((event) => `${event.kind}:${event.phase}`)).toEqual([
      "start:station_scene_start",
      "tierReady:generated_humanoid_asset_loaded",
      "error:generated_equipment_asset_load_failed",
      "fallback:learner_runtime_asset_bundle_fallback",
      "fallback:learner_runtime_asset_bundle_static_generated_loaded_after_api_fallback",
      "sessionReady:station_scene_ready",
    ]);
    expect(snapshot.tierHitCount).toBe(1);
    expect(snapshot.errorCount).toBe(1);
    expect(snapshot.fallbackCount).toBe(2);
    expect(snapshot.sessionReadyElapsedMs).toBe(900);
    // Boot bridge keeps the error text on the fallback that carried one.
    expect(snapshot.events[3]?.error).toContain("api_down");
  });

  it("without a target, recordBootPhase writes nothing to the global object", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    runtime.recordBootPhase("station_scene_start");
    expect((globalThis as Record<string, unknown>)["__openClinXrBootEvidence"]).toBeUndefined();
    expect(runtime.getSnapshot().bootEvents).toHaveLength(1);
  });

  it("trackLoad records start + tierReady on resolve and returns the value", async () => {
    const time = clock();
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs });
    const promise = Promise.resolve("catalog_ready");
    const tracked = runtime.trackLoad({ phase: "body_lod_catalog_index", assetId: "body_lod_catalog_index", tier: "full" }, promise);
    time.advance(60);
    await expect(tracked).resolves.toBe("catalog_ready");
    const snapshot = runtime.getSnapshot();
    expect(snapshot.events.map((event) => event.kind)).toEqual(["start", "tierReady"]);
    expect(snapshot.events[1]).toMatchObject({ durationMs: 60, tier: "full" });
    expect(snapshot.tierHits["full"]).toBe(1);
  });

  it("trackLoad records error and rethrows on reject", async () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    await expect(runtime.trackLoad("asset_fetch", Promise.reject(new Error("fetch_boom")))).rejects.toThrow("fetch_boom");
    const snapshot = runtime.getSnapshot();
    expect(snapshot.events.map((event) => event.kind)).toEqual(["start", "error"]);
    expect(snapshot.errorCount).toBe(1);
    expect(snapshot.events[1]?.error).toContain("fetch_boom");
  });

  it("trackLoad accepts a bare promise with meta as second argument", async () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    await expect(runtime.trackLoad(Promise.resolve(7), { phase: "environment_glb", tier: "approach" })).resolves.toBe(7);
    expect(runtime.getSnapshot().events[0]).toMatchObject({ phase: "environment_glb" });
    expect(runtime.getSnapshot().tierHits["approach"]).toBe(1);
  });

  it("attachDiagnostic installs a read-only accessor: assignment cannot replace it and it returns fresh snapshots", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    runtime.recordTierReady({ tier: "room", assetId: "patient" });
    const target: Record<string, unknown> = {};
    const accessor = runtime.attachToWindow(target);
    expect(Object.keys(target)).toContain("__openClinXrLoadTelemetry");
    expect(target["__openClinXrLoadTelemetry"]).toBe(accessor);
    expect(typeof accessor).toBe("function");
    expect(accessor()).toMatchObject({ tierHitCount: 1, tierHits: { room: 1 } });
    expect(accessor.getSnapshot()).toEqual(runtime.getSnapshot());
    expect(accessor.snapshot.tierHitCount).toBe(1);
    expect(Object.isFrozen(accessor)).toBe(true);
    // Read-only: assignment in strict-mode module code must not replace it.
    expect(() => { target["__openClinXrLoadTelemetry"] = () => "hijacked"; }).toThrow();
    expect(target["__openClinXrLoadTelemetry"]).toBe(accessor);
    // Later telemetry is visible through the same accessor.
    runtime.recordFallback({ assetId: "patient", fallbackTier: "high" });
    expect(accessor().fallbackCount).toBe(1);
    // Re-attaching is idempotent, not an error.
    expect(runtime.attachDiagnostic(target)).toBe(accessor);
  });

  it("attachDiagnostic honours a custom key and a string-key shorthand on globalThis", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    const target: Record<string, unknown> = {};
    runtime.attachReadOnlyDiagnostic(target, "__customLoadTelemetry");
    expect(typeof target["__customLoadTelemetry"]).toBe("function");
    expect(target["__openClinXrLoadTelemetry"]).toBeUndefined();
    runtime.attachDiagnostic("__openClinXrLoadTelemetryForTest");
    try {
      expect(typeof (globalThis as Record<string, unknown>)["__openClinXrLoadTelemetryForTest"]).toBe("function");
    } finally {
      // Non-configurable by design: cleanup is best-effort only.
      Reflect.deleteProperty(globalThis, "__openClinXrLoadTelemetryForTest");
    }
  });

  it("a target dep auto-attaches the diagnostic and writes boot evidence to that target only", () => {
    const target: Record<string, unknown> = {};
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs, target });
    expect(typeof target["__openClinXrLoadTelemetry"]).toBe("function");
    runtime.recordBootPhase("station_scene_start");
    expect(target["__openClinXrBootEvidence"]).toMatchObject({ app: "ui-xr", events: [{ phase: "station_scene_start", atMs: 0 }] });
    expect((globalThis as Record<string, unknown>)["__openClinXrBootEvidence"]).toBeUndefined();
  });

  it("formatStatusLine is a compact deterministic HUD line", () => {
    const time = clock();
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs });
    runtime.recordTierReady({ tier: "full" });
    runtime.recordTierReady({ tier: "quest" });
    runtime.recordFallback({ fallbackTier: "high" });
    runtime.recordError({ error: "x_boom" });
    time.advance(1234);
    expect(runtime.formatStatusLine()).toBe("load 1234ms; tiers 2 (full 1, approach 0, room 0 quest 1); fallback 1; errors 1; session pending");
    runtime.recordSessionReady();
    expect(runtime.formatStatusLine()).toContain("session ready");
  });

  it("reset clears events, counts and session, restarts the clock and clears legacy boot evidence on the target", () => {
    const time = clock();
    const target: Record<string, unknown> = {};
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs, target });
    runtime.recordTierReady({ tier: "full" });
    runtime.recordSessionReady();
    runtime.recordBootPhase("station_scene_ready");
    time.advance(2000);
    runtime.reset();
    const snapshot = runtime.getSnapshot();
    expect(snapshot.startedAtMs).toBe(3000);
    expect(runtime.bootStartedAtMs).toBe(3000);
    expect(snapshot.elapsedMs).toBe(0);
    expect(snapshot.counts.total).toBe(0);
    expect(snapshot.tierHits).toEqual({ full: 0, approach: 0, room: 0 });
    expect(snapshot.sessionReady).toBe(false);
    expect(target["__openClinXrBootEvidence"]).toEqual({ app: "ui-xr", events: [] });
    time.advance(10);
    runtime.recordStart({ phase: "again" });
    expect(runtime.getSnapshot().events[0]?.elapsedMs).toBe(10);
  });

  it("uses a custom formatError dep (sanitized afterwards) and an injected startedAtMs", () => {
    const time = clock(10000);
    const formatError = vi.fn(() => "formatted token=FORMATSECRET42 failure");
    const runtime = createLoadTelemetryRuntime({ nowMs: time.nowMs, startedAtMs: 9000, formatError });
    runtime.recordError({ error: new Error("raw") });
    expect(formatError).toHaveBeenCalledTimes(1);
    const snapshot = runtime.getSnapshot();
    expect(snapshot.startedAtMs).toBe(9000);
    expect(snapshot.elapsedMs).toBe(1000);
    expect(snapshot.events[0]?.error).toContain("formatted");
    expect(JSON.stringify(snapshot)).not.toContain("FORMATSECRET42");
  });

  it("works with the default performance clock", () => {
    const runtime = createLoadTelemetryRuntime();
    runtime.recordStart({ phase: "boot" });
    runtime.recordTierReady({ phase: "boot", tier: "full" });
    const snapshot = runtime.getSnapshot();
    expect(snapshot.bootStartedAtMs).toBeGreaterThanOrEqual(0);
    expect(snapshot.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(snapshot.tierHitCount).toBe(1);
  });

  it("publishBootEvidence receives legacy evidence, originMs mirrors boot start, detail is sanitized, attachDiagnosticAccessor aliases attach", () => {
    const published: unknown[] = [];
    const runtime = createLoadTelemetryRuntime({
      nowMs: clock().nowMs,
      publishBootEvidence: (evidence) => published.push(evidence),
    });
    expect(runtime.originMs()).toBe(1000);
    expect(runtime.originMs()).toBe(runtime.bootStartedAtMs);
    runtime.recordBootPhase("station_scene_start", new Error("boot_boom token=PUBLISHSECRET1"));
    expect(published).toEqual([{ app: "ui-xr", events: [{ phase: "station_scene_start", atMs: 0, error: "Error: boot_boom token=[redacted]" }] }]);
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain("PUBLISHSECRET1");
    runtime.recordFallback({ assetId: "static_generated_bundle", tier: "static_generated_bundle", detail: "static_generated_unavailable?token=DETAILSECRET2" });
    expect(runtime.getSnapshot().events.at(-1)).toMatchObject({ kind: "fallback", detail: "static_generated_unavailable" });
    const target: Record<string, unknown> = {};
    runtime.attachDiagnosticAccessor(target);
    expect(typeof target["__openClinXrLoadTelemetry"]).toBe("function");
  });

  it("bundle load-status helpers: match, fallback reason, visual-review admission and static path via injected deps", () => {
    const selectedScenarioId = vi.fn(() => "ed_chest_pain_priority_v1");
    const describeBundleScenarioMatch = vi.fn((input: { selectedScenarioId: string; bundleScenarioId: string }) =>
      input.selectedScenarioId === input.bundleScenarioId
        ? { matches: true }
        : { matches: false, reason: `bundle ${input.bundleScenarioId} != selected ${input.selectedScenarioId}` });
    const storeScenarioId = vi.fn();
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs, selectedScenarioId, describeBundleScenarioMatch, storeScenarioId });
    expect(runtime.bundleMatchesSelectedScenario("ed_chest_pain_priority_v1")).toBe(true);
    expect(runtime.bundleMatchesSelectedScenario("peds_asthma_parent_anxiety_v1")).toBe(false);
    expect(runtime.bundleFallbackReason("ed_chest_pain_priority_v1", "api_bundle")).toBeNull();
    expect(runtime.bundleFallbackReason("peds_asthma_parent_anxiety_v1", "api_bundle"))
      .toBe("api_bundle_scenario_mismatch:bundle peds_asthma_parent_anxiety_v1 != selected ed_chest_pain_priority_v1");
    expect(runtime.shouldUseStaticGeneratedBundleForVisualReview({ scenarioId: "ed_chest_pain_priority_v1", identityScope: "learner_runtime_opaque_bundle", assetStoreKind: "local" })).toBe(true);
    expect(runtime.shouldUseStaticGeneratedBundleForVisualReview({ scenarioId: "ed_chest_pain_priority_v1", identityScope: "learner_runtime_opaque_bundle", assetStoreKind: "azure_blob" })).toBe(false);
    expect(runtime.shouldUseStaticGeneratedBundleForVisualReview({ scenarioId: "other", identityScope: "learner_runtime_opaque_bundle" })).toBe(false);
    expect(runtime.shouldUseStaticGeneratedBundleForVisualReview({ scenarioId: "ed_chest_pain_priority_v1", identityScope: "other_scope" })).toBe(false);
    expect(runtime.staticGeneratedBundlePath()).toBe("/xr-assets/generated/ed_chest_pain_priority_v1/learner-runtime-bundle.v1.json");
    expect(storeScenarioId).toHaveBeenCalledWith("ed_chest_pain_priority_v1");
    expect(describeBundleScenarioMatch).toHaveBeenCalledWith({ selectedScenarioId: "ed_chest_pain_priority_v1", bundleScenarioId: "ed_chest_pain_priority_v1" });
  });

  it("bundle helpers without injected deps never match and keep the mismatch reason shape", () => {
    const runtime = createLoadTelemetryRuntime({ nowMs: clock().nowMs });
    expect(runtime.bundleMatchesSelectedScenario("ed_chest_pain_priority_v1")).toBe(false);
    expect(runtime.bundleFallbackReason("ed_chest_pain_priority_v1", "local_fixture_fallback"))
      .toBe("local_fixture_fallback_scenario_mismatch:!=ed_chest_pain_priority_v1");
    expect(runtime.shouldUseStaticGeneratedBundleForVisualReview({ scenarioId: "", identityScope: "learner_runtime_opaque_bundle" })).toBe(true);
    expect(runtime.staticGeneratedBundlePath()).toBe("/xr-assets/generated//learner-runtime-bundle.v1.json");
  });
});
