import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROOM_CHAIN_RECIPES } from "@openclinxr/factory-stations/room-chain";
import { describe, expect, it } from "vitest";
import { shippedRoomEnvironments } from "./shipped-rooms.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../");

describe("shipped room environments", () => {
  it("lists exactly the recipes whose runtime-declared GLB exists", () => {
    const shipped = shippedRoomEnvironments(REPO_ROOT);
    expect(shipped.map((room) => room.environmentId).sort()).toEqual(Object.keys(ROOM_CHAIN_RECIPES).sort());
    expect(shipped.every((room) => existsSync(path.join(REPO_ROOT, "apps/ui-xr/public", room.glb)))).toBe(true);
    expect(shipped).toHaveLength(14);
  });
});
