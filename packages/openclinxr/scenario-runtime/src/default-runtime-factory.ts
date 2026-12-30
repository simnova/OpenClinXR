import { InMemoryTraceLedger } from "@cellix/trace-ledger";
import { createScenarioPlaceholderManifests, InMemoryAssetRegistry } from "@openclinxr/asset-registry";
import { createDefaultConversationPolicy } from "@openclinxr/conversation-policy";
import { createActorDialogueModelGateway } from "@openclinxr/model-gateway";
import { edChestPainDialogueSeeds, type DialogueFixtureSeed } from "@openclinxr/scenario-fixtures";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { pediatricAsthmaDialogueSeeds, pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import { compileBranchSchedulingFromLockedSeeds } from "./branch-lock-compiler.js";
import {
  authoredDialogueCatalogFromScenario,
  createDeterministicDialoguePort,
} from "./deterministic-dialogue-runtime.js";
import {
  createDefaultVoiceGateway,
  LocalVoiceProviderAdapter,
  MockVoiceProviderAdapter,
} from "@openclinxr/voice-gateway";
import { createDurableStoreFromPersistenceHooks } from "./provider-support.js";
import type {
  CreateDefaultScenarioRuntimeOptions,
  DurableStorePersistenceHooks,
} from "./runtime-types.js";
import { ScenarioRuntime } from "./scenario-runtime.js";

/**
 * Create a default ScenarioRuntime with in-memory providers.
 *
 * When `options?.scenario` is set it overrides the default ED chest pain fixture.
 * Asset placeholder manifests are built for whichever scenario is selected.
 */
export function createDefaultScenarioRuntime(
  options?: CreateDefaultScenarioRuntimeOptions,
): ScenarioRuntime {
  const scenario = options?.scenario ?? edChestPainScenario;
  const assetRegistry = new InMemoryAssetRegistry();
  for (const manifest of createScenarioPlaceholderManifests(scenario)) {
    assetRegistry.upsert(manifest);
  }

  const dialogueSeeds = scriptedDialogueSeedsForScenario(scenario.scenarioId);
  const deterministicDialogue =
    options?.deterministicDialogue ??
    (options?.scriptedReplies
      ? createDeterministicDialoguePort(authoredDialogueCatalogFromScenario(scenario, dialogueSeeds))
      : undefined);
  const branchScheduling =
    options?.branchScheduling ??
    compileBranchSchedulingFromLockedSeeds({
      scenarioId: scenario.scenarioId,
      scenarioVersion: scenario.version,
      seeds: dialogueSeeds,
    });

  return new ScenarioRuntime({
    scenario,
    ...(branchScheduling ? { branchScheduling } : {}),
    ...(deterministicDialogue ? { deterministicDialogue } : {}),
    ledger: new InMemoryTraceLedger(),
    assetRegistry,
    // Default: ox (OpenRouter) -> local llama-server -> mock, composed by
    // createActorDialogueModelGateway. The live rungs are present only when configured
    // (OPENROUTER_API_KEY / OPENCLINXR_LOCAL_LLAMA_BASE_URL); with neither set, the
    // offline pair (mock + a `not_configured` local stub) answers from the mock, so a
    // dev boot with no model configured never throws. A process wiring its own
    // providers passes its own gateway here.
    modelGateway:
      options?.modelGateway ??
      createActorDialogueModelGateway({ routeId: "actor-dialogue-runtime-v1" }),
    voiceGateway:
      options?.voiceGateway ??
      createDefaultVoiceGateway({
        routeId: "voice-offline-v1",
        adapters: [new MockVoiceProviderAdapter(), new LocalVoiceProviderAdapter({ providerId: "local-voice" })],
      }),
    conversationPolicy: options?.conversationPolicy ?? createDefaultConversationPolicy(),
    ...(options?.durableStore ? { durableStore: options.durableStore } : {}),
    ...(options?.encounterAdmission ? { encounterAdmission: options.encounterAdmission } : {}),
  });
}

/**
 * Written dialogue lines per fixture scenario, for scripted replies. A
 * scenario with no entry gets an empty seed list: its questions fall
 * through to the model gateway exactly as before.
 */
function scriptedDialogueSeedsForScenario(scenarioId: string): readonly DialogueFixtureSeed[] {
  if (scenarioId === edChestPainScenario.scenarioId) {
    return edChestPainDialogueSeeds;
  }
  if (scenarioId === pediatricAsthmaScenario.scenarioId) {
    return pediatricAsthmaDialogueSeeds;
  }
  return [];
}

/**
 * Convenience: createDefaultScenarioRuntime with ApiPersistenceSink-shaped hooks
 * forwarded via createDurableStoreFromPersistenceHooks.
 * apps/api bootstrap residual is a one-liner over this (or createDefaultScenarioRuntime + hooks).
 */
export function createScenarioRuntimeWithPersistenceHooks(
  hooks: DurableStorePersistenceHooks,
  options?: Pick<CreateDefaultScenarioRuntimeOptions, "modelGateway">,
): ScenarioRuntime {
  return createDefaultScenarioRuntime({
    ...(options?.modelGateway ? { modelGateway: options.modelGateway } : {}),
    durableStore: createDurableStoreFromPersistenceHooks(hooks),
  });
}
