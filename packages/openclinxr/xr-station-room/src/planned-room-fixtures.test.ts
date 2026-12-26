import { Group } from "three";
import { describe, expect, it } from "vitest";
import { removeTemplateFixtures } from "./planned-room-fixtures.js";

describe("a planned room holds only what its plan lists", () => {
  it("removes every template prop, including a counter that no planned item touches", () => {
    const room = new Group();
    for (const slotId of ["stretcher", "work_surface", "door_leaf", "wall_board", "family_chair", "learner_start"]) {
      const prop = new Group();
      prop.userData["fixtureSlotId"] = slotId;
      room.add(prop);
    }
    const shell = new Group();
    room.add(shell);
    expect(removeTemplateFixtures(room)).toEqual(["stretcher", "work_surface", "door_leaf", "wall_board", "family_chair"]);
    expect(room.children.map((c) => c.userData["fixtureSlotId"])).toEqual(["learner_start", undefined]);
    expect(room.children).toContain(shell);
  });
});
