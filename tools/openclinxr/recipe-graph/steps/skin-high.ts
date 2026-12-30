import type { RecipeStepDef } from "../types.js";

/**
 * 4K skin pack for a person made from a case: the finished case-skin run plus
 * the scanned skin relief, toned to the GLB the person ships in. PC-rendered
 * views load it; the standalone Quest browser keeps the 2K skin inside the GLB.
 * Adults only: a child's skin is computed without pore maps and stays at 2K.
 * The shipped cast gets the same treatment from case-skin/high_tier.py.
 */
export const skinHighStep: RecipeStepDef = {
  stepId: "skin_high",
  title: "4K skin pack",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/skin/case-skin/high_tier_person.py",
  runKind: "python",
  helperFiles: [
    "tools/openclinxr/asset-pipeline/skin/case-skin/high_tier_detail.py",
    "tools/openclinxr/asset-pipeline/skin/case-skin/build_high_tier.py",
    "tools/openclinxr/asset-pipeline/skin/case-skin/ops/normal_base.py",
    "tools/openclinxr/asset-pipeline/skin/case-skin/lib/skinlib.py",
    "tools/openclinxr/asset-pipeline/skin/case-skin/lib/paths.py",
    "tools/openclinxr/asset-pipeline/skin/case-skin/data/skin-relief.json",
  ],
  bind: {
    glb: { from: "artifact", ref: "eye_texture.glb" },
    case_skin_work: { from: "artifact", ref: "case_skin.work" },
    stem: { from: "stem" },
    out: { from: "output", name: "pack" },
  },
  outputs: [{ name: "pack", kind: "dir", path: "{runDir}/{stem}/skin_high/pack" }],
};
