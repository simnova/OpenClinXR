
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  createDefaultScenarioRuntime,
  type ScenarioRuntime,
} from "@openclinxr/scenario-runtime";

import type {
  ApiPersistenceSink,
  ApiAppOptions,
  ComposedApiApp,
} from "@openclinxr/rest";
export type {
  RuntimeTraceEvents,
  RuntimeReviewPacket,
  ApiClinicalEventReviewProjection,
  ApiStationRunQueueSnapshot,
  ApiScenarioReviewerRole,
  ApiScenarioReviewDecisionRecord,
  ApiFacultyScoreDraftRecord,
  ApiFacultyReviewDecisionRecord,
  ApiPersistenceSink,
  ApiScenarioSceneGenerationRequestRecord,
  ApiMaterializationInputReviewDecision,
  ApiMaterializationInputReviewDecisionRecord,
  ApiRuntimeRealismEvidenceInputReviewDecision,
  ApiRuntimeRealismEvidenceInputReviewDecisionRecord,
  ApiRuntimeVisualEvidenceAttachment,
  ApiRuntimeVisualEvidenceAttachmentRecord,
  ApiRuntimeRealismEvidenceAttachmentSummary,
  ApiRuntimeVisualEvidenceAttachmentActionPacket,
  ApiRuntimeVisualEvidenceReplayProjection,
  ApiUiXrRuntimeEvidenceConsumerWorkflowSummary,
  ApiAssetReleaseLadderReplayProjection,
  ApiRuntimeEvidenceCaptureScaffold,
  ApiScenarioReviewGateSummary,
  ApiHumanReviewActionSummary,
  ApiAuthOptions,
  ApiAppOptions,
  ApiAppVariables,
} from "@openclinxr/rest";

import type { ApiAppContext } from "@openclinxr/rest";
import { ApiApplication, type ApiApp } from "@openclinxr/rest";
import { registerReviewRoutes } from "@openclinxr/rest";
import { registerEncounterSessionRoutes } from "@openclinxr/rest";
import { registerSessionRoutes } from "@openclinxr/rest";
import { registerCapabilityJobRoutes } from "@openclinxr/rest";
import { registerAuthoringRoutes } from "@openclinxr/rest";
import { registerDialogueSeedAuthoringRoutes } from "@openclinxr/rest";
import { registerExamRoutes } from "@openclinxr/rest";
import { registerPlatformRoutes } from "@openclinxr/rest";
import { registerRuntimeEvidenceRoutes } from "@openclinxr/rest";
import { registerAdminGraphqlRoutes } from "@openclinxr/rest";
import { registerScenarioSceneGenerationRoutes } from "@openclinxr/rest";
import { registerFacultyCompileLockRoutes } from "@openclinxr/rest";
import { registerAssembledExamReviewRoutes } from "@openclinxr/rest";
import { registerAssembledExamDispositionRoutes } from "@openclinxr/rest";
import { registerAssembledExamRunRoutes } from "@openclinxr/rest";
import { registerEncounterBundlePromotionRoutes } from "@openclinxr/rest";
import { registerWorldCompileRoutes } from "@openclinxr/rest";
import { registerFactoryRunTableRoutes } from "@openclinxr/rest";



/** Narrow optional counter/snapshot surface without coupling callers to concrete recorder type. */


/**
 * Compose the API app.
 *
 * Thin composition root: phases are sequenced by {@link ApiApplication}, feature logic lives in
 * the per-domain route modules. Adding a domain = one line in {@link registerAllRoutes}.
 */
export function createApiApp(
  runtime: ScenarioRuntime = createDefaultScenarioRuntime(),
  persistence: ApiPersistenceSink = {},
  options: ApiAppOptions = {},
): ApiApp {
  return createComposedApiApp(runtime, persistence, options).app;
}

/** Compose the process-owned app together with its ordered lifecycle. */
export function createComposedApiApp(
  runtime: ScenarioRuntime = createDefaultScenarioRuntime(),
  persistence: ApiPersistenceSink = {},
  options: ApiAppOptions = {},
): ComposedApiApp {
  return ApiApplication.create()
    .withContext(runtime, persistence, options)
    .withCoreMiddleware()
    .withRoutes(registerAllRoutes)
    .build();
}

/**
 * Harness-free workspace-root provider for routes that need only `repoRoot` (S7):
 * the production app never loads `@openclinxr/rest-promotion-harness`; only
 * promotion proofs build that bridge.
 */
export type RepoRootProvider = { repoRoot: () => string };

/** Repo root computed from this module's location (apps/api/src → ../../..). */
export function repoRoot(): string {
  return fileURLToPath(new URL("../../..", import.meta.url));
}

/** Inbound request-id is echoed only when it stays inside this log-safe shape. */
const REQUEST_ID_HEADER = "x-request-id";
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Effective request id for one request: echo a safe inbound `X-Request-Id`, otherwise
 * mint a fresh UUID. Unsafe inbound values (wrong characters, >128 chars, empty) are
 * replaced — never echoed — so a spoofed id cannot ride the response as a correlation
 * key or a log-injection vector.
 */
function resolveRequestId(incoming: string | undefined): string {
  return incoming !== undefined && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

/**
 * Observability diagnostics: `X-Request-Id` correlation on every route response plus a
 * structured `GET /api/health` readiness payload. The legacy `GET /health` stays exactly
 * as the platform routes register it.
 *
 * The correlation middleware runs after the handler and stamps the id the handler did not
 * already set (only /api/health sets one), so every response — including 404s — carries a
 * request id. Echo/generation is one resolve call on the inbound header, so the header and
 * any body `requestId` agree.
 */
function registerHealthDiagnostics(app: ApiApp): void {
  app.use("*", async (context, next) => {
    await next();
    if (!context.res.headers.has(REQUEST_ID_HEADER)) {
      context.res.headers.set(REQUEST_ID_HEADER, resolveRequestId(context.req.header(REQUEST_ID_HEADER)));
    }
  });

  app.get("/api/health", (context) => {
    const requestId = resolveRequestId(context.req.header(REQUEST_ID_HEADER));
    context.header(REQUEST_ID_HEADER, requestId);
    context.header("cache-control", "no-store");
    return context.json({
      status: "ok",
      service: "openclinxr-api",
      uptimeSeconds: Math.round(process.uptime() * 1e3) / 1e3,
      timestamp: new Date().toISOString(),
      requestId,
    });
  });
}

/** Route registration surface — one line per domain (routes still inline here are mid-migration). */
function registerAllRoutes(app: ApiApp, ctx: ApiAppContext): void {
  const repoRootProvider: RepoRootProvider = { repoRoot };
  registerHealthDiagnostics(app);
  registerPlatformRoutes(app, ctx);

  registerRuntimeEvidenceRoutes(app, ctx);
  registerAdminGraphqlRoutes(app, ctx);
  registerScenarioSceneGenerationRoutes(app, ctx);
  registerExamRoutes(app, ctx);
  registerAuthoringRoutes(app, ctx);
  registerDialogueSeedAuthoringRoutes(app, ctx);
  registerCapabilityJobRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  registerEncounterSessionRoutes(app, ctx);
  registerReviewRoutes(app, ctx);
  registerFacultyCompileLockRoutes(app, ctx, repoRootProvider.repoRoot);
  registerAssembledExamReviewRoutes(app, ctx);
  registerAssembledExamDispositionRoutes(app, ctx);
  registerAssembledExamRunRoutes(app, ctx);
  registerEncounterBundlePromotionRoutes(app, ctx);
  registerWorldCompileRoutes(app, repoRootProvider);
  registerFactoryRunTableRoutes(app, repoRootProvider);
}
