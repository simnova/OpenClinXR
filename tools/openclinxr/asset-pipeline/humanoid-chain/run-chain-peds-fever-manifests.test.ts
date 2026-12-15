import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { validateManifest } from "./run-chain";

const MANIFEST_DIR = join(
  process.cwd(),
  "tools/openclinxr/asset-pipeline/humanoid-chain/manifests",
);

describe("peds fever shipped actor post-export manifests", () => {
  it.each([
    ["patient_noah_chen_v1", "patient_noah_chen_v1.post-export.json", 2],
    ["parent_mei_chen_v1", "parent_mei_chen_v1.post-export.json", 1],
  ] as const)("loads %s through the chain manifest validator", (actorId, file, stageCount) => {
    const raw = JSON.parse(readFileSync(join(MANIFEST_DIR, file), "utf8"));
    const manifest = validateManifest(raw);

    expect(manifest.actorId).toBe(actorId);
    expect(manifest.materialize?.tool).toBe(
      "tools/openclinxr/evidence/blender/materialize_mpfb_humanoid_candidate.py",
    );
    expect(manifest.stages).toHaveLength(stageCount);
    expect(manifest.excluded).toEqual([]);
  });
});
