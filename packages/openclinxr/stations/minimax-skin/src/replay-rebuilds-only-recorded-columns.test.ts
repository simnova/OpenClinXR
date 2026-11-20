import { describe, expect, it } from "vitest";
import { parseArgs, replayColumns } from "./run-case.js";

const ids = ["peds_asthma_parent_anxiety_v1", "parent_tara_johnson_v1"];

describe("replay rebuilds only recorded columns", () => {
  it("takes the columns that carry an .mhmat in the run report, nothing else", () => {
    const files = {
      "control/albedo.png": "a",
      "control/minimax_skin_x_control.mhmat": "b",
      "route-A/normal.png": "c",
      "route-A/minimax_skin_x_A.mhmat": "d",
      "route-B/albedo.png": "e",
      "renders/control-face.png": "f",
      "regions/face-crop.png": "g",
    };
    expect(replayColumns(files)).toEqual(["control", "route-A"]);
  });

  it("refuses --replay combined with --run, --from or --control-only", () => {
    expect(parseArgs([...ids, "--replay", "/r/run3"]).replay).toBe("/r/run3");
    expect(() => parseArgs([...ids, "--replay", "/r/run3", "--control-only"])).toThrow(/--replay takes no/);
    expect(() => parseArgs([...ids, "--replay", "/r/run3", "--run", "/r/run3", "--from", "render"])).toThrow(/--replay takes no/);
  });
});
