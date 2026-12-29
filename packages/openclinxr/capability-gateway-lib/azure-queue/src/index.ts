/** Public interface of @capability-gateway-lib/azure-queue, a part of @openclinxr/capability-gateway. */
export type { EncounterAssetGenerationQueueClient, EncounterAssetGenerationQueueMessageEnvelope } from "./asset-queue-contract.js";
export { createAzureStorageEncounterAssetGenerationQueueClient } from "./azure-queue-wrapper.js";
