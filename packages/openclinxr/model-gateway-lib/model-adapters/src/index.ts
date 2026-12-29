/** Public interface of @model-gateway-lib/model-adapters, a part of @openclinxr/model-gateway. */
export { LocalModelProviderAdapter } from "./local-model-adapter.js";
export { MockModelProviderAdapter } from "./mock-adapter.js";
export type { ActorResponseRequest, ActorResponseResult, ModelCapability, ModelProviderAdapter, ModelRequestPolicy } from "./model-contract.js";
export type { ActorCommunicationProfileContext, ActorResponseClinicalStateContext, CreateActorDialogueModelGatewayOptions, DialogueSeedActorResponseRequestOptions, DialogueSeedRequestFixture, DialogueSeedScenarioContext, LocalModelProviderOptions, ModelGatewayOptions, ModelProvenance } from "./model-gateway-internal.js";
export { OpenAiCompatibleModelProviderAdapter } from "./openai-compatible-adapter.js";
