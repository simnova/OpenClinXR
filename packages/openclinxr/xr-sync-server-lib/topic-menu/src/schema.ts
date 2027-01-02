import { type SchemaType, schema, t } from "@colyseus/schema";

// C1 HOST-ONLY schema, defined with schema() + t.* builders (the supported
// API). Reflection decode on schema()-defined state works across distinct
// @colyseus/schema copies, which is what lets the single-dependency lean
// client observe patches without importing a schema. The deprecated
// defineTypes() path decodes nested maps as root-shaped nodes once client
// and server resolve different copies of the package, so it must not be used.

export const ActorState = schema(
  {
    id: t.string(),
    speaking: t.boolean(),
    emotion: t.string(),
    replyId: t.string(),
    cueId: t.string(),
    /** C17 learner-visible caption of the current reply ("" when silent or off a cast station). */
    caption: t.string(),
    /** C30 resolved learner-intake trace tag for this reply ("" when none). */
    intake: t.string(),
    /** C30 consecutive low-confidence learner speech results including this reply. */
    retries: t.number(),
    /** C36 learner-visible actor display name ("" off a cast station). */
    displayName: t.string(),
    /** C36 scenario actor role ("" off a cast station). */
    role: t.string(),
  },
  "ActorState",
);

export const LearnerState = schema(
  {
    sessionId: t.string(),
    headX: t.number(),
    headY: t.number(),
    headZ: t.number(),
    lastSeq: t.number(),
    speaking: t.boolean(),
  },
  "LearnerState",
);

export const LobbyStationState = schema(
  {
    stationId: t.string(),
    stationIndex: t.number(),
    turnCount: t.number(),
    notePresent: t.boolean(),
    noteChars: t.number(),
    noteSource: t.string(),
    available: t.boolean(),
    unavailableReason: t.string(),
  },
  "LobbyStationState",
);

/** C13 one lobby score rubric item: rubric id plus its checked flag, in rubric order. */
export const LobbyScoreItemState = schema(
  {
    id: t.string(),
    checked: t.boolean(),
  },
  "LobbyScoreItemState",
);

/** C13 one lobby score badge: a station with a faculty score file on disk. */
export const LobbyScoreState = schema(
  {
    stationId: t.string(),
    checkedCount: t.number(),
    /** Per-item checked flags in rubric order, from the same validated score file. */
    items: t.array(LobbyScoreItemState),
  },
  "LobbyScoreState",
);

/** C20 one scenario-rubric checklist entry for the headset (replay rooms only). */
export const ReplayRubricState = schema(
  {
    id: t.string(),
    label: t.string(),
  },
  "ReplayRubricState",
);

/** C21 observed/required evidence counts for one replay rubric item. */
export const ReplayRubricCoverageState = schema(
  {
    id: t.string(),
    observedCount: t.number(),
    requiredCount: t.number(),
  },
  "ReplayRubricCoverageState",
);

/** C37 one topic-menu entry: learner-visible history topic with label and asked flag. */
export const TopicMenuEntryState = schema(
  {
    tag: t.string(),
    label: t.string(),
    labelSource: t.string(),
    note: t.string(),
    asked: t.boolean(),
  },
  "TopicMenuEntryState",
);

