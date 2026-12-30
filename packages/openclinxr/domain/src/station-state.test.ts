import { describe, expect, it } from "vitest";
import { createStationRun, evaluateRequiredTraceTags, transitionStation } from "@openclinxr/domain";
import { getScheduledEventsDue } from "@openclinxr/domain";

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

describe("scheduled event ids must be unique across the whole schedule", () => {
  it("rejects same-second duplicates so one poll cannot fire the same event twice", () => {
    const scenario = {
      eventSchedule: [
        { eventId: "nurse_repeat_vitals", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "vitals_review" },
        { eventId: "nurse_repeat_vitals", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "vitals_review" },
      ],
    };

    expect(() => getScheduledEventsDue(scenario, 420, new Set())).toThrow(
      "duplicated scheduled event id: nurse_repeat_vitals",
    );
  });

  it("rejects a future duplicate even though only the first entry is due yet", () => {
    const scenario = {
      eventSchedule: [
        { eventId: "nurse_pain_reassess", atSecond: 300, actorId: "nurse_maria_alvarez_v1", tag: "pain_reassessment" },
        { eventId: "nurse_pain_reassess", atSecond: 900, actorId: "nurse_maria_alvarez_v1", tag: "pain_reassessment" },
      ],
    };

    expect(() => getScheduledEventsDue(scenario, 300, new Set())).toThrow(
      "duplicated scheduled event id: nurse_pain_reassess",
    );
  });

  it("rejects duplicates whose shared id is already emitted, so the later entry cannot be silently suppressed", () => {
    const scenario = {
      eventSchedule: [
        { eventId: "family_doorway_interrupt", atSecond: 300, actorId: "spouse_anna_hayes_v1", tag: "family_interruption" },
        { eventId: "family_doorway_interrupt", atSecond: 480, actorId: "spouse_anna_hayes_v1", tag: "family_interruption" },
      ],
    };

    expect(() => getScheduledEventsDue(scenario, 480, new Set(["family_doorway_interrupt"]))).toThrow(
      "duplicated scheduled event id: family_doorway_interrupt",
    );
  });

  it("keeps once-only delivery for a valid schedule without mutating the schedule or the emitted set", () => {
    const eventSchedule = [
      { eventId: "family_doorway_interrupt", atSecond: 300, actorId: "spouse_anna_hayes_v1", tag: "family_interruption" },
      { eventId: "nurse_repeat_vitals", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "vitals_review" },
      { eventId: "nurse_call_ecg", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "ecg_request" },
      { eventId: "discharge_referral", atSecond: 900, actorId: "nurse_maria_alvarez_v1", tag: "discharge_planning" },
    ];
    const emitted = new Set(["family_doorway_interrupt"]);
    const scheduleSnapshot = eventSchedule.map((event) => ({ ...event }));

    const due = getScheduledEventsDue({ eventSchedule }, 420, emitted);
    expect(due.map((event) => event.eventId)).toEqual(["nurse_call_ecg", "nurse_repeat_vitals"]);
    // The helper reports due events only; recording them in the emitted set stays with the caller.
    expect([...emitted]).toEqual(["family_doorway_interrupt"]);
    expect(eventSchedule).toEqual(scheduleSnapshot);

    for (const event of due) emitted.add(event.eventId);
    expect(getScheduledEventsDue({ eventSchedule }, 420, emitted)).toEqual([]);
    expect(getScheduledEventsDue({ eventSchedule }, 900, emitted).map((event) => event.eventId)).toEqual([
      "discharge_referral",
    ]);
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
