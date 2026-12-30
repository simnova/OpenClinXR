import {
  InMemoryDurableMultiActorSessionStore,
  type DurableClinicalEventRecord,
  type DurableConversationTurnRecord,
  type DurableEmotionalStateTimelineRecord,
} from "@session-state-lib/session-records";
import { describe, expect, it } from "vitest";

// These durable-record listings feed review and replay projections, so the order two hosts
// list the same stored records in must not depend on the machine. `localeCompare` with no
// locale argument collates by the host default locale — a case-insensitive collation orders
// "a" before "Z" — so same-second ids tie-break in UTF-16 code unit order through the shared
// `compareEventIdsByCodeUnit` from @openclinxr/domain: "Z" (U+005A) precedes "a" (U+0061) on
// every runtime, in every locale.

/** mulberry32: a tiny deterministic PRNG, so the shuffle clauses never touch Math.random. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates over a copy, driven only by the seeded PRNG above. */
function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const shuffled = [...items];
  const random = seededRandom(seed);
  for (let lastUnshuffled = shuffled.length - 1; lastUnshuffled > 0; lastUnshuffled -= 1) {
    const pick = Math.floor(random() * (lastUnshuffled + 1));
    const picked = shuffled[pick];
    const tail = shuffled[lastUnshuffled];
    if (picked === undefined || tail === undefined) {
      throw new Error("seededShuffle walked out of range");
    }
    shuffled[pick] = tail;
    shuffled[lastUnshuffled] = picked;
  }
  return shuffled;
}

const SEEDS = [1, 7, 42, 1337, 20261230, 4294967291];
const STATION_RUN_ID = "run_tie_break_001";
const ACTOR_ID = "patient_robert_hayes_v1";
const TIE_BREAK_SECOND = 240;

function conversationTurnFixture(turnId: string, atSecond: number): DurableConversationTurnRecord {
  return {
    turnId,
    stationRunId: STATION_RUN_ID,
    actorId: ACTOR_ID,
    atSecond,
    sourceKind: "text",
    text: `turn ${turnId}`,
    traceContextTags: ["tie_break_clause"],
    emotionalState: "neutral",
    routingReason: "single_patient_default",
    rawAudioStored: false,
    provenanceRefs: [`durable://station-runs/${STATION_RUN_ID}/turns/${turnId}`],
    durableStore: "database_source_of_truth",
  };
}

function emotionalStateFixture(sourceTurnId: string, atSecond: number): DurableEmotionalStateTimelineRecord {
  return {
    stationRunId: STATION_RUN_ID,
    actorId: ACTOR_ID,
    atSecond,
    emotionalState: "worried",
    sourceTurnId,
    durableStore: "database_source_of_truth",
  };
}

function clinicalEventFixture(clinicalEventId: string, atSecond: number): DurableClinicalEventRecord {
  return {
    clinicalEventId,
    stationRunId: STATION_RUN_ID,
    atSecond,
    eventKind: "clinical_action_recorded",
    label: `event ${clinicalEventId}`,
    payload: { public: { summary: `event ${clinicalEventId}` } },
    provenanceRefs: [`trace:${STATION_RUN_ID}:1`],
    durableStore: "database_source_of_truth",
  };
}

