import type { ProviderHealth } from "@cellix/provider-contracts";
import type {
  ActorResponseResult,
  ModelCapability,
  ModelProviderAdapter,
} from "./model-contract.js";
import type { LocalModelProviderOptions } from "./model-gateway-internal.js";

export class LocalModelProviderAdapter implements ModelProviderAdapter {
  readonly capabilities: ModelCapability[] = ["actor_response", "scenario_draft", "scenario_review"];

  constructor(private readonly options: LocalModelProviderOptions) {}

  get id(): string {
    return this.options.providerId;
  }

  async health(): Promise<ProviderHealth> {
    return {
      providerId: this.id,
      status: "not_configured",
      blockers: [...(this.options.blockers ?? ["local_model_runtime_not_configured"])],
    };
  }

  async generateActorResponse(): Promise<ActorResponseResult> {
    throw new Error(`Local model provider ${this.id} is not configured`);
  }
}

