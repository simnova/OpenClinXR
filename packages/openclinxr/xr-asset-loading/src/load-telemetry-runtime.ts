// ---------------------------------------------------------------------------
// Structured XR progressive asset-load & session telemetry (diagnostic only).
// Records load phase events (start / tierReady / fallback / error /
// sessionReady) for progressive humanoid tiers, bundle/asset fetches and
// session readiness, computes elapsed durations and tier hit/fallback
// counts, and exposes a compact serializable snapshot plus a read-only
// diagnostic accessor. Only allowlisted, sanitized fields are ever stored:
// URLs lose query/hash/origin, sensitive-looking values are redacted and
// unknown input keys (tokens, cookies, stacks) are dropped entirely.
// notEvidenceFor clinical validity / scoring / quest or production readiness.
// ---------------------------------------------------------------------------
// Extracted from main.ts: the OpenClinXrBootEvidence type, bootStartedAtMs
// and recordBootPhase (window.__openClinXrBootEvidence, capped at 30) used
// to be composition-root code in main.ts; they now live in the
// createLoadTelemetryRuntime instance. main.ts passes its live window and
// formatUnknownError in as deps and keeps calling recordBootPhase(...);
// legacy boot phases also bridge into structured events here (see
// classifyBootPhase), so package asset loaders feeding recordBootPhase
// (generated_humanoid_asset_loaded etc.) become telemetry with no new call
// sites in the composition root.

export const LOAD_TELEMETRY_SCHEMA_VERSION = "openclinxr.load-telemetry.v1" as const;
export const LOAD_TELEMETRY_DIAGNOSTIC_KEY = "__openClinXrLoadTelemetry" as const;

export type LoadTelemetryEventKind = "start" | "tierReady" | "fallback" | "error" | "sessionReady";
export type LoadTelemetryTierInput = string | number;
export interface LoadTelemetryEventInput {
  phase?: string;
  name?: string;
  assetId?: string;
  id?: string;
  key?: string;
  actorId?: string;
  assetPath?: string;
  path?: string;
  url?: string;
  tier?: LoadTelemetryTierInput;
  requestedTier?: LoadTelemetryTierInput;
  fallbackTier?: LoadTelemetryTierInput;
  reason?: string;
  detail?: string;
  error?: unknown;
  bytes?: number;
  durationMs?: number;
  [extra: string]: unknown;
}
export interface LoadTelemetryEvent {
  kind: LoadTelemetryEventKind;
  phase?: string;
  assetId?: string;
  actorId?: string;
  assetPath?: string;
  tier?: string;
  requestedTier?: string;
  fallbackTier?: string;
  reason?: string;
  detail?: string;
  error?: string;
  bytes?: number;
  atMs: number;
  elapsedMs: number;
  durationMs?: number;
}
export interface OpenClinXrBootEvent { phase: string; atMs: number; error?: string }
export interface OpenClinXrBootEvidence { app: "ui-xr"; events: OpenClinXrBootEvent[] }
export type LoadTelemetryBootEvidence = OpenClinXrBootEvidence;
export interface LoadTelemetrySnapshot {
  schemaVersion: typeof LOAD_TELEMETRY_SCHEMA_VERSION;
  app: "ui-xr";
  startedAtMs: number;
  bootStartedAtMs: number;
  elapsedMs: number;
  durationMs: number;
  sessionReady: boolean;
  sessionReadyElapsedMs: number | null;
  counts: Record<LoadTelemetryEventKind, number> & { total: number };
  startCount: number;
  tierReadyCount: number;
  tierHitCount: number;
  fallbackCount: number;
  errorCount: number;
  sessionReadyCount: number;
  tierHits: Record<string, number>;
  tierReadyByTier: Record<string, number>;
  fallbackByTier: Record<string, number>;
  events: LoadTelemetryEvent[];
  bootEvents: OpenClinXrBootEvent[];
  lastPhase: string | null;
  notEvidenceFor: string[];
}
export type LoadTelemetryDiagnosticAccessor = (() => LoadTelemetrySnapshot) & {
  getSnapshot: () => LoadTelemetrySnapshot;
  readonly snapshot: LoadTelemetrySnapshot;
  readonly schemaVersion: typeof LOAD_TELEMETRY_SCHEMA_VERSION;
};
export interface LoadTelemetryRuntimeDeps {
  nowMs?: () => number;
  startedAtMs?: number;
  formatError?: (error: unknown) => string;
  /** Window-like host: receives __openClinXrBootEvidence and (unless disabled) the diagnostic accessor. */
  target?: Record<string, unknown> | null;
  /** Legacy boot-evidence sink (main.ts passes window.__openClinXrBootEvidence). */
  publishBootEvidence?: (evidence: OpenClinXrBootEvidence) => void;
  /** Bundle load-status helpers below read the selected scenario through this dep. */
  selectedScenarioId?: () => string;
  describeBundleScenarioMatch?: (input: { selectedScenarioId: string; bundleScenarioId: string }) => { matches: boolean; reason?: string };
  storeScenarioId?: (scenarioId: string) => void;
  diagnosticKey?: string;
  attachToTarget?: boolean;
  maxEvents?: number;
  onEvent?: (event: LoadTelemetryEvent) => void;
}

