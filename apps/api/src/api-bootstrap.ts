import { join } from "node:path";
import { AssetGenerationCapabilityFacade } from "@openclinxr/capability-gateway";
import type { ExamForm } from "@openclinxr/exam-assembly";
import { createDefaultScenarioRuntime, type ScenarioRuntime } from "@openclinxr/scenario-runtime";
import type { Scenario } from "@openclinxr/shared-schemas";
import { createTelemetryRecorder, type TelemetryRecorder } from "@openclinxr/telemetry";
import type { RealtimeVoiceGatewayPostureInput } from "@openclinxr/voice-gateway";
import { createComposedApiApp } from "./app.js";
import {
  type ApiCounterfactualAlternativeRecord,
  type ApiFacultyReviewDecisionRecord,
  type ApiFacultyScoreDraftRecord,
  type ApiPersistenceSink,
  type ApiScenarioReviewDecisionRecord,
  type ApiStationRunQueueSnapshot,
  type ComposedApiApp,
  createOpenClinXrApiProtocolPosture,
  createOpenClinXrApiProtocolPostureFromEnvironment,
  createScenarioRuntimeDurableStoreFromApiPersistence,
  parsePort,
  resolveExamRoomForm,
  type OpenClinXrApiProtocolPosture,
  type OpenClinXrApiProtocolSupport,
} from "@openclinxr/rest";

export type AzureFunctionHttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE" | "OPTIONS" | "HEAD";

export type AzureFunctionHttpTrigger = {
  route: string;
  methods: AzureFunctionHttpMethod[];
};

export type AzureFunctionHttpHandlerSpec = {
  name: string;
  trigger: AzureFunctionHttpTrigger;
};

type ApiInfrastructureServices = {
  scenarioRuntime: ScenarioRuntime;
  apiPersistence: ApiPersistenceSink;
  telemetry: TelemetryRecorder;
  assetGenerationFacade: AssetGenerationCapabilityFacade;
};

type ApiInfrastructureServiceId = keyof ApiInfrastructureServices;

type ApiStartupContext = {
  runtime: ScenarioRuntime;
  persistence: ApiPersistenceSink;
  telemetry: TelemetryRecorder;
  assetGenerationFacade: AssetGenerationCapabilityFacade;
  realtimeVoiceGatewayPosture: RealtimeVoiceGatewayPostureInput;
  apiProtocolPosture: OpenClinXrApiProtocolPosture;
};

type ApiApplicationServices = {
  app: ComposedApiApp;
  fetch: (request: Request) => Response | Promise<Response>;
};

export type StartedOpenClinXrApi = {
  app: ComposedApiApp;
  fetch: (request: Request) => Response | Promise<Response>;
  handlerSpecs: AzureFunctionHttpHandlerSpec[];
  infrastructureServiceIds: ApiInfrastructureServiceId[];
  primaryRuntimeTarget: "bun-hono";
  localFallbackRuntimeTarget: "node-hono";
  protocolSupport: OpenClinXrApiProtocolSupport[];
};

export type NodeServerConfig = {
  fetch: (request: Request) => Response | Promise<Response>;
  port: number;
  /** Loopback in local mode; every interface when hosted. */
  hostname: string;
};

export type BunServerConfig = {
  runtime: "bun-hono";
  fetch: (request: Request) => Response | Promise<Response>;
  port: number;
  hostname: string;
  websocketPath: "/voice/realtime/ws";
  canUpgradeWebSocketRequest: (request: Request) => boolean;
  websocket: BunRealtimeVoiceWebSocketHandler;
  protocolSupport: OpenClinXrApiProtocolSupport[];
};

export type BunRealtimeVoiceWebSocket = {
  data?: {
    audioChunks: number;
    audioBytes: number;
    proxyMode: "local_echo" | "python_backend_proxy";
    backendSocket?: BunRealtimeVoiceBackendWebSocket;
    queuedBackendFrames: Array<string | Uint8Array>;
  };
  send(frame: string | Uint8Array): number;
};

