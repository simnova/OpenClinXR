import type { InteractionEmotion } from "@openclinxr/shared-schemas";

export function emotionalStateForPersistedActorTurn(turn: {
  affect?: InteractionEmotion | undefined;
  currentEmotion?: InteractionEmotion | undefined;
}): string {
  return turn.affect ?? turn.currentEmotion ?? "neutral";
}