export const EncounterState = schema(
  {
    serverTick: t.number(),
    phase: t.string(),
    phaseRemainingS: t.number(),
    /** XS-READY true only after learner ready or the bounded ready timeout starts the station clock. */
    stationStarted: t.boolean(),
    turnId: t.number(),
    turnOwner: t.string(),
    actors: t.map(ActorState),
    learners: t.map(LearnerState),
    observerCount: t.number(),
    /** C7 station id ("" when no stations configured: C6 behaviour). */
    stationId: t.string(),
    /** C7 station index (0 when no stations). */
    stationIndex: t.number(),
    /** C7 station count (0 when no stations). */
    stationCount: t.number(),
    /** C10 replay mode ("replay" in replay rooms; "" in live rooms: C1..C9 behaviour). */
    mode: t.string(),
    /** C10 last recorded turn end ("completed" | "interrupted" | "closed-by-phase"; "" before the first end). */
    lastTurnEnd: t.string(),
    /** Plain faculty line for the last learner-cut turn ("" before any interruption). */
    lastTurnInterruption: t.string(),
    /** Turn id the learner last cut (0 before any interruption); headsets stop that turn's voice when it changes, even if patches coalesce. */
    lastInterruptedTurnId: t.number(),
    /** C10 true after the last recorded event has played into state. */
    replayDone: t.boolean(),
    /** C11 patient-note status ("none" before the first accepted note, "submitted" after). */
    noteStatus: t.string(),
    /** C11 length of the held note (0 when none). */
    noteChars: t.number(),
    /** C45 note origin ("" | "explicit" | "draft" | "draft-cut-short"). */
    noteSource: t.string(),
    /** C12 true when the recorded session ran to completion (lobby rooms only). */
    sessionComplete: t.boolean(),
    /** C12 one entry per index station, in index order (lobby rooms only). */
    lobbyStations: t.array(LobbyStationState),
    /** C13 checked rubric count for the replayed station (replay rooms only). */
    scoreChecked: t.number(),
    /** C13 one badge per scored index station, in index order (lobby rooms only). */
    lobbyScores: t.array(LobbyScoreState),
    /** C14 true once the reviewer signed off (the packet exists in scoreDir; lobby rooms only). */
    reviewFinalized: t.boolean(),
    /** C15 factory blueprint id ("" without a blueprint). */
    blueprintId: t.string(),
    /** C15 current slot label ("" without a blueprint). */
    stationLabel: t.string(),
    /** C16 scenario id of the current station ("" without scenarios). */
    scenarioId: t.string(),
    /** C16 scenario title of the current station ("" without scenarios). */
    scenarioTitle: t.string(),
    /** C19 last schedule eventId that fired on this station ("" before any fire, off a cast station). */
    lastScheduledEventId: t.string(),
    /** C20 the replayed station's scenario rubric checklist (replay rooms only; [] without a scenario rubric). */
    replayRubric: t.array(ReplayRubricState),
    /** C21 persisted index coverage for the replayed rubric (never recomputed from replay trace). */
    replayRubricCoverage: t.array(ReplayRubricCoverageState),
    /** C37 entries {tag, label, labelSource, note, asked}. */
    topicMenu: t.array(TopicMenuEntryState),
    /** C34 true when the server has a speech recognizer (speech-audio is accepted). */
    speechAvailable: t.boolean(),
  },
  "EncounterState",
);

export type ActorStateInstance = SchemaType<typeof ActorState>;
export type LearnerStateInstance = SchemaType<typeof LearnerState>;
export type EncounterStateInstance = SchemaType<typeof EncounterState>;
export type LobbyStationStateInstance = SchemaType<typeof LobbyStationState>;
export type LobbyScoreStateInstance = SchemaType<typeof LobbyScoreState>;
export type LobbyScoreItemStateInstance = SchemaType<typeof LobbyScoreItemState>;
export type ReplayRubricStateInstance = SchemaType<typeof ReplayRubricState>;
export type ReplayRubricCoverageStateInstance = SchemaType<typeof ReplayRubricCoverageState>;
export type TopicMenuEntryStateInstance = SchemaType<typeof TopicMenuEntryState>;

/** Plain-object view of authoritative state, for tests and operators. */
export interface EncounterSnapshot {
  serverTick: number;
  phase: string;
  /** C6 integer seconds left in the current phase (0 when closed; 0 when no timing). */
  phaseRemainingS: number;
  stationStarted: boolean;
  turnId: number;
  turnOwner: string;
  actors: Record<string, { id: string; speaking: boolean; emotion: string; replyId: string; cueId: string; caption: string; intake: string; retries: number; displayName: string; role: string }>;
  learners: Record<
    string,
    { sessionId: string; headX: number; headY: number; headZ: number; lastSeq: number; speaking: boolean }
  >;
  /** C5 connected faculty observers (read-only, no learners[] entry). */
  observerCount: number;
  /** C7 station id ("" when no stations: C6 behaviour, no rotation). */
  stationId: string;
  /** C7 station index (0 when no stations). */
  stationIndex: number;
  /** C7 station count (0 when no stations). */
  stationCount: number;
  /** C10 replay mode ("replay" in replay rooms; "" in live rooms). */
  mode: string;
  /** C10 last recorded turn end ("" before the first end). */
  lastTurnEnd: string;
  /** Plain faculty line for the last learner-cut turn ("" before any interruption). */
  lastTurnInterruption: string;
  /** Turn id the learner last cut (0 before any interruption). */
  lastInterruptedTurnId: number;
  /** C10 true after the last recorded event has played into state. */
  replayDone: boolean;
  /** C11 patient-note status ("none" before the first accepted note, "submitted" after). */
  noteStatus: string;
  /** C11 length of the held note (0 when none). */
  noteChars: number;
  /** C45 note origin ("" | "explicit" | "draft" | "draft-cut-short"). */
  noteSource: string;
  /** C12 true when the recorded session ran to completion (lobby rooms only). */
  sessionComplete: boolean;
  /** C12 one entry per index station, in index order (lobby rooms only). */
  lobbyStations: { stationId: string; stationIndex: number; turnCount: number; notePresent: boolean; noteChars: number; noteSource: string; available: boolean; unavailableReason: string }[];
  /** C13 checked rubric count for the replayed station (replay rooms only). */
  scoreChecked: number;
  /** C13 one badge per scored index station, in index order (lobby rooms only). */
  lobbyScores: { stationId: string; checkedCount: number; items: { id: string; checked: boolean }[] }[];
  /** C14 true once the reviewer signed off (the packet exists in scoreDir; lobby rooms only). */
  reviewFinalized: boolean;
  /** C15 factory blueprint id ("" without a blueprint). */
  blueprintId: string;
  /** C15 current slot label ("" without a blueprint). */
  stationLabel: string;
  /** C16 scenario id of the current station ("" without scenarios). */
  scenarioId: string;
  /** C16 scenario title of the current station ("" without scenarios). */
  scenarioTitle: string;
  /** C19 last schedule eventId that fired on this station ("" before any fire, off a cast station). */
  lastScheduledEventId: string;
  /** C20 the replayed station's scenario rubric checklist (replay rooms only; [] without a scenario rubric). */
  replayRubric: { id: string; label: string }[];
  /** C21 observed/required counts aligned with replayRubric. */
  replayRubricCoverage: { id: string; observedCount: number; requiredCount: number }[];
  /** C22 scenario-owned learner history topics ([] off a cast station); C37 entries. */
  topicMenu: { tag: string; label: string; labelSource: string; note: string; asked: boolean }[];
  speechAvailable: boolean;
}

