import { createBearerTokenVerifier, DEFAULT_DEV_AUTH_IDENTITY } from "@openclinxr/auth";
import { AssetGenerationCapabilityFacade } from "@openclinxr/capability-gateway";
import type { AdminGraphqlScenario } from "@openclinxr/graphql";
import type { AssembledExamReviewPacket } from "@openclinxr/review-workflow";
import { createDefaultScenarioRuntime, type ScenarioRuntime } from "@openclinxr/scenario-runtime";
import { createTelemetryRecorder, type TelemetryRecorder } from "@openclinxr/telemetry";
import { createDefaultRealtimeVoiceGatewayPostureInput, isRecord } from "./api-support.js";
import type {
  ApiAppOptions,
  ApiExamCodeRecord,
  ApiMaterializationInputReviewDecisionRecord,
  ApiPersistenceSink,
  ApiRuntimeRealismEvidenceInputReviewDecision,
  ApiRuntimeRealismEvidenceInputReviewDecisionRecord,
  ApiRuntimeVisualEvidenceAttachment,
  ApiRuntimeVisualEvidenceAttachmentRecord,
  ApiScenarioSceneGenerationRequestRecord,
} from "./api-types.js";
import { resolveApiAuthPosture } from "./api-auth-posture.js";
import { createOpenClinXrApiProtocolPosture, type OpenClinXrApiProtocolPosture } from "./protocol-support.js";
import type {
  ApiAssembledExamDispositionRecord,
  ApiAssembledExamRunRecord,
} from "./runtime-durable-store.js";
import type { PendingActorMovementEntry } from "./actor-movement-store.js";

/**
 * Typed composition context for the API app (composition-root pattern).
 *
 * Before this existed, every route closed over ~10 `const`/`let` bindings declared inside
 * `createApiApp`, which made the routes impossible to move out of the god-file. Threading an
 * explicit context turns those dependencies — and the shared in-memory state — into a named,
 * typed contract that per-domain route modules receive as a parameter.
 *
 * `state` holds the genuinely mutable single-record fields (previously `let` bindings); the
 * maps/arrays are mutated in place, so they stay readonly references.
 *
 * Adapted from atlantis-cameras-v2 `apps/api/src/icd-api-application.ts` (IcdServices/IcdRuntime).
 */
export type ApiAppContext = {
  readonly runtime: ScenarioRuntime;
  readonly persistence: ApiPersistenceSink;
  /** Scripted-replies setting for per-scenario session runtimes (off by default). */
  readonly scriptedReplies: boolean;
  readonly telemetry: TelemetryRecorder;
  readonly assetGenerationFacade: AssetGenerationCapabilityFacade;
  readonly realtimeVoiceGatewayPosture: ReturnType<typeof createDefaultRealtimeVoiceGatewayPostureInput>;
  readonly apiProtocolPosture: OpenClinXrApiProtocolPosture;
  readonly auth: {
    readonly allowDevDefaultIdentity: boolean;
    readonly hosted: boolean;
    readonly secret: string;
    readonly defaultIdentity: typeof DEFAULT_DEV_AUTH_IDENTITY;
    /** Bearer verifier for this app instance (own HS256 tokens, plus Entra RS256 when configured). */
    readonly bearerVerifier: ReturnType<typeof createBearerTokenVerifier>;
    /** Browser origins answered in hosted mode; empty only in local mode. */
    readonly corsAllowedOrigins: readonly string[];
  };
  /** stationRunId → owner learnerId (attached at session-create). */
  readonly sessionOwners: Map<string, string>;
  /** stationRunId → the exam run whose page may continue its session. */
  readonly sessionExamRuns: Map<string, string>;
  /** examRunId → owner learnerId for assembled-exam review packets. */
  readonly examRunOwners: Map<string, string>;
  /** examRunId → assembled-exam review packet published after durable save. */
  readonly assembledExamReviewPackets: Map<string, AssembledExamReviewPacket>;
  /** examRunId → assembled-exam run aggregate published after durable save. */
  readonly assembledExamRuns: Map<string, ApiAssembledExamRunRecord>;
  /** examRunId → append-only faculty disposition aggregate published after durable save. */
  readonly assembledExamDispositions: Map<string, ApiAssembledExamDispositionRecord>;
  /** stationRunId → ScenarioRuntime for sessions started with a non-default scenarioId. */
  readonly perSessionRuntime: Map<string, ScenarioRuntime>;
  /** PHY12: exam movements started by /actor-response, by movement ref id. */
  readonly actorMovements: Map<string, PendingActorMovementEntry>;
  /** PHY12 fix 10: `stationRunId:actorId` → last side actually delivered. */
  readonly lastRaisedSideByActor: Map<string, "left" | "right">;
  /** PHY12 fix 9: `stationRunId:actorId` → exam-request count (seed input). */
  readonly actorMovementRequestCounts: Map<string, number>;
  /** codeId → exam-code record, memory fallback when the persistence sink has no exam-code store. */
  readonly examCodes: Map<string, ApiExamCodeRecord>;
  readonly adminScenarioOverrides: Map<string, AdminGraphqlScenario>;
  readonly sceneGenerationRequests: ApiScenarioSceneGenerationRequestRecord[];
  readonly runtimeRealismEvidenceInputReviewDecisions: ApiRuntimeRealismEvidenceInputReviewDecision[];
  readonly runtimeVisualEvidenceAttachments: ApiRuntimeVisualEvidenceAttachment[];
  /** Mutable single-record slots (were `let` bindings inside the factory closure). */
  readonly state: {
    runtimeRealismEvidenceInputReviewDecisionRecord: ApiRuntimeRealismEvidenceInputReviewDecisionRecord | undefined;
    runtimeVisualEvidenceAttachmentRecord: ApiRuntimeVisualEvidenceAttachmentRecord | undefined;
  };
  readonly latestMaterializationInputReviewDecisionRecordForScenario: (
    scenarioId: string,
  ) => ApiMaterializationInputReviewDecisionRecord | undefined;
  readonly latestMaterializationInputReviewDecisionRecordForPacket: (
    packet: unknown,
  ) => ApiMaterializationInputReviewDecisionRecord | undefined;
};

