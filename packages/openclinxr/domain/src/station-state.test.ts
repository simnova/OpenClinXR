import {
  compareEventIdsByCodeUnit,
  createStationRun,
  evaluateRequiredTraceTags,
  getScheduledEventsDue,
  type ScheduledEvent,
  transitionStation,
} from "@openclinxr/domain";
import { describe, expect, it } from "vitest";

describe("station state domain", () => {
  it("moves from doorway to encounter to note to review", () => {
    let run = createStationRun("ed_chest_pain_priority_v1", "learner_001");
    run = transitionStation(run, { type: "START_ENCOUNTER", atSecond: 60 });
    run = transitionStation(run, { type: "END_ENCOUNTER", atSecond: 960 });
    run = transitionStation(run, { type: "SUBMIT_NOTE", atSecond: 1260, noteText: "Concern for ACS. ECG requested." });

    expect(run.phase).toBe("review");
    expect(run.note?.text).toContain("ECG");
  });

  it("requires scenario and learner identity before creating a station run", () => {
    expect(() => createStationRun("", "learner_001")).toThrow("scenarioId is required");
    expect(() => createStationRun("ed_chest_pain_priority_v1", "   ")).toThrow("learnerId is required");
  });

  it("blocks submitting a note before the encounter ends", () => {
    const run = createStationRun("ed_chest_pain_priority_v1", "learner_001");

    expect(() => transitionStation(run, { type: "SUBMIT_NOTE", atSecond: 10, noteText: "Too early" })).toThrow(
      "Cannot submit note during doorway",
    );
  });

  it("rejects impossible command timestamps and empty notes", () => {
    const doorway = createStationRun("ed_chest_pain_priority_v1", "learner_001");
    expect(() => transitionStation(doorway, { type: "START_ENCOUNTER", atSecond: -1 })).toThrow(
      "Cannot start encounter before station start",
    );

    const encounter = transitionStation(doorway, { type: "START_ENCOUNTER", atSecond: 60 });
    expect(() => transitionStation(encounter, { type: "END_ENCOUNTER", atSecond: 59 })).toThrow(
      "Cannot end encounter before it starts",
    );

    const note = transitionStation(encounter, { type: "END_ENCOUNTER", atSecond: 960 });
    expect(() => transitionStation(note, { type: "SUBMIT_NOTE", atSecond: 959, noteText: "Concern for ACS." })).toThrow(
      "Cannot submit note before encounter ends",
    );
    expect(() => transitionStation(note, { type: "SUBMIT_NOTE", atSecond: 1260, noteText: "   " })).toThrow(
      "Cannot submit an empty patient note",
    );
  });

  it("finds scheduled nurse events and missing required trace tags", () => {
    const scenario = {
      eventSchedule: [{ eventId: "nurse_vitals_change", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "vitals_review" }],
      requiredTraceTags: ["ecg_request", "team_communication"],
    };

    expect(getScheduledEventsDue(scenario, 420, new Set())).toHaveLength(1);
    expect(
      evaluateRequiredTraceTags(scenario.requiredTraceTags, [
        { tag: "ecg_request", atSecond: 500 },
      ]),
    ).toEqual({ observed: ["ecg_request"], missing: ["team_communication"] });
  });

  it("deduplicates required trace tag evaluation and ignores unmapped observed tags", () => {
    expect(
      evaluateRequiredTraceTags(["ecg_request", "ecg_request", "team_communication"], [
        { tag: "ecg_request", atSecond: 500 },
        { tag: "unmapped_runtime_probe", atSecond: 600 },
      ]),
    ).toEqual({ observed: ["ecg_request"], missing: ["team_communication"] });
  });

  it("returns due scheduled events in deterministic replay order", () => {
    const scenario = {
      eventSchedule: [
        { eventId: "nurse_repeat_vitals", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "vitals_review" },
        { eventId: "family_doorway_interrupt", atSecond: 300, actorId: "spouse_anna_hayes_v1", tag: "family_interruption" },
        { eventId: "nurse_call_ecg", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "ecg_request" },
      ],
    };

    expect(getScheduledEventsDue(scenario, 420, new Set(["family_doorway_interrupt"])).map((event) => event.eventId)).toEqual([
      "nurse_call_ecg",
      "nurse_repeat_vitals",
    ]);
  });
});

