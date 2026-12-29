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
} from "@openclinxr/room-building/room-layout";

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
    // LAY2: the plan drives the build; the sentence is now the rebuild one,
    // claimed only because a built room (builtRoom) really differs.
    expect(plan.differsText).toContain("The room that is built is");
    expect(plan.differsText).not.toContain("does not change it yet");
  });

  it("LAY2: the planned door centre keeps the generator's cutter margin from both corners", () => {
    const plan = planRoomLayout(baseInput());
    const centre = plan.room.door.hingeX + plan.room.door.widthM / 2;
    // Cutter margin 0.70 m from the outer corners (0.11 m beyond the
    // interior corners): centre must sit in [0.59, width − 0.59].
    expect(centre).toBeGreaterThanOrEqual(0.59 - 1e-9);
    expect(centre).toBeLessThanOrEqual(plan.room.widthM - 0.59 + 1e-9);
    // The eastmost flush candidate (hingeX = width − door width) is never planned.
    expect(plan.room.door.hingeX).toBeLessThan(plan.room.widthM - plan.room.door.widthM);
  });

  it("LAY2: nothing built yet claims no plan-vs-built sentence", () => {
    const plan = planRoomLayout(
      baseInput({ builtRoom: { widthM: 6.0, depthM: 4.8, ceilingHeightM: 2.65, doorWidthM: 0.95, built: false } }),
    );
    expect(plan.differsText).toBe("");
    const builtDiffering = planRoomLayout(
      baseInput({ builtRoom: { widthM: 6.0, depthM: 4.8, ceilingHeightM: 2.65, doorWidthM: 0.95, built: true } }),
    );
    expect(builtDiffering.differsText).toContain("Build the room again");
  });

  it("LAY2: a built room of the planned size says so only when its door is elsewhere", () => {
    const { widthM, depthM, door } = planRoomLayout(baseInput()).room;
    const built = { widthM, depthM, ceilingHeightM: 2.65, doorWidthM: door.widthM, built: true };
    expect(planRoomLayout(baseInput({ builtRoom: { ...built, doorHingeX: door.hingeX } })).differsText).toBe("");
    expect(planRoomLayout(baseInput({ builtRoom: { ...built, doorHingeX: door.hingeX - 0.6 } })).differsText).toContain("The door of the room that is built");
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

  it("CH5: a chair besideActorId sits the pair side by side within arm's reach, facing the learner", () => {
    const plan = planRoomLayout(
      baseInput({
        environmentId: "pediatric_urgent_care_bay_v1",
        actors: [
          { actorId: "patient_a", role: "patient", displayName: "Child Patient", placement: { supportSurface: "chair" } },
          { actorId: "mother_a", role: "family", displayName: "Mother", placement: { supportSurface: "chair", besideActorId: "patient_a" } },
          { actorId: "nurse_a", role: "nurse", displayName: "Nurse", placement: { supportSurface: "none" } },
        ],
        equipment: [],
      }),
    );
    expect(plan.status).toBe("planned");
    const child = plan.items.find((i) => i.actorId === "patient_a");
    const mother = plan.items.find((i) => i.actorId === "mother_a");
    expect(child?.kind).toBe("chair");
    expect(mother?.kind).toBe("chair");
    // Side by side: same row (z), same facing, centres one chair width plus a
    // small gap apart — within an adult's arm reach of the child.
    expect(mother?.centre.z).toBeCloseTo(child?.centre.z ?? -1, 3);
    expect(mother?.rotationDeg).toBe(child?.rotationDeg);
    const centreDist = Math.hypot((mother?.centre.x ?? 0) - (child?.centre.x ?? 0), (mother?.centre.z ?? 0) - (child?.centre.z ?? 0));
    expect(centreDist).toBeCloseTo(0.55 + 0.05, 2);
    expect(centreDist).toBeLessThan(0.7);
    // The patient's chair faces the learner (front = plan south at rotation 0),
    // and the learner stands in front of the child, within reach.
    expect(child?.rotationDeg).toBe(0);
    const learner = plan.items.find((i) => i.kind === "learner");
    expect(learner).toBeDefined();
    expect((learner?.centre.z ?? 0) - (child?.centre.z ?? 0)).toBeGreaterThan(0.5);
    expect(Math.abs((learner?.centre.x ?? 0) - (child?.centre.x ?? 0))).toBeLessThanOrEqual(0.35);
    const learnerDist = Math.hypot((learner?.centre.x ?? 0) - (child?.centre.x ?? 0), (learner?.centre.z ?? 0) - (child?.centre.z ?? 0));
    expect(learnerDist).toBeGreaterThan(0.6);
    expect(learnerDist).toBeLessThan(1.4);
    // Paired chairs do not raise side-clear or front-clear problems, and the
    // learner working in front of the seated child is not a clash.
    expect(plan.problems).toEqual([]);
  });

  it("CH5: named beside each other, or named before the bed is known, the pair still sits together", () => {
    const seat = (actorId: string, role: string, besideActorId?: string) => ({
      actorId, role, displayName: actorId, placement: { supportSurface: "chair", ...(besideActorId ? { besideActorId } : {}) },
    });
    const pairOf = (actors: RoomLayoutCaseInput["actors"]) => {
      const plan = planRoomLayout(baseInput({ actors, equipment: [] }));
      const at = (id: string) => plan.items.find((i) => i.actorId === id)!;
      return { plan, child: at("child_a"), mother: at("mother_a") };
    };
    // The mother comes first, and another patient lies on a bed: both chairs face the bed.
    const withBed = pairOf([
      seat("mother_a", "family", "child_a"),
      seat("child_a", "patient"),
      { actorId: "sibling_a", role: "patient", displayName: "sibling_a", placement: { supportSurface: "bed" } },
    ]);
    const mutual = pairOf([seat("mother_a", "family", "child_a"), seat("child_a", "patient", "mother_a")]);
    // Only the child is named beside the mother: the same pair, still facing the learner.
    const childNamed = pairOf([seat("mother_a", "family"), seat("child_a", "patient", "mother_a")]);
    expect(childNamed.child.rotationDeg).toBe(0);
    expect(childNamed.plan.items.find((i) => i.kind === "learner")!.centre.z).toBeGreaterThan(childNamed.child.centre.z);
    // Both parents beside the child: one on each side.
    const parents = pairOf([seat("child_a", "patient"), seat("mother_a", "family", "child_a"), seat("father_a", "family", "child_a")]);
    const father = parents.plan.items.find((i) => i.actorId === "father_a")!;
    expect(father.centre.z).toBeCloseTo(parents.child.centre.z, 3);
    expect(father.centre.x + parents.mother.centre.x).toBeCloseTo(2 * parents.child.centre.x, 2);
    for (const { child, mother } of [withBed, mutual, childNamed, parents]) {
      expect(mother.rotationDeg).toBe(child.rotationDeg);
      expect(mother.centre.z).toBeCloseTo(child.centre.z, 3);
      expect(Math.abs(mother.centre.x - child.centre.x)).toBeCloseTo(0.6, 2);
    }
    expect(withBed.child.rotationDeg).toBe(180);
    expect(mutual.child.rotationDeg).toBe(0);
  });

  it("CH5: nobody stands in the clear floor in front of a relative's chair at a bedside", () => {
    const plan = planRoomLayout(
      baseInput({
        actors: [
          { actorId: "patient_a", role: "patient", displayName: "Patient", placement: { supportSurface: "bed" } },
          { actorId: "relative_a", role: "family", displayName: "Relative", placement: { supportSurface: "chair" } },
        ],
      }),
    );
    const front = plan.items.find((i) => i.actorId === "relative_a")!.workingSpaces.find((s) => s.role === "front")!.rect;
    for (const other of plan.items.filter((i) => i.kind === "learner" || i.kind === "person")) {
      const apart =
        other.centre.x + other.footprint.w / 2 <= front.x + 0.001 || other.centre.x - other.footprint.w / 2 >= front.x + front.w - 0.001 ||
        other.centre.z + other.footprint.d / 2 <= front.z + 0.001 || other.centre.z - other.footprint.d / 2 >= front.z + front.d - 0.001;
      expect(apart, `${other.name} stands in front of the relative`).toBe(true);
    }
  });

  it("CH5: without besideActorId two chairs keep their side clear space apart", () => {
    const plan = planRoomLayout(
      baseInput({
        environmentId: "pediatric_urgent_care_bay_v1",
        actors: [
          { actorId: "patient_a", role: "patient", displayName: "Child Patient", placement: { supportSurface: "chair" } },
          { actorId: "mother_a", role: "family", displayName: "Mother", placement: { supportSurface: "chair" } },
        ],
        equipment: [],
      }),
    );
    const child = plan.items.find((i) => i.actorId === "patient_a");
    const mother = plan.items.find((i) => i.actorId === "mother_a");
    const centreDist = Math.hypot((mother?.centre.x ?? 0) - (child?.centre.x ?? 0), (mother?.centre.z ?? 0) - (child?.centre.z ?? 0));
    // Without the pairing the side-clear strips keep the chairs out of a
    // same-row, arm's-reach adjacency (they may still sit diagonally apart).
    const sameRowBeside = Math.abs((mother?.centre.z ?? 0) - (child?.centre.z ?? 0)) < 0.01 && centreDist < 0.7;
    expect(sameRowBeside).toBe(false);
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

  it("things the case names but the room cannot hold are listed as no-space, not as missing information", () => {
    const actors: RoomLayoutCaseInput["actors"] = Array.from({ length: 14 }, (_unused, i) => ({
      actorId: `relative_${i}`,
      role: "family",
      displayName: `Relative ${i}`,
      placement: { supportSurface: "chair" },
    }));
    const plan = planRoomLayout(baseInput({ actors }));
    expect(plan.contents.some((c) => c.status === "no-space")).toBe(true);
    expect(plan.contents.some((c) => c.status === "missing")).toBe(false);
  });

  it("automatic places pass the checker for every support, room type and a full equipment list", () => {
    for (const supportSurface of ["bed", "stretcher", "exam_table", "chair"]) {
      for (const environmentId of ["ob_triage_room_v1", "surgical_ward_room_v1"]) {
        for (let seed = 1; seed <= 5; seed += 1) {
          const plan = planRoomLayout(
            baseInput({
              seed,
              environmentId,
              actors: [
                { actorId: "patient_a", role: "patient", displayName: "Test Patient", placement: { supportSurface } },
                { actorId: "relative_a", role: "family", displayName: "Test Relative", placement: { supportSurface: "chair" } },
                { actorId: "nurse_a", role: "nurse", displayName: "Test Nurse", placement: { supportSurface: "none" } },
              ],
              equipment: ["bedside-monitor", "ecg-cart", "iv-pole"],
            }),
          );
          const clashes = plan.problems.filter((p) => / overlap | stands in | too close | sticks out | reaches past /.test(p));
          expect(clashes, `${supportSurface} ${environmentId} seed ${seed}`).toEqual([]);
        }
      }
    }
  });

  it("the learner may stand beside the bed but not at its foot", () => {
    const plan = planRoomLayout(baseInput());
    const bed = plan.items.find((i) => i.kind === "support") as (typeof plan.items)[number];
    const foot = bed.workingSpaces.find((s) => s.role === "foot")?.rect as { x: number; z: number; w: number; d: number };
    const moved = planRoomLayout(
      baseInput({ moves: { learner: { x: foot.x + foot.w / 2, z: foot.z + foot.d / 2, rotationDeg: 0 } } }),
    );
    expect(plan.problems).toEqual([]);
    expect(moved.problems.some((p) => p.includes("Learner stands in clear space at the foot"))).toBe(true);
  });

  it("the services panel is on the wall at the head of the bed", () => {
    const plan = planRoomLayout(baseInput());
    const bed = plan.items.find((i) => i.kind === "support") as (typeof plan.items)[number];
    const panel = plan.room.wallFixtures.find((f) => f.name === "Medical services panel");
    const head = bed.workingSpaces.find((s) => s.role === "head")?.rect;
    expect(panel?.wall).toBe("west");
    expect(head?.x).toBeCloseTo(0, 3);
    expect(panel?.fromM).toBeLessThan(bed.centre.z);
    expect((panel?.fromM ?? 0) + (panel?.lengthM ?? 0)).toBeGreaterThan(bed.centre.z);
  });

  it("a suggested chair for the patient is planned as a chair, not as a bed", () => {
    const plan = planRoomLayout(
      baseInput({
        actors: [{ actorId: "patient_a", role: "patient", displayName: "Test Patient" }],
        supportSuggestion: "chair",
        supportSuggestionSource: "ai",
      }),
    );
    expect(plan.items.find((i) => i.actorId === "patient_a")?.kind).toBe("chair");
    expect(plan.contents.find((c) => c.actorId === "patient_a")?.note).toContain("AI draft");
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