/** Resolve options + create the shared in-memory state for one API app instance. */
export function createApiAppContext(
  runtime: ScenarioRuntime = createDefaultScenarioRuntime(),
  persistence: ApiPersistenceSink = {},
  options: ApiAppOptions = {},
): ApiAppContext {
  const sceneGenerationRequests: ApiScenarioSceneGenerationRequestRecord[] = [];

  const latestMaterializationInputReviewDecisionRecordForScenario = (
    scenarioId: string,
  ): ApiMaterializationInputReviewDecisionRecord | undefined =>
    sceneGenerationRequests.find((candidate) =>
      candidate.scenarioId === scenarioId && candidate.materializationInputReviewDecisionRecord
    )?.materializationInputReviewDecisionRecord;

  const latestMaterializationInputReviewDecisionRecordForPacket = (
    packet: unknown,
  ): ApiMaterializationInputReviewDecisionRecord | undefined => {
    if (!isRecord(packet) || typeof packet['selectedScenarioId'] !== "string") return undefined;
    return latestMaterializationInputReviewDecisionRecordForScenario(packet['selectedScenarioId']);
  };

  return {
    runtime,
    persistence,
    scriptedReplies: options.scriptedReplies ?? false,
    telemetry: options.telemetry ?? createTelemetryRecorder(),
    assetGenerationFacade: options.assetGenerationFacade ?? new AssetGenerationCapabilityFacade(),
    realtimeVoiceGatewayPosture:
      options.realtimeVoiceGatewayPosture ?? createDefaultRealtimeVoiceGatewayPostureInput(),
    apiProtocolPosture: options.apiProtocolPosture ?? createOpenClinXrApiProtocolPosture(),
    auth: (() => {
      const posture = resolveApiAuthPosture(process.env, {
        ...(options.auth?.secret !== undefined ? { secret: options.auth.secret } : {}),
        ...(options.auth?.allowDevDefaultIdentity !== undefined
          ? { allowDevDefaultIdentity: options.auth.allowDevDefaultIdentity }
          : {}),
        ...(options.auth?.entra !== undefined ? { entra: options.auth.entra } : {}),
        ...(options.auth?.corsAllowedOrigins !== undefined ? { corsAllowedOrigins: options.auth.corsAllowedOrigins } : {}),
      });
      return {
        allowDevDefaultIdentity: posture.allowDevDefaultIdentity,
        hosted: posture.hosted,
        secret: posture.secret,
        defaultIdentity: options.auth?.defaultIdentity ?? DEFAULT_DEV_AUTH_IDENTITY,
        bearerVerifier: createBearerTokenVerifier({
          secret: posture.secret,
          ...(posture.entra !== undefined ? { entra: posture.entra } : {}),
        }),
        corsAllowedOrigins: posture.corsAllowedOrigins,
      };
    })(),
    sessionOwners: new Map<string, string>(),
    sessionExamRuns: new Map<string, string>(),
    examRunOwners: new Map<string, string>(),
    assembledExamReviewPackets: new Map<string, AssembledExamReviewPacket>(),
    assembledExamRuns: new Map<string, ApiAssembledExamRunRecord>(),
    assembledExamDispositions: new Map<string, ApiAssembledExamDispositionRecord>(),
    perSessionRuntime: new Map<string, ScenarioRuntime>(),
    actorMovements: new Map<string, PendingActorMovementEntry>(),
    lastRaisedSideByActor: new Map<string, "left" | "right">(),
    actorMovementRequestCounts: new Map<string, number>(),
    examCodes: new Map<string, ApiExamCodeRecord>(),
    adminScenarioOverrides: new Map<string, AdminGraphqlScenario>(),
    sceneGenerationRequests,
    runtimeRealismEvidenceInputReviewDecisions: [],
    runtimeVisualEvidenceAttachments: [],
    state: {
      runtimeRealismEvidenceInputReviewDecisionRecord: undefined,
      runtimeVisualEvidenceAttachmentRecord: undefined,
    },
    latestMaterializationInputReviewDecisionRecordForScenario,
    latestMaterializationInputReviewDecisionRecordForPacket,
  };
}
