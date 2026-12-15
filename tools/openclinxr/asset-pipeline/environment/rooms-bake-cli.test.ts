import { describe, expect, it } from "vitest";
import { planShippedRooms, runRoomsBakeCli } from "./rooms-bake-cli.js";

describe("rooms-bake shipped-room dry-run", () => {
  it("plans the pediatric fever room and names its shipped GLB", () => {
    const plans = planShippedRooms("pediatric_fever_urgent_care_bay_v1");
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      environmentId: "pediatric_fever_urgent_care_bay_v1",
      glb: "xr-assets/environment/infinigen-pediatric-fever-urgent-care.glb",
    });
    expect(plans[0]?.plan).not.toHaveProperty("issues");
  });

  it("plans all and only the 14 shipped recipe rooms", () => {
    const plans = planShippedRooms();
    expect(plans).toHaveLength(14);
    expect(plans.map((row) => row.environmentId)).not.toContain("ed_bay_v1");
  });

  it("rejects an unknown environment and names the allowed ids", async () => {
    await expect(runRoomsBakeCli(["--dry-run", "--environment", "ed_bay_v1"]))
      .rejects.toThrow(/Unknown environment ed_bay_v1; allowed ids: .*inpatient_ward_room_v1/);
  });
});
