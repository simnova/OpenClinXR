/**
 * Public interface of @xr-sync-server-lib/topic-menu, a part of @openclinxr/xr-sync-server.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/xr-sync-server` (RI16):
 * the bottom layer (colyseus schema states, topic menu/answers, scenario cast,
 * scheduled events, covered-tags/turn-cue validation, trace-tag coverage) moved
 * here; the owner's room/server/station-replay and the conversation-trace part
 * consume these names in production. This package is strict under the recursive
 * public-interface rules.
 */
export { validateCoveredTags } from "./covered-tags.js";
export type { CastVoiceActor, ScenarioCast } from "./scenario-cast.js";
export { CAST_OPENING_CUE_ID, castForStation, openingCaption, parseScenarioCasts, populateCastRoster, stationEmotionPolicy } from "./scenario-cast.js";
export type { ScheduledScenarioEntry } from "./scheduled-event.js";
export { SCHEDULED_EVENT_KIND, scheduledReplyId } from "./scheduled-event.js";
export type { ActorStateInstance, EncounterStateInstance, LearnerStateInstance, LobbyScoreItemStateInstance, LobbyScoreStateInstance, LobbyStationStateInstance, ReplayRubricCoverageStateInstance, ReplayRubricStateInstance } from "./schema.js";
export { ActorState, EncounterState, LearnerState, LobbyScoreItemState, LobbyScoreState, LobbyStationState, ReplayRubricCoverageState, ReplayRubricState, snapshotState } from "./schema.js";
export type { TopicAffect, TopicAnswer, TraceTopicAnswer } from "./topic-answers.js";
export { SPEECH_LOW_CONFIDENCE_TAG, UNMATCHED_TOPIC_TAG, applyDialogueSeeds, isTopicAffect, matchUtterance, pickTopicAnswer } from "./topic-answers.js";
export type { TopicMenuEntry } from "./topic-menu.js";
export { markReplayTopics, setTopicMenuState, topicMenuForCast, topicMenuTags, trackAskedTopics, validateTopicTag } from "./topic-menu.js";
export type { TraceTagCoverageScenario, TraceTagRubricCoverage } from "./trace-tag-coverage.js";
export { traceTagCoverage } from "./trace-tag-coverage.js";
export { resolveTurnCueId } from "./turn-cue.js";