export function snapshotState(state: EncounterStateInstance): EncounterSnapshot {
  const actors: EncounterSnapshot["actors"] = {};
  for (const [id, actor] of state.actors) {
    actors[id] = { id: actor.id, speaking: actor.speaking, emotion: actor.emotion, replyId: actor.replyId, cueId: actor.cueId, caption: actor.caption, intake: actor.intake, retries: actor.retries, displayName: actor.displayName, role: actor.role };
  }
  const learners: EncounterSnapshot["learners"] = {};
  for (const [sessionId, learner] of state.learners) {
    learners[sessionId] = {
      sessionId: learner.sessionId,
      headX: learner.headX,
      headY: learner.headY,
      headZ: learner.headZ,
      lastSeq: learner.lastSeq,
      speaking: learner.speaking,
    };
  }
  return { serverTick: state.serverTick, phase: state.phase, phaseRemainingS: state.phaseRemainingS, stationStarted: state.stationStarted, turnId: state.turnId, turnOwner: state.turnOwner, actors, learners, observerCount: state.observerCount, stationId: state.stationId, stationIndex: state.stationIndex, stationCount: state.stationCount, mode: state.mode, lastTurnEnd: state.lastTurnEnd, lastTurnInterruption: state.lastTurnInterruption, lastInterruptedTurnId: state.lastInterruptedTurnId, replayDone: state.replayDone, noteStatus: state.noteStatus, noteChars: state.noteChars, noteSource: state.noteSource, sessionComplete: state.sessionComplete, lobbyStations: [...state.lobbyStations].map((entry) => ({ stationId: entry.stationId, stationIndex: entry.stationIndex, turnCount: entry.turnCount, notePresent: entry.notePresent, noteChars: entry.noteChars, noteSource: entry.noteSource, available: entry.available, unavailableReason: entry.unavailableReason })), scoreChecked: state.scoreChecked, lobbyScores: [...state.lobbyScores].map((entry) => ({ stationId: entry.stationId, checkedCount: entry.checkedCount, items: [...entry.items].map((item) => ({ id: item.id, checked: item.checked })) })), reviewFinalized: state.reviewFinalized, blueprintId: state.blueprintId, stationLabel: state.stationLabel, scenarioId: state.scenarioId, scenarioTitle: state.scenarioTitle, lastScheduledEventId: state.lastScheduledEventId, replayRubric: [...state.replayRubric].map((entry) => ({ id: entry.id, label: entry.label })), replayRubricCoverage: [...state.replayRubricCoverage].map((entry) => ({ id: entry.id, observedCount: entry.observedCount, requiredCount: entry.requiredCount })), topicMenu: [...state.topicMenu].map((entry) => ({ tag: entry.tag, label: entry.label, labelSource: entry.labelSource, note: entry.note, asked: entry.asked })), speechAvailable: state.speechAvailable };
}