describe("durable-record listings tie-break same-second ids in UTF-16 code unit order", () => {
  it('lists same-second conversation turns with turnId "Z" before "a", keeping atSecond ascending', () => {
    const store = new InMemoryDurableMultiActorSessionStore();
    store.saveConversationTurn(conversationTurnFixture("a", TIE_BREAK_SECOND));
    store.saveConversationTurn(conversationTurnFixture("anchor_late", 500));
    store.saveConversationTurn(conversationTurnFixture("Z", TIE_BREAK_SECOND));
    store.saveConversationTurn(conversationTurnFixture("anchor_early", 100));

    expect(store.listConversationTurns(STATION_RUN_ID).map((turn) => turn.turnId)).toEqual([
      "anchor_early",
      "Z",
      "a",
      "anchor_late",
    ]);
  });

  it("returns the same conversation-turn order from every deterministic seeded shuffle of the save order", () => {
    const turns = [
      conversationTurnFixture("a", TIE_BREAK_SECOND),
      conversationTurnFixture("anchor_late", 500),
      conversationTurnFixture("Z", TIE_BREAK_SECOND),
      conversationTurnFixture("anchor_early", 100),
    ];
    const canonicalOrder = ["anchor_early", "Z", "a", "anchor_late"];

    // Non-vacuity guard: the fixed seeds must actually produce more than one save order,
    // otherwise the invariance below would hold without ever shuffling.
    const distinctSaveOrders = new Set(
      SEEDS.map((seed) => seededShuffle(turns, seed).map((turn) => turn.turnId).join("|")),
    );
    expect(distinctSaveOrders.size).toBeGreaterThan(1);

    for (const seed of SEEDS) {
      const store = new InMemoryDurableMultiActorSessionStore();
      for (const turn of seededShuffle(turns, seed)) {
        store.saveConversationTurn(turn);
      }
      expect(store.listConversationTurns(STATION_RUN_ID).map((turn) => turn.turnId)).toEqual(canonicalOrder);
    }
  });

  it('lists the same-second emotional timeline with sourceTurnId "Z" before "a", keeping atSecond ascending', () => {
    const store = new InMemoryDurableMultiActorSessionStore();
    store.saveEmotionalStateTimeline(emotionalStateFixture("a", TIE_BREAK_SECOND));
    store.saveEmotionalStateTimeline(emotionalStateFixture("anchor_late", 500));
    store.saveEmotionalStateTimeline(emotionalStateFixture("Z", TIE_BREAK_SECOND));
    store.saveEmotionalStateTimeline(emotionalStateFixture("anchor_early", 100));

    expect(store.listEmotionalStateTimeline(STATION_RUN_ID, ACTOR_ID).map((record) => record.sourceTurnId)).toEqual([
      "anchor_early",
      "Z",
      "a",
      "anchor_late",
    ]);
  });

  it("returns the same emotional-state order from every deterministic seeded shuffle of the save order", () => {
    const timeline = [
      emotionalStateFixture("a", TIE_BREAK_SECOND),
      emotionalStateFixture("anchor_late", 500),
      emotionalStateFixture("Z", TIE_BREAK_SECOND),
      emotionalStateFixture("anchor_early", 100),
    ];
    const canonicalOrder = ["anchor_early", "Z", "a", "anchor_late"];

    const distinctSaveOrders = new Set(
      SEEDS.map((seed) => seededShuffle(timeline, seed).map((record) => record.sourceTurnId).join("|")),
    );
    expect(distinctSaveOrders.size).toBeGreaterThan(1);

    for (const seed of SEEDS) {
      const store = new InMemoryDurableMultiActorSessionStore();
      for (const record of seededShuffle(timeline, seed)) {
        store.saveEmotionalStateTimeline(record);
      }
      expect(store.listEmotionalStateTimeline(STATION_RUN_ID, ACTOR_ID).map((record) => record.sourceTurnId)).toEqual(
        canonicalOrder,
      );
    }
  });

  it('lists same-second clinical events with clinicalEventId "Z" before "a", keeping atSecond ascending', () => {
    const store = new InMemoryDurableMultiActorSessionStore();
    store.saveClinicalEvent(clinicalEventFixture("a", TIE_BREAK_SECOND));
    store.saveClinicalEvent(clinicalEventFixture("anchor_late", 500));
    store.saveClinicalEvent(clinicalEventFixture("Z", TIE_BREAK_SECOND));
    store.saveClinicalEvent(clinicalEventFixture("anchor_early", 100));

    expect(store.listClinicalEvents(STATION_RUN_ID).map((event) => event.clinicalEventId)).toEqual([
      "anchor_early",
      "Z",
      "a",
      "anchor_late",
    ]);
  });

  it("returns the same clinical-event order from every deterministic seeded shuffle of the save order", () => {
    const events = [
      clinicalEventFixture("a", TIE_BREAK_SECOND),
      clinicalEventFixture("anchor_late", 500),
      clinicalEventFixture("Z", TIE_BREAK_SECOND),
      clinicalEventFixture("anchor_early", 100),
    ];
    const canonicalOrder = ["anchor_early", "Z", "a", "anchor_late"];

    const distinctSaveOrders = new Set(
      SEEDS.map((seed) => seededShuffle(events, seed).map((event) => event.clinicalEventId).join("|")),
    );
    expect(distinctSaveOrders.size).toBeGreaterThan(1);

    for (const seed of SEEDS) {
      const store = new InMemoryDurableMultiActorSessionStore();
      for (const event of seededShuffle(events, seed)) {
        store.saveClinicalEvent(event);
      }
      expect(store.listClinicalEvents(STATION_RUN_ID).map((record) => record.clinicalEventId)).toEqual(canonicalOrder);
    }
  });

  it("orders the review projections through the same tie-break as the clinical-event listing", () => {
    const store = new InMemoryDurableMultiActorSessionStore();
    store.saveClinicalEvent(clinicalEventFixture("a", TIE_BREAK_SECOND));
    store.saveClinicalEvent(clinicalEventFixture("Z", TIE_BREAK_SECOND));
    store.saveClinicalEvent(clinicalEventFixture("anchor_early", 100));

    expect(store.listClinicalEventReviewProjections(STATION_RUN_ID).map((projection) => projection.clinicalEventId)).toEqual([
      "anchor_early",
      "Z",
      "a",
    ]);
  });
});