export type BunRealtimeVoiceBackendWebSocket = {
  readyState?: number;
  send(frame: string | Uint8Array): void;
  close(): void;
  addEventListener(type: "open" | "message" | "close" | "error", listener: (event: { data?: unknown; message?: string; error?: unknown }) => void): void;
};

export type BunRealtimeVoiceBackendWebSocketFactory = (url: string) => BunRealtimeVoiceBackendWebSocket;

export type BunRealtimeVoiceWebSocketHandler = {
  open(socket: BunRealtimeVoiceWebSocket): void;
  message(socket: BunRealtimeVoiceWebSocket, message: string | ArrayBuffer | ArrayBufferView): void;
  close(socket: BunRealtimeVoiceWebSocket): void;
};

export type BunServerConfigOptions = {
  port?: number;
  pythonBackendWebSocketUrl?: string;
  backendWebSocketFactory?: BunRealtimeVoiceBackendWebSocketFactory;
};

/** Env bag for the scripted-replies setting (OPENCLINXR_SCRIPTED_REPLIES). */
/** Path prefix the shared exam room lives under on the API host. */
export const EXAM_ROOM_PATH_PREFIX = "/exam-room";

/** Env bag for the shared exam-room hosting switches. */
export type ExamRoomEnvironment = Readonly<{
  [key: string]: string | undefined;
  OPENCLINXR_EXAM_ROOM?: string;
  OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID?: string;
  OPENCLINXR_EXAM_ROOM_TRACE_DIR?: string;
  OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR?: string;
}>;

/** The room runs only when OPENCLINXR_EXAM_ROOM is exactly "1". */
export function examRoomEnabled(environment: ExamRoomEnvironment): boolean {
  return environment["OPENCLINXR_EXAM_ROOM"]?.trim() === "1";
}

/** Exchange checkpoint folder: the setting when given, else exam-room-checkpoints under the working directory; hosted mode requires the setting. */
export function resolveExamRoomCheckpointDir(environment: ExamRoomEnvironment, cwd: string = process.cwd(), hosted = false): string {
  const configured = environment["OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR"]?.trim();
  if (hosted && (configured === undefined || configured.length === 0)) throw new Error("Hosted mode requires OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR to name a folder that survives deployment.");
  return configured !== undefined && configured.length > 0 ? configured : join(cwd, "exam-room-checkpoints");
}

/**
 * Create the form via POST /exam-forms, then restart against the same MongoDB
 * database with OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID set. Memory forms disappear
 * on restart. Older forms without a blueprint snapshot require reassembly.
 * Leave both form settings unset to run the brief room.
 */
export async function resolveExamRoomOptions(environment: ExamRoomEnvironment, persistence: ApiPersistenceSink, hosted: boolean, cwd = process.cwd()) {
  const checkpointDir = resolveExamRoomCheckpointDir(environment, cwd, hosted);
  const id = environment.OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID;
  const traceDir = environment.OPENCLINXR_EXAM_ROOM_TRACE_DIR?.trim();
  if (id === undefined && traceDir === undefined) return { checkpointDir };
  if (!id?.trim()) throw new Error("Missing OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID");
  if (hosted && !traceDir) throw new Error("Hosted mode requires OPENCLINXR_EXAM_ROOM_TRACE_DIR");
  return {
    checkpointDir,
    traceDir: traceDir || join(cwd, "exam-room-traces"),
    ...await resolveExamRoomForm(persistence, id.trim()),
  };
}

export type ScriptedRepliesEnvironment = Readonly<{
  [key: string]: string | undefined;
  OPENCLINXR_SCRIPTED_REPLIES?: string;
}>;

/**
 * Scripted replies are on only when OPENCLINXR_SCRIPTED_REPLIES is "1" or
 * "true". Off by default: stations answer through the model gateway.
 */
export function scriptedRepliesEnabled(environment: ScriptedRepliesEnvironment): boolean {
  const value = environment["OPENCLINXR_SCRIPTED_REPLIES"]?.trim().toLowerCase();
  return value === "1" || value === "true";
}

