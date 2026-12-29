/** Queue boundary contract for encounter asset generation messages (moved out of the jobs hub). */
export type EncounterAssetGenerationQueueMessageEnvelope = {
  messageId: string;
  popReceipt: string;
  messageText: string;
  dequeueCount?: number;
};

export interface EncounterAssetGenerationQueueClient {
  receiveEncounterAssetGenerationMessage(): Promise<EncounterAssetGenerationQueueMessageEnvelope | undefined>;
  deleteEncounterAssetGenerationMessage(messageId: string, popReceipt: string): Promise<void>;
}
