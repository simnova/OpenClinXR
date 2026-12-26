/**
 * LAY1 planner tests: overlap, blocked door, bed against a wall, too much
 * for the largest size, determinism, a faculty move kept after re-planning,
 * the chair case and the trolley case, plus the missing-item rule.
 */
import { describe, expect, it } from "vitest";
import {
  checkRoomLayoutPlan,
  deriveWorkingSpaces,
  planRoomLayout,
  type RoomLayoutCaseInput,
} from "../room-layout.js";

const SIZES: RoomLayoutCaseInput["sizes"] = {
  bed: { widthM: 2.1, depthM: 0.95, source: "measured test bed GLB" },
  stretcher: { widthM: 2.0, depthM: 0.8, source: "measured test stretcher GLB" },
  exam_table: { widthM: 1.9, depthM: 0.65, source: "measured test exam table GLB" },
  chair: { widthM: 0.55, depthM: 0.55, source: "measured test chair GLB" },
  "bedside-monitor": { widthM: 0.6, depthM: 0.55, source: "measured test monitor GLB" },
  "ecg-cart": { widthM: 0.7, depthM: 0.6, source: "measured test ecg cart GLB" },
  "iv-pole": { widthM: 0.55, depthM: 0.55, source: "measured test iv pole GLB" },
};

function baseInput(overrides: Partial<RoomLayoutCaseInput> = {}): RoomLayoutCaseInput {
  return {
    scenarioId: "lay1_test_v1",
    seed: 7,
    environmentId: "ob_triage_room_v1",
    actors: [
      { actorId: "patient_a", role: "patient", displayName: "Test Patient", placement: { supportSurface: "bed" } },
      { actorId: "relative_a", role: "family", displayName: "Test Relative", placement: { supportSurface: "chair" } },
    ],
    equipment: ["bedside-monitor"],
    learningObjectives: ["Assess the patient"],
    sizes: SIZES,
    moves: {},
    builtRoom: { widthM: 6.0, depthM: 4.8, ceilingHeightM: 2.65, doorWidthM: 0.95 },
    ...overrides,
  };
}