export type OpenClinXrApiStartupOptions = {
  runtime?: ScenarioRuntime;
  modelGateway?: NonNullable<Parameters<typeof createDefaultScenarioRuntime>[0]>["modelGateway"];
  /** Environment consulted for OPENCLINXR_SCRIPTED_REPLIES; defaults to process.env. */
  scriptedRepliesEnvironment?: ScriptedRepliesEnvironment;
  persistence?: ApiPersistenceSink;
  telemetry?: TelemetryRecorder;
  assetGenerationFacade?: AssetGenerationCapabilityFacade;
  realtimeVoiceGatewayPosture?: RealtimeVoiceGatewayPostureInput;
  apiProtocolPosture?: OpenClinXrApiProtocolPosture;
  protocolPostureEnvironment?: OpenClinXrApiProtocolPostureEnvironment;
  protocolPostureEnvironmentOptions?: OpenClinXrApiProtocolPostureEnvironmentOptions;
};

/** Env bag for Bun voice posture — compatible with NodeJS.ProcessEnv (index signature). */
export type BunRealtimeVoiceGatewayPostureEnvironment = Readonly<{
  [key: string]: string | undefined;
  OPENCLINXR_PYTHON_VOICE_BACKEND_WS_URL?: string;
  OPENCLINXR_PYTHON_VOICE_PROXY_EVIDENCE_FILE?: string;
  OPENCLINXR_PYTHON_VOICE_BACKEND_RUNTIME_EVIDENCE_FILE?: string;
}>;

export type BunRealtimeVoiceGatewayPostureEnvironmentOptions = {
  readEvidenceFile?: (filePath: string) => unknown;
};

export type OpenClinXrApiProtocolPostureEnvironment = Readonly<{
  [key: string]: string | undefined;
  OPENCLINXR_API_BUN_WEBSOCKET_RUNTIME_EVIDENCE_FILE?: string;
  OPENCLINXR_BUN_WEBSOCKET_RUNTIME_EVIDENCE_FILE?: string;
  VITEST?: string;
  NODE_ENV?: string;
}>;

export type OpenClinXrApiProtocolPostureEnvironmentOptions = {
  readEvidenceFile?: (filePath: string) => unknown;
  discoverLatestSmokeEvidence?: boolean;
};

class ApiInfrastructureRegistry {
  private readonly services = new Map<ApiInfrastructureServiceId, ApiInfrastructureServices[ApiInfrastructureServiceId]>();

  registerInfrastructureService<TId extends ApiInfrastructureServiceId>(id: TId, service: ApiInfrastructureServices[TId]): this {
    this.services.set(id, service);
    return this;
  }

  getInfrastructureService<TId extends ApiInfrastructureServiceId>(id: TId): ApiInfrastructureServices[TId] {
    const service = this.services.get(id);
    if (!service) {
      throw new Error(`Infrastructure service not registered: ${id}`);
    }
    return service as ApiInfrastructureServices[TId];
  }

  ids(): ApiInfrastructureServiceId[] {
    return Array.from(this.services.keys());
  }
}

export class OpenClinXrApiStartupBuilder {
  private readonly infrastructureRegistry = new ApiInfrastructureRegistry();
  private contextFactory: (registry: ApiInfrastructureRegistry) => ApiStartupContext = defaultContextFactory;
  private applicationServicesFactory: (context: ApiStartupContext) => ApiApplicationServices = defaultApplicationServicesFactory;
  private readonly handlerSpecs: AzureFunctionHttpHandlerSpec[] = [];

  initializeInfrastructureServices(configure: (registry: ApiInfrastructureRegistry) => void): this {
    configure(this.infrastructureRegistry);
    return this;
  }

  setContext(factory: (registry: ApiInfrastructureRegistry) => ApiStartupContext): this {
    this.contextFactory = factory;
    return this;
  }

  initializeApplicationServices(factory: (context: ApiStartupContext) => ApiApplicationServices): this {
    this.applicationServicesFactory = factory;
    return this;
  }

