import { type ExecutionResult, graphql } from "graphql";
import { adminGraphqlFieldResolver, buildAdminGraphqlSchema } from "./schema.js";

export { buildAdminGraphqlSchema, openClinXrAdminSchemaSdl } from "./schema.js";

import type {
  AssetReadiness,
  DurableClinicalEventReviewSummary,
  MutationAppendAssembledExamFacultyDispositionArgs,
  MutationCreateStationRunQueueSnapshotArgs,
  MutationSaveFacultyScoreDraftArgs,
  MutationSubmitScenarioReviewArgs,
  FacultyScenarioCase,
  QueryAssembledExamFacultyDispositionArgs,
  QueryAssetReadinessArgs,
  QueryClinicalEventReviewSummaryArgs,
  QueryFacultyScenarioCaseArgs,
  QueryReviewPacketArgs,
  QueryReviewReplayReadinessSummaryArgs,
  QueryScenarioArgs,
  QueryScenarioReviewDecisionsArgs,
  QueryScenariosArgs,
  QueryStationRunQueueSnapshotsArgs,
  QueryTraceEventsArgs,
  ReviewPacket,
  ReviewReplayReadinessSummary,
  Scenario,
  ScenarioReviewDecisionRecord,
  StationRunQueueSnapshot,
  TraceEvent,
} from "./generated/resolvers.generated.js";

export {
  ReviewDecision as AdminGraphqlReviewDecision,
  ScenarioStatus as AdminGraphqlScenarioStatus,
} from "./generated/resolvers.generated.js";

export type AdminGraphqlScenario = Scenario;

export { createGraphqlCodegenPlan } from "./codegen-plan.js";

type AdminGraphqlExecutionInput = {
  query: string;
  variables?: Record<string, unknown>;
  operationName?: string;
};

export type AdminGraphqlRootValue = {
  assetReadiness?: (
    args: QueryAssetReadinessArgs,
  ) => Promise<AssetReadiness> | AssetReadiness;
  scenario?: (
    args: QueryScenarioArgs,
  ) => Promise<AdminGraphqlScenario | null | undefined> | AdminGraphqlScenario | null | undefined;
  scenarios?: (
    args: QueryScenariosArgs,
  ) => Promise<AdminGraphqlScenario[]> | AdminGraphqlScenario[];
  scenarioReviewDecisions?: (
    args: QueryScenarioReviewDecisionsArgs,
  ) => Promise<ScenarioReviewDecisionRecord[]> | ScenarioReviewDecisionRecord[];
  stationRunQueueSnapshots?: (
    args: QueryStationRunQueueSnapshotsArgs,
  ) => Promise<StationRunQueueSnapshot[]> | StationRunQueueSnapshot[];
  reviewPacket?: (
    args: QueryReviewPacketArgs,
  ) => Promise<ReviewPacket | Record<string, unknown> | null | undefined> | ReviewPacket | Record<string, unknown> | null | undefined;
  clinicalEventReviewSummary?: (
    args: QueryClinicalEventReviewSummaryArgs,
  ) => Promise<DurableClinicalEventReviewSummary> | DurableClinicalEventReviewSummary;
  reviewReplayReadinessSummary?: (
    args: QueryReviewReplayReadinessSummaryArgs,
  ) => Promise<ReviewReplayReadinessSummary> | ReviewReplayReadinessSummary;
  traceEvents?: (
    args: QueryTraceEventsArgs,
  ) => Promise<TraceEvent[]> | TraceEvent[];
  createStationRunQueueSnapshot?: (
    args: MutationCreateStationRunQueueSnapshotArgs,
  ) => Promise<StationRunQueueSnapshot> | StationRunQueueSnapshot;
  submitScenarioReview?: (
    args: MutationSubmitScenarioReviewArgs,
  ) => Promise<AdminGraphqlScenario> | AdminGraphqlScenario;
  saveFacultyScoreDraft?: (
    args: MutationSaveFacultyScoreDraftArgs,
  ) => Promise<ReviewPacket | Record<string, unknown>> | ReviewPacket | Record<string, unknown>;
  assembledExamFacultyDisposition?: (
    args: QueryAssembledExamFacultyDispositionArgs,
  ) => Promise<Record<string, unknown> | null | undefined> | Record<string, unknown> | null | undefined;
  appendAssembledExamFacultyDisposition?: (
    args: MutationAppendAssembledExamFacultyDispositionArgs,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  facultyScenarioCase?: (
    args: QueryFacultyScenarioCaseArgs,
  ) => Promise<FacultyScenarioCase | null> | FacultyScenarioCase | null;
};

export function executeAdminGraphql(input: AdminGraphqlExecutionInput, rootValue: AdminGraphqlRootValue): Promise<ExecutionResult> {
  return graphql({
    schema: buildAdminGraphqlSchema(),
    source: input.query,
    rootValue,
    variableValues: input.variables,
    operationName: input.operationName,
    fieldResolver: adminGraphqlFieldResolver,
  });
}