describe("planRoomLayout", () => {
  it("places the bed, chair, monitor and learner with sourced working space, and sizes the room", () => {
    const plan = planRoomLayout(baseInput());
    expect(plan.status).toBe("planned");
    expect(plan.room.widthM * plan.room.depthM).toBeGreaterThanOrEqual(plan.room.minAreaM2);
    const bed = plan.items.find((i) => i.kind === "support");
    expect(bed?.supportKind).toBe("bed");
    const side = bed?.workingSpaces.find((s) => s.id === "side-south");
    expect(side?.rect.d).toBeCloseTo(1.1, 3);
    expect(side?.sourceRowId).toBe("bed-side-access");
    const chair = plan.items.find((i) => i.kind === "chair");
    expect(chair?.actorId).toBe("relative_a");
    expect(chair?.workingSpaces.find((s) => s.id === "front")?.rect.d).toBeCloseTo(1.22, 3);
    expect(plan.items.some((i) => i.kind === "equipment")).toBe(true);
    expect(plan.items.some((i) => i.kind === "learner")).toBe(true);
    expect(plan.learnerActions).toEqual(["Assess the patient"]);
    expect(plan.problems).toEqual([]);
    expect(plan.differsText).toContain("does not change it yet");
  });

  it("is deterministic: same case and seed give a byte-identical plan", () => {
    const input = baseInput();
    expect(planRoomLayout(input)).toEqual(planRoomLayout(JSON.parse(JSON.stringify(input)) as RoomLayoutCaseInput));
  });

  it("chair case: a seated relative gets a chair item with front clear floor space", () => {
    const plan = planRoomLayout(baseInput());
    const chair = plan.items.find((i) => i.itemId === "chair-relative_a");
    expect(chair).toBeDefined();
    expect(chair?.name).toContain("Chair");
    expect(chair?.workingSpaces.map((s) => s.id)).toEqual(["front", "side-west", "side-east"]);
  });

  it("trolley case: a stretcher patient gets trolley working space on both sides", () => {
    const plan = planRoomLayout(
      baseInput({
        actors: [{ actorId: "patient_a", role: "patient", displayName: "Test Patient", placement: { supportSurface: "stretcher" } }],
        equipment: [],
      }),
    );
    const trolley = plan.items.find((i) => i.kind === "support");
    expect(trolley?.supportKind).toBe("stretcher");
    expect(trolley?.name).toContain("Trolley");
    expect(trolley?.workingSpaces.find((s) => s.id === "side-north")?.sourceRowId).toBe("trolley-side-access");
    expect(trolley?.workingSpaces.find((s) => s.id === "side-north")?.rect.d).toBeCloseTo(1.1, 3);
  });

  it("overlap: two items moved onto each other are reported in plain words", () => {
    const first = planRoomLayout(baseInput());
    const chair = first.items.find((i) => i.kind === "chair") as (typeof first.items)[number];
    const monitor = first.items.find((i) => i.kind === "equipment") as (typeof first.items)[number];
    const moved = planRoomLayout(
      baseInput({ moves: { [monitor.itemId]: { x: chair.centre.x, z: chair.centre.z, rotationDeg: 0 } } }),
    );
    expect(moved.problems.some((p) => p.includes("overlap"))).toBe(true);
  });

  it("blocked door: an item in the door swing is reported", () => {
    const plan = planRoomLayout(baseInput());
    const chair = plan.items.find((i) => i.kind === "chair") as (typeof plan.items)[number];
    const swing = plan.room.door.swingRect;
    chair.centre = { x: swing.x + swing.w / 2, z: swing.z + swing.d / 2 };
    chair.workingSpaces = deriveWorkingSpaces({
      kind: chair.kind,
      centre: chair.centre,
      localW: chair.localW,
      localD: chair.localD,
      rotationDeg: chair.rotationDeg,
    });
    const problems = checkRoomLayoutPlan(plan);
    expect(problems.some((p) => p.includes("door cannot open"))).toBe(true);
  });

  it("bed against a wall: the north bedside space reaching past the wall is reported", () => {
    const plan = planRoomLayout(baseInput());
    const bed = plan.items.find((i) => i.kind === "support") as (typeof plan.items)[number];
    const moved = planRoomLayout(
      baseInput({
        moves: {
          [bed.itemId]: { x: bed.centre.x, z: bed.footprint.d / 2, rotationDeg: bed.rotationDeg },
        },
      }),
    );
    expect(moved.problems.some((p) => p.includes("reaches past the north wall"))).toBe(true);
    const northStrip = moved.items.find((i) => i.itemId === bed.itemId)?.workingSpaces.find((s) => s.id === "side-north");
    expect(northStrip?.rect.z).toBeLessThan(0);
  });

  it("too much for the largest size: refusal names what does not fit", () => {
    const actors: RoomLayoutCaseInput["actors"] = [
      { actorId: "patient_a", role: "patient", displayName: "Test Patient", placement: { supportSurface: "bed" } },
    ];
    for (let i = 0; i < 14; i += 1) {
      actors.push({ actorId: `relative_${i}`, role: "family", displayName: `Relative ${i}`, placement: { supportSurface: "chair" } });
    }
    const plan = planRoomLayout(baseInput({ environmentId: "surgical_ward_room_v1", actors, equipment: ["bedside-monitor", "ecg-cart", "iv-pole"] }));
    expect(plan.status).toBe("refused");
    expect(plan.refusal).toBeDefined();
    expect(plan.refusal?.toLowerCase()).toContain("does not fit");
    expect(plan.problems[0]).toBe(plan.refusal);
  });

  it("a faculty move is kept after re-planning (recompile)", () => {
    const first = planRoomLayout(baseInput());
    const chair = first.items.find((i) => i.kind === "chair") as (typeof first.items)[number];
    const target = { x: roundTo(chair.centre.x + 0.6, 2), z: roundTo(chair.centre.z + 0.3, 2), rotationDeg: 90 };
    const moved = planRoomLayout(baseInput({ moves: { [chair.itemId]: target } }));
    const after = moved.items.find((i) => i.itemId === chair.itemId);
    expect(after?.moved).toBe(true);
    expect(after?.centre).toEqual({ x: target.x, z: target.z });
    expect(after?.rotationDeg).toBe(90);
    // Re-planning the same saved case again (a recompile) keeps the move.
    const again = planRoomLayout(baseInput({ moves: { [chair.itemId]: target } }));
    expect(again.items.find((i) => i.itemId === chair.itemId)?.centre).toEqual(after?.centre);
    expect(again).toEqual(moved);
  });

  it("missing support is shown missing, never invented; a suggestion is labelled as suggested", () => {
    const noPlacement = planRoomLayout(
      baseInput({ actors: [{ actorId: "patient_a", role: "patient", displayName: "Test Patient" }] }),
    );
    expect(noPlacement.items.some((i) => i.kind === "support")).toBe(false);
    expect(noPlacement.contents.some((c) => c.status === "missing" && c.note.includes("does not say"))).toBe(true);

    const suggested = planRoomLayout(
      baseInput({
        actors: [{ actorId: "patient_a", role: "patient", displayName: "Test Patient" }],
        supportSuggestion: "bed",
        supportSuggestionSource: "ai",
      }),
    );
    expect(suggested.items.some((i) => i.kind === "support")).toBe(true);
    expect(suggested.contents.find((c) => c.kind === "support")?.note).toContain("AI draft");
  });

  it("every working-space row is sourced with a link or marked our assumption", () => {
    const plan = planRoomLayout(baseInput());
    for (const row of plan.workingSpaceTable) {
      if (row.assumption) {
        expect(row.sourceName).toBe("Our assumption");
        expect(row.sourceUrl).toBe("");
      } else {
        expect(row.sourceUrl).toMatch(/^https:\/\//);
        expect(row.quote.length).toBeGreaterThan(20);
      }
    }
    expect(plan.workingSpaceTable.some((r) => r.id === "bed-side-access" && !r.assumption)).toBe(true);
    expect(plan.workingSpaceTable.some((r) => r.id === "turning-space" && !r.assumption)).toBe(true);
  });
});

function roundTo(n: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}
