/**
 * LAY2 mapping tests: the one plan<->GLB/runtime mapping, door rules, and
 * the measured GLB frame of a shipped chain room. Frame values below are
 * the OB triage chain room measured in the LAY2 result (interior centre
 * z +0.08 in GLB, all-centre 0; descriptor depth 3.05 → floor centre
 * z −0.575).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  measureRoomGlbFrame,
  roomLayoutCoordinates,
  type RoomGlbFrame,
} from "@openclinxr/room-building/room-layout";

const {
  headingForDirection,
  isStandardRoomSize,
  planHeadDirectionRuntime,
  planToGlb,
  planToRoomLocal,
  planToRuntime,
  plannedDoorRefusal,
  plannedDoorWallOffsetM,
  SUPPORT_DECK_TOP_M,
  supineHeadingForHeadDirection,
  yawForLocalAxis,
} = roomLayoutCoordinates;

const ROOM = { widthM: 4.8, depthM: 3.9 };
const OB_FRAME: RoomGlbFrame = {
  interiorCentreGlb: { x: 0, z: 0.08 },
  allCentreGlb: { x: 0, z: 0 },
};

describe("plan -> room local / GLB / runtime", () => {
  it("room-local: NW corner is (−W/2, +D/2), SE corner (+W/2, −D/2)", () => {
    expect(planToRoomLocal({ x: 0, z: 0 }, ROOM)).toEqual({ x: -2.4, z: 1.95 });
    expect(planToRoomLocal({ x: 4.8, z: 3.9 }, ROOM)).toEqual({ x: 2.4, z: -1.95 });
    expect(planToRoomLocal({ x: 2.4, z: 1.95 }, ROOM)).toEqual({ x: 0, z: 0 });
  });

  it("runtime: NW corner lands on the measured interior north-west face", () => {
    // floorCentreZ = −3.05/2 + 0.95 = −0.575; interior offset +0.08.
    const nw = planToRuntime({ x: 0, z: 0 }, ROOM, OB_FRAME, 3.05);
    expect(nw.x).toBeCloseTo(-2.4, 9);
    expect(nw.z).toBeCloseTo(-0.575 + 0.08 + 1.95, 9);
    const centre = planToRuntime({ x: 2.4, z: 1.95 }, ROOM, OB_FRAME, 3.05);
    expect(centre).toEqual({ x: 0, z: -0.575 + 0.08 });
  });

  it("GLB: south door centre maps to glTF −z at the measured interior centre", () => {
    const doorCentre = planToGlb({ x: 4.35, z: 3.9 }, ROOM, OB_FRAME);
    expect(doorCentre.x).toBeCloseTo(1.95, 9);
    expect(doorCentre.z).toBeCloseTo(0.08 - 1.95, 9);
  });
});

describe("planned door rules", () => {
  it("standard sizes are exactly the planner's table", () => {
    expect(isStandardRoomSize(4.8, 3.9)).toBe(true);
    expect(isStandardRoomSize(6.0, 4.8)).toBe(true);
    expect(isStandardRoomSize(5.0, 4.0)).toBe(false);
    expect(isStandardRoomSize(4.8, 4.8)).toBe(false);
  });

  it("a flush-corner door is refused in plain words; a centred door passes", () => {
    expect(plannedDoorRefusal({ hingeX: 3.9, widthM: 0.9 }, 4.8)).toContain("too close to a corner");
    expect(plannedDoorRefusal({ hingeX: 4.0, widthM: 0.9 }, 4.8)).toContain("leaves the south wall");
    expect(plannedDoorRefusal({ hingeX: -0.1, widthM: 0.9 }, 4.8)).toContain("leaves the south wall");
    expect(plannedDoorRefusal({ hingeX: 2.775, widthM: 0.95 }, 6.0)).toBeNull();
  });

  it("recipe offset is plan centre minus half width", () => {
    expect(plannedDoorWallOffsetM({ hingeX: 1.95, widthM: 0.9 }, 4.8)).toBeCloseTo(0, 9);
    expect(plannedDoorWallOffsetM({ hingeX: 2.775, widthM: 0.95 }, 6.0)).toBeCloseTo(0.25, 9);
  });
});

describe("head/front yaws", () => {
  it("bed head (+x GLB) to runtime west is yaw π; stretcher head (−z) is π/2; exam head (−x) is 0", () => {
    const west = { x: -1, z: 0 };
    expect(Math.abs(yawForLocalAxis("+x", west))).toBeCloseTo(Math.PI, 9);
    expect(yawForLocalAxis("-z", west)).toBeCloseTo(Math.PI / 2, 9);
    expect(yawForLocalAxis("-x", west)).toBeCloseTo(0, 9);
  });

  it("plan head direction at default rotations is runtime west for bed (0°) and stretcher (90°)", () => {
    const bed = planHeadDirectionRuntime(0, 2.15, 0.98);
    expect(bed.x).toBeCloseTo(-1, 9);
    expect(bed.z).toBeCloseTo(0, 9);
    const stretcher = planHeadDirectionRuntime(90, 0.72, 2.0);
    expect(stretcher.x).toBeCloseTo(-1, 9);
    expect(stretcher.z).toBeCloseTo(0, 9);
    const turned = planHeadDirectionRuntime(180, 2.15, 0.98);
    expect(turned.x).toBeCloseTo(1, 9);
    expect(Math.abs(turned.z)).toBeCloseTo(0, 9);
  });

  it("supine heading for a west head direction is 0; facing north is 0", () => {
    expect(supineHeadingForHeadDirection({ x: -1, z: 0 })).toBeCloseTo(0, 9);
    expect(supineHeadingForHeadDirection({ x: 1, z: 0 })).toBeCloseTo(Math.PI, 9);
    expect(headingForDirection({ x: 0, z: 1 })).toBeCloseTo(0, 9);
  });
});

describe("measureRoomGlbFrame on a shipped chain room", () => {
  it("applies a node's rotation about x to y and z the right way round", () => {
    // A quarter turn about x sends local +y to world +z, so a ceiling 2..4 along y is centred at z = 3.
    const half = Math.SQRT1_2;
    const doc = {
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "bedroom_0/0.ceiling", mesh: 0, rotation: [half, 0, 0, half] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ min: [-1, 2, 0], max: [1, 4, 0] }],
    };
    const frame = measureRoomGlbFrame(new TextEncoder().encode(JSON.stringify(doc)));
    expect(frame?.interiorCentreGlb?.z).toBeCloseTo(3, 9);
    expect(frame?.allCentreGlb.z).toBeCloseTo(3, 9);
  });

  it("the bed surface is the mattress, below the pillow top at 0.659 m", () => {
    expect(SUPPORT_DECK_TOP_M.bed).toBeGreaterThan(0.58);
    expect(SUPPORT_DECK_TOP_M.bed).toBeLessThan(0.6);
  });

  it("reads interior centre z +0.08 and all-centre x 0 from infinigen-ob-triage.glb", () => {
    const bytes = readFileSync(
      new URL("../../../../../apps/ui-xr/public/xr-assets/environment/infinigen-ob-triage.glb", import.meta.url),
    );
    const frame = measureRoomGlbFrame(bytes);
    expect(frame).toBeDefined();
    expect(frame?.interiorCentreGlb?.x).toBeCloseTo(0, 2);
    expect(frame?.interiorCentreGlb?.z).toBeCloseTo(0.08, 2);
    expect(frame?.allCentreGlb.x).toBeCloseTo(0, 2);
  });
});
