import { describe, expect, it } from "vitest";
import type { AssembledStationContext } from "./runtime-types.js";
import { validateAssembledStationContext } from "./trace.js";

const base = {
  examRunId: "exam-1",
  scenarioId: "scenario-1",
  stationOrder: 1,
} as const;

function context(formTiming: AssembledStationContext["formTiming"]): AssembledStationContext {
  return { ...base, formTiming };
}

describe("validateAssembledStationContext", () => {
  it("rejects a doorway window that ends after the encounter starts", () => {
    expect(() =>
      validateAssembledStationContext(
        context({
          doorway: { startsAtSecond: 0, endsAtSecond: 61 },
          encounter: { startsAtSecond: 60, endsAtSecond: 960 },
          note: { startsAtSecond: 960, endsAtSecond: 1260 },
        }),
        "scenario-1",
      ),
    ).toThrow(/doorway window must not end after encounter starts/);
  });

  it("rejects reversed doorway/encounter phases with individually valid windows", () => {
    expect(() =>
      validateAssembledStationContext(
        context({
          doorway: { startsAtSecond: 100, endsAtSecond: 200 },
          encounter: { startsAtSecond: 50, endsAtSecond: 90 },
          note: { startsAtSecond: 90, endsAtSecond: 120 },
        }),
        "scenario-1",
      ),
    ).toThrow(/doorway window must not end after encounter starts/);
  });

  it("rejects an encounter window that ends after the note starts", () => {
    expect(() =>
      validateAssembledStationContext(
        context({
          doorway: { startsAtSecond: 0, endsAtSecond: 60 },
          encounter: { startsAtSecond: 60, endsAtSecond: 961 },
          note: { startsAtSecond: 960, endsAtSecond: 1260 },
        }),
        "scenario-1",
      ),
    ).toThrow(/encounter window must not end after note starts/);
  });

  it("rejects reversed encounter/note phases with individually valid windows", () => {
    expect(() =>
      validateAssembledStationContext(
        context({
          encounter: { startsAtSecond: 200, endsAtSecond: 300 },
          note: { startsAtSecond: 100, endsAtSecond: 150 },
        }),
        "scenario-1",
      ),
    ).toThrow(/encounter window must not end after note starts/);
  });

  it("accepts shared boundaries between phases", () => {
    const value = context({
      doorway: { startsAtSecond: 0, endsAtSecond: 60 },
      encounter: { startsAtSecond: 60, endsAtSecond: 960 },
      note: { startsAtSecond: 960, endsAtSecond: 1260 },
    });

    expect(validateAssembledStationContext(value, "scenario-1")).toEqual(value);
  });

  it("accepts gaps between phases", () => {
    const value = context({
      doorway: { startsAtSecond: 0, endsAtSecond: 50 },
      encounter: { startsAtSecond: 60, endsAtSecond: 900 },
      note: { startsAtSecond: 960, endsAtSecond: 1260 },
    });

    expect(validateAssembledStationContext(value, "scenario-1")).toEqual(value);
  });

  it("accepts an absent doorway when encounter and note do not overlap", () => {
    const value = context({
      encounter: { startsAtSecond: 60, endsAtSecond: 960 },
      note: { startsAtSecond: 960, endsAtSecond: 1260 },
    });

    expect(validateAssembledStationContext(value, "scenario-1")).toEqual(value);
  });
});