const SENSITIVE_ASSIGNMENT = /\b(token|secret|password|passwd|api[_-]?key|authorization|cookie|credential)\b(\s*[:=]\s*)\S+/giu;
const BEARER_TOKEN = /\bbearer\s+\S+/giu;
const TIER_BY_INDEX: Record<number, string> = { 0: "full", 1: "approach", 2: "room" };
const EVENT_KINDS: readonly LoadTelemetryEventKind[] = ["start", "tierReady", "fallback", "error", "sessionReady"];

function round2(value: number): number { return Number(value.toFixed(2)); }
function sanitizeText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return undefined;
  let text = String(value).trim();
  if (!text) return undefined;
  if (text.includes("://")) { try { text = new URL(text).pathname; } catch { text = text.split("://").pop() ?? text; } }
  text = text.split(/[?#]/u)[0]?.trim() ?? "";
  text = text.replace(SENSITIVE_ASSIGNMENT, "$1$2[redacted]").replace(BEARER_TOKEN, "bearer [redacted]");
  return text ? text.slice(0, max) : undefined;
}
function sanitizePath(value: unknown): string | undefined { return sanitizeText(value, 160); }
function normalizeTier(value: unknown): string | undefined {
  if (typeof value === "number") return Number.isFinite(value) && Number.isInteger(value) && value >= 0 ? (TIER_BY_INDEX[value] ?? `tier${value}`) : undefined;
  const text = sanitizeText(value, 32)?.toLowerCase();
  if (!text) return undefined;
  if (text === "0" || text === "1" || text === "2") return TIER_BY_INDEX[Number(text)];
  return /^[a-z][a-z0-9_-]*$/u.test(text) ? text : undefined;
}
function finiteNonNegative(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : undefined;
  return number !== undefined && Number.isFinite(number) && number >= 0 ? round2(number) : undefined;
}
function isEventKind(value: unknown): value is LoadTelemetryEventKind {
  return typeof value === "string" && (EVENT_KINDS as readonly string[]).includes(value);
}

export function createLoadTelemetryRuntime(deps: LoadTelemetryRuntimeDeps = {}) {
  const nowMs = deps.nowMs ?? (() => performance.now());
  const maxEvents = Math.max(1, Math.floor(deps.maxEvents ?? 120));
  let startedAtMs = round2(deps.startedAtMs ?? nowMs());
  const events: LoadTelemetryEvent[] = [];
  const bootEvents: OpenClinXrBootEvent[] = [];
  const startByKey = new Map<string, number>();
  const tierHits: Record<string, number> = { full: 0, approach: 0, room: 0 };
  const fallbackByTier: Record<string, number> = {};
  let sessionReadyElapsedMs: number | null = null;
  const diagnostics = new WeakSet<object>();

  const elapsedSinceStart = (): number => Math.max(0, round2(nowMs() - startedAtMs));
  function formatError(error: unknown): string {
    let text: string;
    try { text = deps.formatError ? deps.formatError(error) : error instanceof Error ? `${error.name}: ${error.message}` : typeof error === "string" ? error : String(error); }
    catch { text = "unknown_error"; }
    return sanitizeText(text, 160) ?? "unknown_error";
  }
  function normalizeInput(input: LoadTelemetryEventInput | string | undefined): LoadTelemetryEventInput {
    if (typeof input === "string") return { phase: input };
    return input ?? {};
  }
  function eventKey(event: LoadTelemetryEvent): string { return event.assetId ?? event.actorId ?? event.phase ?? ""; }

  function recordEvent(kind: LoadTelemetryEventKind, rawInput?: LoadTelemetryEventInput | string): LoadTelemetryEvent {
    const input = normalizeInput(rawInput);
    const rawNow = nowMs();
    const elapsedMs = Math.max(0, round2(rawNow - startedAtMs));
    const event: LoadTelemetryEvent = { kind, atMs: round2(rawNow), elapsedMs };
    const phase = sanitizeText(input.phase ?? input.name, 96); if (phase) event.phase = phase;
    const assetId = sanitizeText(input.assetId ?? input.id ?? input.key, 96); if (assetId) event.assetId = assetId;
    const actorId = sanitizeText(input.actorId, 96); if (actorId) event.actorId = actorId;
    const assetPath = sanitizePath(input.assetPath ?? input.path ?? input.url); if (assetPath) event.assetPath = assetPath;
    const tier = normalizeTier(input.tier); if (tier) event.tier = tier;
    const requestedTier = normalizeTier(input.requestedTier); if (requestedTier) event.requestedTier = requestedTier;
    const fallbackTier = normalizeTier(input.fallbackTier); if (fallbackTier) event.fallbackTier = fallbackTier;
    const reason = sanitizeText(input.reason, 96); if (reason) event.reason = reason;
    const detail = sanitizeText(input.detail, 96); if (detail) event.detail = detail;
    if (input.error !== undefined) event.error = formatError(input.error);
    const bytes = finiteNonNegative(input.bytes); if (bytes !== undefined) event.bytes = Math.round(bytes);
    const explicitDuration = finiteNonNegative(input.durationMs);
    const key = eventKey(event);
    if (kind === "start") {
      startByKey.set(key, elapsedMs);
    } else {
      const matchedStart = startByKey.get(key);
      const durationMs = explicitDuration ?? round2(Math.max(0, elapsedMs - (matchedStart ?? 0)));
      event.durationMs = durationMs;
      if (matchedStart !== undefined) startByKey.delete(key);
      if (kind === "tierReady") { const tierKey = tier ?? "unknown"; tierHits[tierKey] = (tierHits[tierKey] ?? 0) + 1; }
      if (kind === "fallback") { const tierKey = fallbackTier ?? tier ?? "unknown"; fallbackByTier[tierKey] = (fallbackByTier[tierKey] ?? 0) + 1; }
      if (kind === "sessionReady" && sessionReadyElapsedMs === null) sessionReadyElapsedMs = elapsedMs;
    }
    events.push(event);
    if (events.length > maxEvents) events.splice(0, events.length - maxEvents);
    try { deps.onEvent?.({ ...event }); } catch { /* diagnostics never break the load path */ }
    return { ...event };
  }
  function recordStart(input?: LoadTelemetryEventInput | string): LoadTelemetryEvent { return recordEvent("start", input); }
  function recordTierReady(input?: LoadTelemetryEventInput | string): LoadTelemetryEvent { return recordEvent("tierReady", input); }
  function recordFallback(input?: LoadTelemetryEventInput | string): LoadTelemetryEvent { return recordEvent("fallback", input); }
  function recordError(input?: LoadTelemetryEventInput | string): LoadTelemetryEvent { return recordEvent("error", input); }
  function recordSessionReady(input?: LoadTelemetryEventInput | string): LoadTelemetryEvent { return recordEvent("sessionReady", input); }
  function record(input?: LoadTelemetryEventInput | string): LoadTelemetryEvent {
    const kind = typeof input === "object" && input !== null ? input["kind"] : undefined;
    return recordEvent(isEventKind(kind) ? kind : "start", input);
  }

  // Legacy bridge: boot phase strings from main.ts and the asset-loading
  // package. *_loaded -> tierReady, *_fallback -> fallback, *_failed (or an
  // error outside a fallback outcome) -> error, station_scene_ready ->
  // sessionReady, *_start -> start. Pure progress lines record nothing here.
  function classifyBootPhase(phase: string, error?: unknown): void {
    try {
      if (phase === "station_scene_ready") recordSessionReady({ phase });
      else if (/_fallback/u.test(phase)) recordFallback({ phase, ...(error === undefined ? {} : { error }) });
      else if (/_failed/u.test(phase)) recordError({ phase, ...(error === undefined ? {} : { error }) });
      else if (error !== undefined) recordError({ phase, error });
      else if (/_loaded/u.test(phase)) recordTierReady({ phase });
      else if (/_start/u.test(phase)) recordStart({ phase });
    } catch { /* diagnostics never break the load path */ }
  }
  function recordBootPhase(phase: string, error?: unknown): void {
    const cleanPhase = sanitizeText(phase, 96) ?? "unknown_phase";
    const atMs = elapsedSinceStart();
    bootEvents.push({ phase: cleanPhase, atMs, ...(error === undefined ? {} : { error: formatError(error) }) });
    if (bootEvents.length > 30) bootEvents.splice(0, bootEvents.length - 30);
    const evidence: OpenClinXrBootEvidence = { app: "ui-xr", events: bootEvents.map((event) => ({ ...event })) };
    try { deps.publishBootEvidence?.(evidence); } catch { /* a diagnostics sink must not break the load path */ }
    if (deps.target) {
      try { deps.target["__openClinXrBootEvidence"] = evidence; } catch { /* frozen host: snapshot still tracks boot events */ }
    }
    classifyBootPhase(cleanPhase, error);
  }

  async function trackLoad<T>(input: LoadTelemetryEventInput | string | Promise<T>, promiseOrMeta?: Promise<T> | LoadTelemetryEventInput, maybeMeta?: LoadTelemetryEventInput): Promise<T> {
    let meta: LoadTelemetryEventInput;
    let promise: Promise<T>;
    if (typeof input === "string" || (input !== null && typeof input === "object" && !("then" in input))) {
      meta = { ...normalizeInput(input as LoadTelemetryEventInput | string), ...(maybeMeta ?? (promiseOrMeta !== null && typeof promiseOrMeta === "object" && !("then" in (promiseOrMeta as object)) ? (promiseOrMeta as LoadTelemetryEventInput) : {})) };
      promise = promiseOrMeta as Promise<T>;
    } else {
      meta = normalizeInput((promiseOrMeta as LoadTelemetryEventInput | undefined) ?? {}); if (!meta.phase) meta = { ...meta, phase: "load" };
      promise = input as Promise<T>;
    }
    recordStart(meta);
    try {
      const result = await promise;
      recordTierReady({ ...meta, error: undefined });
      return result;
    } catch (error) {
      recordError({ ...meta, error });
      throw error;
    }
  }

  function getSnapshot(): LoadTelemetrySnapshot {
    const counts = { start: 0, tierReady: 0, fallback: 0, error: 0, sessionReady: 0, total: events.length } as LoadTelemetrySnapshot["counts"];
    for (const event of events) counts[event.kind] += 1;
    const elapsedMs = elapsedSinceStart();
    return {
      schemaVersion: LOAD_TELEMETRY_SCHEMA_VERSION,
      app: "ui-xr",
      startedAtMs,
      bootStartedAtMs: startedAtMs,
      elapsedMs,
      durationMs: elapsedMs,
      sessionReady: sessionReadyElapsedMs !== null,
      sessionReadyElapsedMs,
      counts,
      startCount: counts.start,
      tierReadyCount: counts.tierReady,
      tierHitCount: counts.tierReady,
      fallbackCount: counts.fallback,
      errorCount: counts.error,
      sessionReadyCount: counts.sessionReady,
      tierHits: { ...tierHits },
      tierReadyByTier: { ...tierHits },
      fallbackByTier: { ...fallbackByTier },
      events: events.map((event) => ({ ...event })),
      bootEvents: bootEvents.map((event) => ({ ...event })),
      lastPhase: events.at(-1)?.phase ?? bootEvents.at(-1)?.phase ?? null,
      notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness", "quest_readiness", "production_readiness"],
    };
  }
  function formatStatusLine(): string {
    const snapshot = getSnapshot();
    const extraTiers = Object.entries(snapshot.tierHits).filter(([tier]) => tier !== "full" && tier !== "approach" && tier !== "room").map(([tier, count]) => ` ${tier} ${count}`).join("");
    return `load ${snapshot.elapsedMs}ms; tiers ${snapshot.tierHitCount} (full ${snapshot.tierHits["full"] ?? 0}, approach ${snapshot.tierHits["approach"] ?? 0}, room ${snapshot.tierHits["room"] ?? 0}${extraTiers}); fallback ${snapshot.fallbackCount}; errors ${snapshot.errorCount}; session ${snapshot.sessionReady ? "ready" : "pending"}`;
  }
  function makeDiagnostic(): LoadTelemetryDiagnosticAccessor {
    const diagnostic = Object.assign(() => getSnapshot(), { getSnapshot, schemaVersion: LOAD_TELEMETRY_SCHEMA_VERSION }) as LoadTelemetryDiagnosticAccessor;
    Object.defineProperty(diagnostic, "snapshot", { get: () => getSnapshot(), enumerable: true, configurable: false });
    diagnostics.add(diagnostic);
    return Object.freeze(diagnostic);
  }
  const diagnostic = makeDiagnostic();
  function attachDiagnostic(target?: object | string, key?: string): LoadTelemetryDiagnosticAccessor {
    const host: Record<string, unknown> = (typeof target === "string" ? globalThis : (target ?? globalThis)) as Record<string, unknown>;
    const propertyKey = typeof target === "string" ? target : (key ?? deps.diagnosticKey ?? LOAD_TELEMETRY_DIAGNOSTIC_KEY);
    try {
      const existing = Object.getOwnPropertyDescriptor(host, propertyKey)?.value;
      if (existing !== undefined && (typeof existing === "object" || typeof existing === "function") && existing !== null && diagnostics.has(existing as object)) return existing as LoadTelemetryDiagnosticAccessor;
      Object.defineProperty(host, propertyKey, { value: diagnostic, writable: false, configurable: false, enumerable: true });
    } catch { /* frozen/non-extensible host: caller still receives the accessor */ }
    return diagnostic;
  }
  function reset(): void {
    startedAtMs = round2(nowMs());
    events.length = 0; bootEvents.length = 0; startByKey.clear();
    for (const tier of Object.keys(tierHits)) delete tierHits[tier];
    tierHits["full"] = 0; tierHits["approach"] = 0; tierHits["room"] = 0;
    for (const tier of Object.keys(fallbackByTier)) delete fallbackByTier[tier];
    sessionReadyElapsedMs = null;
    api.bootStartedAtMs = startedAtMs; api.startedAtMs = startedAtMs;
    const emptyEvidence: OpenClinXrBootEvidence = { app: "ui-xr", events: [] };
    try { deps.publishBootEvidence?.(emptyEvidence); } catch { /* ignore failing sink */ }
    if (deps.target) { try { deps.target["__openClinXrBootEvidence"] = emptyEvidence; } catch { /* ignore frozen host */ } }
  }

  // Bundle load-status helpers extracted from main.ts alongside boot timing:
  // whether a fetched bundle matches the selected scenario (and the fallback
  // reason when it does not), static-bundle visual-review admission, and the
  // static bundle path. main.ts injects selectedScenarioId / the match
  // describer / the scenario store as deps and keeps one-line adapters.
  function bundleMatchesSelectedScenario(bundleScenarioId: string): boolean {
    const selectedScenarioId = deps.selectedScenarioId?.() ?? "";
    const match = deps.describeBundleScenarioMatch?.({ selectedScenarioId, bundleScenarioId });
    return match ? match.matches : selectedScenarioId !== "" && selectedScenarioId === bundleScenarioId;
  }
  function bundleFallbackReason(bundleScenarioId: string, source: string): string | null {
    const selectedScenarioId = deps.selectedScenarioId?.() ?? "";
    const match = deps.describeBundleScenarioMatch?.({ selectedScenarioId, bundleScenarioId });
    if (match?.matches || (!match && selectedScenarioId !== "" && selectedScenarioId === bundleScenarioId)) return null;
    return `${source}_scenario_mismatch:${match?.reason ?? `${selectedScenarioId}!=${bundleScenarioId}`}`;
  }
  function shouldUseStaticGeneratedBundleForVisualReview(bundle: { scenarioId: string; identityScope: string; assetStoreKind?: string }): boolean {
    return bundle.scenarioId === (deps.selectedScenarioId?.() ?? "")
      && bundle.identityScope === "learner_runtime_opaque_bundle"
      && bundle.assetStoreKind !== "azure_blob";
  }
  function staticGeneratedBundlePath(): string {
    const scenarioId = deps.selectedScenarioId?.() ?? "";
    deps.storeScenarioId?.(scenarioId);
    return `/xr-assets/generated/${scenarioId}/learner-runtime-bundle.v1.json`;
  }
  function originMs(): number { return startedAtMs; }

  const api = {
    bootStartedAtMs: startedAtMs,
    startedAtMs,
    originMs,
    recordEvent,
    record,
    recordStart,
    start: recordStart,
    recordTierReady,
    tierReady: recordTierReady,
    recordFallback,
    fallback: recordFallback,
    recordError,
    error: recordError,
    recordSessionReady,
    sessionReady: recordSessionReady,
    recordBootPhase,
    trackLoad,
    track: trackLoad,
    trackPromise: trackLoad,
    getSnapshot,
    snapshot: getSnapshot,
    getElapsedMs: elapsedSinceStart,
    elapsedMs: elapsedSinceStart,
    formatStatusLine,
    formatStatus: formatStatusLine,
    attachToWindow: attachDiagnostic,
    attachDiagnosticAccessor: attachDiagnostic,
    attachDiagnostic,
    attachReadOnlyDiagnostic: attachDiagnostic,
    attachReadOnlyAccessor: attachDiagnostic,
    exposeOnWindow: attachDiagnostic,
    diagnostic,
    bundleMatchesSelectedScenario,
    bundleFallbackReason,
    shouldUseStaticGeneratedBundleForVisualReview,
    staticGeneratedBundlePath,
    reset,
  };
  if (deps.target && deps.attachToTarget !== false) attachDiagnostic(deps.target, deps.diagnosticKey);
  return api;
}
export type LoadTelemetryRuntime = ReturnType<typeof createLoadTelemetryRuntime>;
