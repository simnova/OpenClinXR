import { QueueServiceClient } from "@azure/storage-queue";
import type { EncounterAssetGenerationQueueClient } from "@capability-gateway-lib/azure-queue";
import { createAzureStorageEncounterAssetGenerationQueueClient } from "@capability-gateway-lib/azure-queue";

export function createAzureStorageEncounterAssetGenerationQueueClientFromConnectionString(
  connectionString: string,
  options: {
    queueName?: "encounter-asset-generation";
    visibilityTimeoutSeconds?: number;
  } = {},
): EncounterAssetGenerationQueueClient {
  const queueClient = QueueServiceClient
    .fromConnectionString(connectionString)
    .getQueueClient(options.queueName ?? "encounter-asset-generation");
  return createAzureStorageEncounterAssetGenerationQueueClient(queueClient, {
    ...(options.visibilityTimeoutSeconds ? { visibilityTimeoutSeconds: options.visibilityTimeoutSeconds } : {}),
  });
}
