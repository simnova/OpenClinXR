/**
 * REST route catalog data: every OpenClinXR REST route id, method, and path.
 * Split from route-catalog.ts; lookup helpers live in route-catalog-lookup.ts.
 */

export type OpenClinXrRestSurface = "control-plane" | "xr-runtime" | "admin-graphql";

export type OpenClinXrRestMethod = "GET" | "POST";

export type OpenClinXrRestRoute = {
  id: string;
  method: OpenClinXrRestMethod;
  path: `/${string}`;
  surface: OpenClinXrRestSurface;
  stationRunScoped: boolean;
  contractBoundary?: {
    posture: "read_only_review_packet";
    providerExecutionAllowed: false;
    runtimeExecutionAllowed: false;
    learnerLaunchAllowed: false;
    questEvidenceRefreshAllowed: false;
  };
};

export const openClinXrRestRoutes = Object.freeze([
  route("health", "GET", "/health", "control-plane"),
  /** Read-only local telemetry snapshot (spans + run/encounter counters). No export/network. */
  route("telemetry-metrics", "GET", "/telemetry/metrics", "control-plane"),
  route("providers-health", "GET", "/providers/health", "control-plane"),
  route("runtime-protocols", "GET", "/runtime/protocols", "control-plane"),
  route("runtime-provider-readiness", "GET", "/runtime/provider-readiness", "control-plane"),
  route("runtime-selection-review-packet", "GET", "/runtime/selection-review-packet", "control-plane", false, {
    posture: "read_only_review_packet",
    providerExecutionAllowed: false,
    runtimeExecutionAllowed: false,
    learnerLaunchAllowed: false,
    questEvidenceRefreshAllowed: false,
  }),
  route("submit-runtime-realism-evidence-input-review", "POST", "/runtime/realism-evidence-input-review-decisions", "control-plane"),
  route("submit-runtime-visual-evidence-attachment", "POST", "/runtime/visual-evidence-attachments", "control-plane"),
  route("learner-runtime-asset-bundle-list", "GET", "/runtime/asset-bundles", "xr-runtime"),
  route("learner-runtime-asset-bundle", "GET", "/runtime/asset-bundles/:bundleId", "xr-runtime"),
  route("realtime-voice-posture", "GET", "/voice/realtime/posture", "xr-runtime"),
  route("admin-graphql-schema", "GET", "/admin/graphql/schema", "admin-graphql"),
  route("admin-graphql-codegen-plan", "GET", "/admin/graphql/codegen-plan", "admin-graphql"),
  route("admin-graphql-documents", "GET", "/admin/graphql/documents", "admin-graphql"),
  route("admin-graphql-execute", "POST", "/admin/graphql", "admin-graphql"),
  route("learner-scenario", "GET", "/scenarios/ed-chest-pain", "control-plane"),
  // Authored-scenario persistence lives under /admin/authored-scenarios so the
  // admin SPA can call it same-origin in both dev (Vite /admin proxy) and a
  // deployed build without colliding with the SPA's own /scenarios pages.
  // The API also mounts the legacy /scenarios paths for existing consumers.
  route("save-authored-scenario", "POST", "/admin/authored-scenarios", "control-plane"),
  route("list-authored-scenarios", "GET", "/admin/authored-scenarios", "control-plane"),
  route("get-authored-scenario", "GET", "/admin/authored-scenarios/:scenarioId", "control-plane"),
  route("submit-scenario-for-review", "POST", "/admin/authored-scenarios/:scenarioId/versions/:version/submit-for-review", "control-plane"),
  route("start-new-scenario-version", "POST", "/admin/authored-scenarios/:scenarioId/versions/:version/start-new-version", "control-plane"),
  route("retire-scenario-version", "POST", "/admin/authored-scenarios/:scenarioId/versions/:version/retire", "control-plane"),
  route("scenario-bank-maturity", "GET", "/scenario-bank/maturity", "control-plane"),
  route("scenario-bank-exam-sequence", "GET", "/scenario-bank/exam-sequence", "control-plane"),
  route("scenario-bank-dynamic-encounter-factory-planning", "GET", "/scenario-bank/dynamic-encounter-factory/planning", "control-plane", false, {
    posture: "read_only_review_packet",
    providerExecutionAllowed: false,
    runtimeExecutionAllowed: false,
    learnerLaunchAllowed: false,
    questEvidenceRefreshAllowed: false,
  }),
  route("scenario-bank-asset-readiness", "GET", "/scenario-bank/assets/readiness", "control-plane"),
  route("scenario-bank-environment-generation-queue", "GET", "/scenario-bank/environments/generation-queue", "control-plane"),
  route("scenario-bank-environment-work-order-queue", "GET", "/scenario-bank/environments/work-orders", "control-plane"),
  route("scenario-bank-scene-generation-pipeline", "GET", "/scenario-bank/scene-generation/pipeline", "control-plane"),
  route("list-scenario-scene-generation-requests", "GET", "/scenario-bank/scene-generation/requests", "control-plane"),
  route("create-scenario-scene-generation-request", "POST", "/scenario-bank/scene-generation/requests", "control-plane"),
  route("submit-scenario-scene-generation-request-review", "POST", "/scenario-bank/scene-generation/requests/:requestId/runtime-asset-review-decisions", "control-plane"),
  route("submit-scenario-scene-generation-materialization-input-review", "POST", "/scenario-bank/scene-generation/requests/:requestId/materialization-input-review-decisions", "control-plane"),
  route("scenario-scene-generation-request-publication-readiness", "GET", "/scenario-bank/scene-generation/requests/:requestId/publication-readiness", "control-plane"),
  route("scenario-asset-readiness", "GET", "/scenarios/ed-chest-pain/assets/readiness", "control-plane"),
  route("scenario-publication-readiness", "POST", "/scenarios/ed-chest-pain/publication-readiness", "control-plane"),
  route("default-exam-blueprint", "GET", "/exam-blueprints/default", "control-plane"),
  route("step2cs-seed-exam-blueprint", "GET", "/exam-blueprints/step2cs-seed", "control-plane"),
  route("step2cs-seed-exam-blueprint-readiness", "GET", "/exam-blueprints/step2cs-seed/readiness", "control-plane"),
  route("step2cs-seed-exam-timing-plan", "GET", "/exam-blueprints/step2cs-seed/timing-plan", "control-plane"),
  route("step2cs-seed-station-run-queue", "GET", "/exam-blueprints/step2cs-seed/station-run-queue", "control-plane"),
  route("list-step2cs-seed-station-run-queue-snapshots", "GET", "/exam-blueprints/step2cs-seed/station-run-queue/snapshots", "control-plane"),
  route("create-step2cs-seed-station-run-queue-snapshot", "POST", "/exam-blueprints/step2cs-seed/station-run-queue/snapshots", "control-plane"),
  route("get-assembled-exam-sealed-record", "GET", "/assembled-exam-runs/:examRunId/sealed-record", "control-plane"),
  route("create-exam-form", "POST", "/exam-forms", "control-plane"),
  route("exam-form-version-drift", "POST", "/exam-forms/version-drift", "control-plane"),
  route("exam-form-rehearsal", "POST", "/exam-forms/rehearsal", "control-plane"),
  route("submit-internal-capability-job", "POST", "/internal/capabilities/:capabilityId/jobs", "control-plane"),
  route("read-internal-capability-job", "GET", "/internal/capabilities/:capabilityId/jobs/:jobId", "control-plane"),
  route("start-session", "POST", "/sessions", "xr-runtime"),
  route("start-encounter", "POST", "/sessions/:stationRunId/start-encounter", "xr-runtime", true),
  route("append-trace-event", "POST", "/sessions/:stationRunId/events", "xr-runtime", true),
  route("record-clinical-action", "POST", "/sessions/:stationRunId/clinical-actions", "xr-runtime", true),
  route("actor-interaction-route", "POST", "/sessions/:stationRunId/actor-interaction-route", "xr-runtime", true),
  route("actor-response", "POST", "/sessions/:stationRunId/actor-response", "xr-runtime", true),
  route("voice-synthesis", "POST", "/sessions/:stationRunId/voice-synthesis", "xr-runtime", true),
  route("submit-note", "POST", "/sessions/:stationRunId/note", "xr-runtime", true),
  route("review-replay-readiness-summary", "GET", "/sessions/:stationRunId/review-replay-readiness", "xr-runtime", true),
  route("review-packet", "GET", "/sessions/:stationRunId/review-packet", "xr-runtime", true),
  route("trace-events", "GET", "/sessions/:stationRunId/trace-events", "xr-runtime", true),
  /** Faculty Q4 score-draft persistence (local review artifact; scoring gates stay false). */
  route("save-faculty-score-draft", "POST", "/sessions/:stationRunId/faculty-score-draft", "control-plane", true),
  /** Faculty Q4 review-decision persistence (local promote/hold only; notEvidenceFor preserved). */
  route("save-faculty-review-decision", "POST", "/sessions/:stationRunId/review-decision", "control-plane", true),
  /** Faculty "what if" alternative beside a recorded attempt (hypothetical; never changes the attempt or its score). */
  route("save-counterfactual-alternative", "POST", "/sessions/:stationRunId/counterfactual-alternatives", "control-plane", true),
  route("list-counterfactual-alternatives", "GET", "/sessions/:stationRunId/counterfactual-alternatives", "control-plane", true),
  /** Faculty compile-lock persistence (local review metadata only; no packet promote). */
  route("save-faculty-compile-lock", "POST", "/internal/faculty-compile-locks", "control-plane"),
  route("list-faculty-compile-locks", "GET", "/internal/faculty-compile-locks", "control-plane"),
  route("get-exam-room", "GET", "/exam-room", "control-plane"),
  /** Exam-room join ticket: the API signs a 60-second ticket for the shared room. */
  route("create-exam-room-ticket", "POST", "/exam-room/tickets", "xr-runtime"),
  /** Exam codes: faculty make and withdraw them; learners sign in with one. */
  route("create-exam-code", "POST", "/exam-codes", "control-plane"),
  route("list-exam-codes", "GET", "/exam-codes", "control-plane"),
  route("sign-in-exam-code", "POST", "/exam-codes/sign-in", "xr-runtime"),
  route("withdraw-exam-code", "POST", "/exam-codes/:codeId/withdraw", "control-plane"),
] as const);

function route<const TId extends string, const TMethod extends OpenClinXrRestMethod, const TPath extends `/${string}`>(
  id: TId,
  method: TMethod,
  path: TPath,
  surface: OpenClinXrRestSurface,
  stationRunScoped = false,
  contractBoundary?: OpenClinXrRestRoute["contractBoundary"],
): Readonly<{
  id: TId;
  method: TMethod;
  path: TPath;
  surface: OpenClinXrRestSurface;
  stationRunScoped: boolean;
  contractBoundary?: OpenClinXrRestRoute["contractBoundary"];
}> {
  return Object.freeze({
    id,
    method,
    path,
    surface,
    stationRunScoped,
    ...(contractBoundary ? { contractBoundary } : {}),
  });
}


export type OpenClinXrRestRouteId = (typeof openClinXrRestRoutes)[number]["id"];

export const openClinXrRestRouteIds = Object.freeze(openClinXrRestRoutes.map((entry) => entry.id));
