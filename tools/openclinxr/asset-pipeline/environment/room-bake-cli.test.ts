import path from "node:path";
import { describe, expect, it } from "vitest";
import { measureRoomBakeGlb } from "./room-bake-cli.js";

describe("room-bake CLI NodeIO", () => {
  it("reads the shipped pediatric fever room with its required glTF extensions", async () => {
    const room = path.resolve(
      "apps/ui-xr/public/xr-assets/environment/infinigen-pediatric-fever-urgent-care.glb",
    );
    const measure = await measureRoomBakeGlb(room);
    expect(measure.meshes).toBeGreaterThan(0);
    expect(measure.materials).toBeGreaterThan(0);
    expect(measure.tris).toBeGreaterThan(0);
  });
});