  registerAzureFunctionHttpHandler(name: string, trigger: AzureFunctionHttpTrigger): this {
    this.handlerSpecs.push({ name, trigger });
    return this;
  }

  startUp(): StartedOpenClinXrApi {
    const context = this.contextFactory(this.infrastructureRegistry);
    const applicationServices = this.applicationServicesFactory(context);
    const protocolPosture = context.apiProtocolPosture;

    return {
      app: applicationServices.app,
      fetch: applicationServices.fetch,
      handlerSpecs: [...this.handlerSpecs],
      infrastructureServiceIds: this.infrastructureRegistry.ids(),
      primaryRuntimeTarget: protocolPosture.primaryRuntimeTarget,
      localFallbackRuntimeTarget: protocolPosture.localFallbackRuntimeTarget,
      protocolSupport: protocolPosture.protocols,
    };
  }
}

export function createOpenClinXrApiStartup(options: OpenClinXrApiStartupOptions = {}): OpenClinXrApiStartupBuilder {
  const persistence = options.persistence ?? createSingleUserMemoryPersistenceSink();
  const scriptedReplies = scriptedRepliesEnabled(
    options.scriptedRepliesEnvironment ?? (process.env as ScriptedRepliesEnvironment),
  );
  const runtime = options.runtime ?? createDefaultScenarioRuntime({
    durableStore: createScenarioRuntimeDurableStoreFromApiPersistence(persistence),
    ...(options.modelGateway ? { modelGateway: options.modelGateway } : {}),
    ...(scriptedReplies ? { scriptedReplies: true } : {}),
  });
  const telemetry = options.telemetry ?? createTelemetryRecorder();
  const assetGenerationFacade = options.assetGenerationFacade ?? new AssetGenerationCapabilityFacade();
  const realtimeVoiceGatewayPosture = options.realtimeVoiceGatewayPosture ?? createDefaultRealtimeVoiceGatewayPostureInput();
  const apiProtocolPosture = options.apiProtocolPosture
    ?? createOpenClinXrApiProtocolPostureFromEnvironment(
      options.protocolPostureEnvironment ?? process.env as OpenClinXrApiProtocolPostureEnvironment,
      options.protocolPostureEnvironmentOptions ?? {},
    );

  return new OpenClinXrApiStartupBuilder()
    .initializeInfrastructureServices((serviceRegistry) => {
      serviceRegistry
        .registerInfrastructureService("scenarioRuntime", runtime)
        .registerInfrastructureService("apiPersistence", persistence)
        .registerInfrastructureService("telemetry", telemetry)
        .registerInfrastructureService("assetGenerationFacade", assetGenerationFacade);
    })
    .setContext((registry) => defaultContextFactory(registry, realtimeVoiceGatewayPosture, apiProtocolPosture))
    .initializeApplicationServices((context) => defaultApplicationServicesFactory(context, scriptedReplies))
    .registerAzureFunctionHttpHandler("graphql-contract", {
      route: "admin/graphql/{*segments}",
      methods: ["GET", "POST", "OPTIONS"],
    })
    .registerAzureFunctionHttpHandler("rest", {
      route: "{*rest}",
      methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS", "HEAD"],
    });
}

 export function createNodeServerConfig(startup: StartedOpenClinXrApi = createOpenClinXrApiStartup().startUp(), options: { port?: number } = {}): NodeServerConfig {
   return {
     fetch: startup.fetch,
     port: options.port ?? parsePort(),
     // The app context already decided local vs hosted at start-up; local
     // mode (dev identity trusted) must never be reachable off-loopback.
     hostname: startup.app.context.auth.hosted ? "0.0.0.0" : "127.0.0.1",
   };
 }

