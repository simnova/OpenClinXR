import type { ProviderHealth } from "@cellix/provider-contracts";
import type {
  ActorCommunicationProfileContext,
  ActorResponseClinicalStateContext,
  ModelProvenance,
} from "./model-gateway-internal.js";

export type ModelCapability = "actor_response" | "scenario_draft" | "scenario_review";

export type ModelRequestPolicy = {
  requestPolicyId: string;
  promptTemplateId: string;
  safetyPolicyVersion: string;
};

export type ActorResponseRequest = {
  requestId?: string;
  stationRunId: string;
  scenarioId: string;
  scenarioVersion: number;
  actorId: string;
  actorDisplayName: string;
  actorRole: string;
  actorCommunicationProfile?: ActorCommunicationProfileContext;
  conversationTurn: number;
  learnerUtterance: string;
  /** PHY12 fix 6: true when the learner asked this actor for an exam movement. */
  movementRequested?: boolean;
  /** PHY11b: plain verb phrase for the movement about to be tried ("point at the monitor"). */
  movementLabel?: string;
  /** PHY11b: true when the movement is already known to be refused before this reply. */
  movementCannotDo?: boolean;
  visibleFacts: string[];
  hiddenFacts: string[];
  retrievedMemoryIds: string[];
  traceContextTags: string[];
  clinicalState: ActorResponseClinicalStateContext;
  policy: ModelRequestPolicy;
};

export type ActorResponseResult = {
  text: string;
  responseKind: "spoken_actor_response" | "blocked_fallback";
  traceTags: string[];
  provenance: ModelProvenance;
  /** Set after a failover: the whole wait, failed attempts included. */
  replyMs?: number;
  replyFailure?: "provider_error" | "timeout" | "guardrail_blocked";
};

export interface ModelProviderAdapter {
  readonly id: string;
  readonly capabilities: ModelCapability[];
  health(): Promise<ProviderHealth>;
  generateActorResponse(input: ActorResponseRequest): Promise<ActorResponseResult>;
}

