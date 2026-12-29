/**
 * Pure loco-ground route extension, split out of `loco-ground-tap-mod.ts` so
 * the footstep-plan amplitude module can lengthen/shorten a route without
 * importing the tap. Behaviour unchanged.
 */

type Xyz = { x: number; y: number; z: number };

export const LOCO_GROUND_ROUTE_METERS = 6;

/**
 * Extend a resolved approach to a straight LOCO_GROUND_ROUTE_METERS walk.
 *
 * Pure over plain data: `start` moves back along the start->target axis until
 * the route is 6 m, and collinear waypoints at 0.35 m spacing (the shipped
 * `APPROACH_WAYPOINT_SPACING_METERS`) are prepended so the executor's
 * polyline length — the number the walk stops on — matches. Heading radians
 * are copied from the existing first waypoint. Returns null when the route is
 * already long enough (nothing to do) so the caller keeps the shipped plan.
 */
export function extendLocoGroundRoute(input: {
  start: Xyz;
  target: Xyz;
  waypoints: ReadonlyArray<{ position: Xyz; headingRadians: number }>;
  routeMeters?: number;
}): { start: Xyz; waypoints: Array<{ position: Xyz; headingRadians: number }> } | null {
  const routeMeters = input.routeMeters ?? LOCO_GROUND_ROUTE_METERS;
  const dx = input.target.x - input.start.x;
  const dz = input.target.z - input.start.z;
  const length = Math.hypot(dx, dz);
  if (!(length > 0) || length >= routeMeters) return null;
  const unit = { x: dx / length, z: dz / length };
  const start: Xyz = {
    x: input.target.x - unit.x * routeMeters,
    y: input.start.y,
    z: input.target.z - unit.z * routeMeters,
  };
  const first = input.waypoints[0];
  const headingRadians = first?.headingRadians ?? Math.atan2(unit.x, unit.z);
  const firstY = first?.position.y ?? input.start.y;
  const added: Array<{ position: Xyz; headingRadians: number }> = [];
  const extension = routeMeters - length;
  const spacing = 0.35;
  const steps = Math.max(1, Math.ceil(extension / spacing));
  for (let i = steps; i >= 1; i -= 1) {
    const back = (i / steps) * extension;
    added.push({
      position: {
        x: input.start.x - unit.x * back,
        y: firstY,
        z: input.start.z - unit.z * back,
      },
      headingRadians,
    });
  }
  return { start, waypoints: [...added, ...input.waypoints.map((w) => ({ ...w }))] };
}