describe("same-second scheduled events tie-break by eventId in UTF-16 code unit order", () => {
  // `localeCompare` with no locale argument collates by the host default locale, where a
  // case-insensitive collation orders "a" before "Z". The scheduled-effects sequence a
  // replay shows must not depend on the machine that produced it, so the tie-break is
  // UTF-16 code unit order: "Z" (U+005A) precedes "a" (U+0061) on every runtime.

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

  const tieBreakSchedule: ScheduledEvent[] = [
    { eventId: "a", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "same_second_lowercase" },
    { eventId: "nurse_call_ecg", atSecond: 600, actorId: "nurse_maria_alvarez_v1", tag: "ecg_request" },
    { eventId: "Z", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "same_second_uppercase" },
    { eventId: "nurse_repeat_vitals", atSecond: 300, actorId: "nurse_maria_alvarez_v1", tag: "vitals_review" },
  ];

  const canonicalOrder = ["nurse_repeat_vitals", "Z", "a", "nurse_call_ecg"];

  it("orders same-second eventIds \"Z\" and \"a\" with \"Z\" first, keeping atSecond ascending", () => {
    expect(getScheduledEventsDue({ eventSchedule: tieBreakSchedule }, 600, new Set()).map((event) => event.eventId)).toEqual(
      canonicalOrder,
    );
  });

  it("returns the same order from every deterministic seeded shuffle of the schedule", () => {
    const seeds = [1, 7, 42, 1337, 20261230, 4294967291];

    // Non-vacuity guard: the fixed seeds must actually produce more than one input
    // permutation, otherwise the invariance below would hold without ever shuffling.
    const distinctInputs = new Set(seeds.map((seed) => seededShuffle(tieBreakSchedule, seed).map((event) => event.eventId).join("|")));
    expect(distinctInputs.size).toBeGreaterThan(1);

    for (const seed of seeds) {
      expect(getScheduledEventsDue({ eventSchedule: seededShuffle(tieBreakSchedule, seed) }, 600, new Set()).map((event) => event.eventId)).toEqual(
        canonicalOrder,
      );
    }
  });

  it("compares raw ids by code unit: equal ids tie, \"Z\" sorts before \"a\"", () => {
    expect(compareEventIdsByCodeUnit("Z", "a")).toBe(-1);
    expect(compareEventIdsByCodeUnit("a", "Z")).toBe(1);
    expect(compareEventIdsByCodeUnit("same_event", "same_event")).toBe(0);
  });
});

describe("a station may start without a doorway (MADR 0035)", () => {
  // The doorway was a card taped to a door in a corridor. Encoding it as a mandatory phase makes
  // corridor logistics into product grammar, and pulls every scenario toward a 2004 test centre.
  // Briefing is real; a mandatory clocked gate before every encounter is not.
  //
  // Optional, not removed: 34 files reference `doorway` today. Removal follows once nothing depends
  // on it — this slice only stops it being compulsory.
  it("starts in encounter when the scenario opts out of a doorway", () => {
    const run = createStationRun("scenario_x", "learner_1", { doorway: false });
    expect(run.phase).toBe("encounter");
  });

  it("still starts at the doorway by default, so existing scenarios are unchanged", () => {
    const run = createStationRun("scenario_x", "learner_1");
    expect(run.phase).toBe("doorway");
  });

  it("accepts START_ENCOUNTER only from doorway, and rejects it when already in encounter", () => {
    const run = createStationRun("scenario_x", "learner_1", { doorway: false });
    expect(() => transitionStation(run, { type: "START_ENCOUNTER", atSecond: 0 })).toThrow(/encounter/);
  });
});
