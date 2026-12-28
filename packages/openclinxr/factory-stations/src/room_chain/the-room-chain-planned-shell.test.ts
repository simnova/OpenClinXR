/**
 * LAY2 Part A: runRoomChain takes the plan's size/door or refuses plainly —
 * before any Blender stage runs (these calls must reject fast, no build).
 */
import { describe, expect, it } from "vitest";
import { runRoomChain } from "@openclinxr/factory-stations/room-chain";

describe("runRoomChain planned shell (LAY2)", () => {
  it("refuses a size outside the plan's standard sizes", async () => {
    await expect(
      runRoomChain({ environmentId: "ob_triage_room_v1", widthM: 5.0, depthM: 4.0, outDir: "/tmp/lay2-never" }),
    ).rejects.toThrow("not one of the standard sizes");
  });

  it("refuses a door that leaves the wall", async () => {
    await expect(
      runRoomChain({
        environmentId: "ob_triage_room_v1", widthM: 4.8, depthM: 3.9,
        doorHingeX: 4.5, doorWidthM: 0.9, outDir: "/tmp/lay2-never",
      }),
    ).rejects.toThrow("leaves the south wall");
  });

  it("refuses a flush-corner door with the cutter-margin sentence", async () => {
    await expect(
      runRoomChain({
        environmentId: "ob_triage_room_v1", widthM: 4.8, depthM: 3.9,
        doorHingeX: 3.9, doorWidthM: 0.9, outDir: "/tmp/lay2-never",
      }),
    ).rejects.toThrow("too close to a corner");
  });

  it("a refused plan fails with the plan's own sentence, unbuilt", async () => {
    const refusal = "This emergency treatment bay cannot fit everything: the plan needs 9.99 m deep.";
    await expect(
      runRoomChain({ environmentId: "ob_triage_room_v1", layoutRefusal: refusal, outDir: "/tmp/lay2-never" }),
    ).rejects.toThrow(refusal);
  });

  it("refuses half a planned size or half a planned door", async () => {
    await expect(
      runRoomChain({ environmentId: "ob_triage_room_v1", widthM: 4.8, outDir: "/tmp/lay2-never" }),
    ).rejects.toThrow("needs both width and depth");
    await expect(
      runRoomChain({ environmentId: "ob_triage_room_v1", widthM: 4.8, depthM: 3.9, doorHingeX: 2.0, outDir: "/tmp/lay2-never" }),
    ).rejects.toThrow("needs both its hinge position and its width");
  });
});