function defaultContextFactory(
  serviceRegistry: ApiInfrastructureRegistry,
  realtimeVoiceGatewayPosture: RealtimeVoiceGatewayPostureInput = createDefaultRealtimeVoiceGatewayPostureInput(),
  apiProtocolPosture: OpenClinXrApiProtocolPosture = createOpenClinXrApiProtocolPosture(),
): ApiStartupContext {
  return {
    runtime: serviceRegistry.getInfrastructureService("scenarioRuntime"),
    persistence: serviceRegistry.getInfrastructureService("apiPersistence"),
    telemetry: serviceRegistry.getInfrastructureService("telemetry"),
    assetGenerationFacade: serviceRegistry.getInfrastructureService("assetGenerationFacade"),
    realtimeVoiceGatewayPosture,
    apiProtocolPosture,
  };
}

function defaultApplicationServicesFactory(context: ApiStartupContext, scriptedReplies = false): ApiApplicationServices {
  const app = createComposedApiApp(context.runtime, context.persistence, {
    telemetry: context.telemetry,
    assetGenerationFacade: context.assetGenerationFacade,
    realtimeVoiceGatewayPosture: context.realtimeVoiceGatewayPosture,
    apiProtocolPosture: context.apiProtocolPosture,
    scriptedReplies,
  });
  return {
    app,
    fetch: (request) => app.app.fetch(request),
  };
}

function createDefaultRealtimeVoiceGatewayPostureInput(): RealtimeVoiceGatewayPostureInput {
  return {
    bunAvailable: false,
    pythonBackendWebSocketUrlConfigured: false,
    pythonBackendDependenciesInstalled: false,
    pythonInferenceRuntimeInstalled: false,
  };
}

