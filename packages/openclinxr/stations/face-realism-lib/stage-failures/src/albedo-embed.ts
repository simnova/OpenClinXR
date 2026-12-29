// Albedo-embed failure wording for the face-realism stage 8.
import { blenderExceptionLine } from "./blender-invocation.js";

export function albedoEmbedBlockReason(error: unknown): string {
  return `albedo embed failed: ${blenderExceptionLine(error)}`;
}
