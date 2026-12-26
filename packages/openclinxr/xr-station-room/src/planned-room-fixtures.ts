import type { Object3D } from "three";

/**
 * A planned room holds only what its plan lists, so the room template's own
 * props (counter, door leaf, wall board, default bed and chairs) are removed.
 * The learner start marker stays. Returns the removed slot ids.
 */
export function removeTemplateFixtures(stationEnvironment: Object3D): string[] {
  const roots = stationEnvironment.children.filter((child) => {
    const slotId = child.userData["fixtureSlotId"];
    return typeof slotId === "string" && slotId !== "learner_start";
  });
  const removed = roots.map((root) => String(root.userData["fixtureSlotId"]));
  for (const root of roots) root.removeFromParent();
  stationEnvironment.userData["openClinXrPlannedRemovedFixtureSlotIds"] = removed;
  return removed;
}
