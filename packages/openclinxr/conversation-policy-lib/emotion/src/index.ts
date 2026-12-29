/** Public interface of @conversation-policy-lib/emotion, a part of @openclinxr/conversation-policy. */
export type { CaseEmotionPolicy, EmotionEventKind, EmotionTransition, EmotionTransitionInput } from "./emotion-engine.js";
export { EmotionEngine, resolveEmotionTransition } from "./emotion-engine.js";
export type { EmotionEventClassifierVerdict } from "./emotion-event-classifier.js";
export { classifyEmotionEventDetailed } from "./emotion-event-classifier.js";
export { mapEmotionPerformance, stripProviderMarkup } from "./emotion-performance-mapper.js";
