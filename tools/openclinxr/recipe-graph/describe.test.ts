import { describe, expect, it } from "vitest";

import { describeTool } from "./describe.js";

describe("describeTool", () => {
  it("reads python argparse flags without running the tool body", () => {
    const desc = describeTool("tools/openclinxr/asset-pipeline/anny/generate_mesh.py");
    expect(desc.schema).toBe("openclinxr.recipe-argparse.v1");
    expect(new Set(desc.args.map((a) => a.dest))).toEqual(new Set(["params", "output", "manifest", "gltf"]));
  });

  it("surfaces the materializer's garment tables incl. output-stem keys", () => {
    const desc = describeTool("tools/openclinxr/evidence/blender/materialize_mpfb_humanoid_candidate.py");
    expect(desc.tables?.["LOWER_GARMENT_BY_REFERENCE"]).toBeDefined();
    expect(desc.tables?.["LOWER_GARMENT_BY_OUTPUT_STEM"]?.["mpfb-ob-patient-aisha"]).toBe(
      "punkduck_female_tight_jeans",
    );
    expect(desc.tables?.["SHOE_BY_REFERENCE"]?.["None"]).toBe("toigo_mj_cloth_shoes");
  });

  it("reads node:util parseArgs options for .mjs tools", () => {
    const desc = describeTool("packages/openclinxr/stations/humanoid-lod/build.mjs");
    expect(desc.schema).toBe("openclinxr.recipe-argparse.v1");
    expect(new Set(desc.args.map((a) => a.dest))).toEqual(new Set(["source", "out", "profile", "help"]));
  });

  it("refuses unknown extensions", () => {
    expect(() => describeTool("tools/openclinxr/recipe-graph/types.ts")).toThrow();
  });
});
