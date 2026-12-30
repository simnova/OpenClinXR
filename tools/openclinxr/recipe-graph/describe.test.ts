import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { describeTool, REPO, stepToolSha256 } from "./describe.js";
import { skinHighStep } from "./steps/skin-high.js";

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

describe("stepToolSha256", () => {
  it("keeps the tool's own stamp for a step without helper files", () => {
    expect(stepToolSha256("abc", undefined)).toBe("abc");
    expect(stepToolSha256("abc", [])).toBe("abc");
  });

  it("changes with the tool and with the helper files' contents", () => {
    const one = stepToolSha256("abc", ["tools/openclinxr/recipe-graph/describe.ts"]);
    expect(one).not.toBe("abc");
    expect(stepToolSha256("abc", ["tools/openclinxr/recipe-graph/describe.ts"])).toBe(one);
    expect(stepToolSha256("abd", ["tools/openclinxr/recipe-graph/describe.ts"])).not.toBe(one);
    expect(stepToolSha256("abc", ["tools/openclinxr/recipe-graph/types.ts"])).not.toBe(one);
  });

  it("the 4K skin step names every local script its tool runs or imports", () => {
    const home = dirname(skinHighStep.tool);
    const named = new Set([skinHighStep.tool, ...(skinHighStep.helperFiles ?? [])]);
    const missing: string[] = [];
    for (const file of named) {
      if (!file.endsWith(".py")) continue;
      const text = readFileSync(resolve(REPO, file), "utf8");
      const used = [
        ...[...text.matchAll(/HERE \/ "data" \/ "([\w.-]+)"/g)].map((m) => `data/${m[1]}`),
        ...[...text.matchAll(/^\s*\("(\w+\.py)",/gm)].map((m) => String(m[1])),
        ...[...text.matchAll(/^\s*from (ops|lib) import (\w+)/gm)].map((m) => `${m[1]}/${m[2]}.py`),
        ...[...text.matchAll(/^\s*from (ops|lib)\.(\w+) import/gm)].map((m) => `${m[1]}/${m[2]}.py`),
      ].map((path) => `${home}/${path}`);
      for (const path of used) if (existsSync(resolve(REPO, path)) && !named.has(path)) missing.push(`${file} uses ${path}`);
    }
    expect(missing).toEqual([]);
  });
});