function createSingleUserMemoryPersistenceSink(): ApiPersistenceSink {
  const examForms = new Map<string, ExamForm>();
  const stationRunQueueSnapshots = new Map<string, ApiStationRunQueueSnapshot>();
  const scenarioReviewDecisions: ApiScenarioReviewDecisionRecord[] = [];
  /** In-memory durable surfaces for Q4 observability (default single-user sink). */
  const reviewPacketsByStationRunId = new Map<string, Parameters<NonNullable<ApiPersistenceSink["saveReviewPacket"]>>[1]>();
  const actorTurnsByStationRunId = new Map<string, unknown[]>();
  /**
   * Trace events kept per station run for the default single-user sink.
   * Callers pass the full runtime.traceEvents(stationRunId) list each time,
   * so each save replaces the previous list instead of appending.
   */
  const traceEventsByStationRunId = new Map<string, ReturnType<ScenarioRuntime["traceEvents"]>>();
  /** Authored scenario drafts keyed by scenarioId::version (list all; get latest by id). */
  const authoredScenarios = new Map<string, Scenario>();
  /** Faculty score drafts + local review decisions (Q4; gates stay false). */
  const facultyScoreDraftsByStationRunId = new Map<string, ApiFacultyScoreDraftRecord[]>();
  const facultyReviewDecisionsByStationRunId = new Map<string, ApiFacultyReviewDecisionRecord[]>();
  const counterfactualAlternativesByStationRunId = new Map<string, ApiCounterfactualAlternativeRecord[]>();

  return {
    getExamForm: (id) => examForms.get(id),
    saveExamForm: (form) => {
      examForms.set(form.examFormId, form);
    },
    saveStationRunQueueSnapshot: (snapshot) => {
      stationRunQueueSnapshots.set(snapshot.snapshotId, snapshot);
    },
    listStationRunQueueSnapshots: (blueprintId) =>
      Array.from(stationRunQueueSnapshots.values())
        .filter((snapshot) => snapshot.queue.blueprintId === blueprintId)
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)),
    saveScenarioReviewDecision: (record) => {
      scenarioReviewDecisions.push({
        ...record,
        evidenceRefs: [...record.evidenceRefs],
      });
    },
    listScenarioReviewDecisions: () =>
      scenarioReviewDecisions
        .map((record) => ({ ...record, evidenceRefs: [...record.evidenceRefs] }))
        .sort((left, right) => Date.parse(left.reviewedAt) - Date.parse(right.reviewedAt)),
    saveTraceEvents: (stationRunId, events) => {
      traceEventsByStationRunId.set(stationRunId, [...events]);
    },
    loadTraceEvents: (stationRunId) => traceEventsByStationRunId.get(stationRunId),
    saveReviewPacket: (stationRunId, packet) => {
      reviewPacketsByStationRunId.set(stationRunId, packet);
    },
    loadReviewPacket: (stationRunId) => reviewPacketsByStationRunId.get(stationRunId),
    saveActorTurn: (stationRunId, turn) => {
      const turns = actorTurnsByStationRunId.get(stationRunId) ?? [];
      turns.push(turn);
      actorTurnsByStationRunId.set(stationRunId, turns);
    },
    saveAuthoredScenario: (scenario) => {
      authoredScenarios.set(`${scenario.scenarioId}::${scenario.version}`, scenario);
    },
    listAuthoredScenarios: () =>
      Array.from(authoredScenarios.values()).sort(
        (a, b) => a.scenarioId.localeCompare(b.scenarioId) || a.version - b.version,
      ),
    getAuthoredScenario: (scenarioId) => {
      const matches = Array.from(authoredScenarios.values())
        .filter((scenario) => scenario.scenarioId === scenarioId)
        .sort((a, b) => b.version - a.version);
      return matches[0];
    },
    saveFacultyScoreDraft: (record) => {
      const drafts = facultyScoreDraftsByStationRunId.get(record.stationRunId) ?? [];
      drafts.push({
        ...record,
        facultyScoreDraft: {
          ...record.facultyScoreDraft,
          rubricScores: { ...record.facultyScoreDraft.rubricScores },
          notEvidenceFor: [...record.facultyScoreDraft.notEvidenceFor],
        },
        notEvidenceFor: [...record.notEvidenceFor],
      });
      facultyScoreDraftsByStationRunId.set(record.stationRunId, drafts);
    },
    listFacultyScoreDrafts: (stationRunId) =>
      (facultyScoreDraftsByStationRunId.get(stationRunId) ?? []).map((record) => ({
        ...record,
        facultyScoreDraft: {
          ...record.facultyScoreDraft,
          rubricScores: { ...record.facultyScoreDraft.rubricScores },
          notEvidenceFor: [...record.facultyScoreDraft.notEvidenceFor],
        },
        notEvidenceFor: [...record.notEvidenceFor],
      })),
    saveFacultyReviewDecision: (record) => {
      const decisions = facultyReviewDecisionsByStationRunId.get(record.stationRunId) ?? [];
      decisions.push({
        ...record,
        facultyScoreDraft: {
          ...record.facultyScoreDraft,
          rubricScores: { ...record.facultyScoreDraft.rubricScores },
          notEvidenceFor: [...record.facultyScoreDraft.notEvidenceFor],
        },
        notEvidenceFor: [...record.notEvidenceFor],
      });
      facultyReviewDecisionsByStationRunId.set(record.stationRunId, decisions);
    },
    listFacultyReviewDecisions: (stationRunId) =>
      (facultyReviewDecisionsByStationRunId.get(stationRunId) ?? []).map((record) => ({
        ...record,
        facultyScoreDraft: {
          ...record.facultyScoreDraft,
          rubricScores: { ...record.facultyScoreDraft.rubricScores },
          notEvidenceFor: [...record.facultyScoreDraft.notEvidenceFor],
        },
        notEvidenceFor: [...record.notEvidenceFor],
      })),
    saveCounterfactualAlternative: (record) => { const records = counterfactualAlternativesByStationRunId.get(record.stationRunId) ?? []; records.push({ ...record, alternative: { ...record.alternative }, notEvidenceFor: [...record.notEvidenceFor] }); counterfactualAlternativesByStationRunId.set(record.stationRunId, records); },
    listCounterfactualAlternatives: (stationRunId) => (counterfactualAlternativesByStationRunId.get(stationRunId) ?? []).map((record) => ({ ...record, alternative: { ...record.alternative }, notEvidenceFor: [...record.notEvidenceFor] })),
  };
}
