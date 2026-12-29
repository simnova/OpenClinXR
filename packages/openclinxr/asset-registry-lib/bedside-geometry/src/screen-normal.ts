import type { WorldAabb } from "./bedside-clearance.js";
import type { Vector3 } from "./bedside-target.js";

/** Centre of an AABB. */
export function centreOf(bounds: WorldAabb): Vector3 {
  return {
    x: (bounds.min.x + bounds.max.x) / 2,
    y: (bounds.min.y + bounds.max.y) / 2,
    z: (bounds.min.z + bounds.max.z) / 2,
  };
}

/**
 * The screen's outward normal: the axis the box is THINNEST along, pointed away from the wall.
 *
 * The shipped monitor is `BoxGeometry(0.8, 0.55, 0.08)` (xr-station-room/src/index.ts:346), so its
 * thin axis is Z and the screen faces along ±Z. `roomCentre` disambiguates the sign — a screen
 * faces into the room it is mounted in, not through the wall behind it.
 */
export function screenNormal(bounds: WorldAabb, roomCentre: Vector3): Vector3 {
  const centre = centreOf(bounds);
  const spans = {
    x: bounds.max.x - bounds.min.x,
    y: bounds.max.y - bounds.min.y,
    z: bounds.max.z - bounds.min.z,
  };
  const thinnest = spans.x <= spans.y && spans.x <= spans.z ? "x" : spans.z <= spans.y ? "z" : "y";
  const towardRoom = roomCentre[thinnest] - centre[thinnest];
  const sign = towardRoom >= 0 ? 1 : -1;
  return { x: thinnest === "x" ? sign : 0, y: thinnest === "y" ? sign : 0, z: thinnest === "z" ? sign : 0 };
}
