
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
import { registerAuthoringRoutes, registerBuiltBundleRoutes } from "@openclinxr/rest";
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

/** Route registration surface — one line per domain (routes still inline here are mid-migration). */
function registerAllRoutes(app: ApiApp, ctx: ApiAppContext): void {
  const repoRootProvider: RepoRootProvider = { repoRoot };
  registerPlatformRoutes(app, ctx);

  registerRuntimeEvidenceRoutes(app, ctx);
  registerAdminGraphqlRoutes(app, ctx);
  registerScenarioSceneGenerationRoutes(app, ctx);
  registerExamRoutes(app, ctx);
  registerAuthoringRoutes(app, ctx);
  registerBuiltBundleRoutes(app, ctx);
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
