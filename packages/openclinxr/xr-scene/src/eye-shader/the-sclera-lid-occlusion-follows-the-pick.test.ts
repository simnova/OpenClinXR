// Card tsk_4f558331cd1da0f3 SCLERA-LID-OCCLUSION.
// NONE close: pick.json 53b739d7b09225bdc90fc5837ac442cfb5d64ceaff0a505b3b0aa480e5310b38
// (cap57 2026-11-22); sweep s in {0.33, 0.67, 1.0} went 0/3 clean (gate.json); the residual is
// structural (medial bright bars, grey limbus ring, 2x catchlights), so a strength scalar cannot
// close it. main.ts installs no lid-ray occlusion; the file name predates the verdict.
//
// IS-91 Clause D: the main.ts readFileSync checks moved to
// apps/ui-xr/src/the-sclera-lid-occlusion-follows-the-pick.source-contract.test.ts
// (owning package for main.ts). This file keeps only xr-scene-owned assertions.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function testRepoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("workspace root (pnpm-workspace.yaml) not found");
}

const PICK_PATH =
  "/Volumes/files/openclinxr-assets/store/aisha-parity/sclera-occ/pick.json";

const BLOCKED =
  "sclera BLOCKED at the runtime-vs-Cycles shading difference " +
  "(tsk_4f558331cd1da0f3, last sclera attempt); installing lid-ray occlusion needs a new " +
  "graded per-band sweep";

const INSTALLER_IDENTIFIERS = [
  "installEyeSpecularOcclusion",
  "eyeLidOcclusionStrength",
  "eye-lid-ray",
  "eye-specular-occlusion",
  "eyeLidDiffuseOcclusion",
];

const FORBIDDEN_XR_SCENE_MODULES = [
  "src/eye-shader/eye-specular-occlusion.ts",
  "src/eye-shader/eye-lid-ray-glsl.ts",
  "src/eye-shader/eye-lid-ray-proxy.ts",
  "src/eye-shader/eye-lid-aperture.ts",
];

function hitIdentifiers(haystack: string): string[] {
  return INSTALLER_IDENTIFIERS.filter((id) => haystack.includes(id));
}

describe("the sclera lid occlusion follows the pick", () => {
  it("N3: xr-scene ships no eye-specular-occlusion / eye-lid-ray module", () => {
    const root = testRepoRoot();
    const present = FORBIDDEN_XR_SCENE_MODULES.filter((rel) =>
      existsSync(join(root, "packages/openclinxr/xr-scene", rel)),
    );
    expect(
      present,
      `remove ${present.join(", ") || "the lid-ray module"} from packages/openclinxr/xr-scene; ` +
        `a reviewer-added module must default off and needs a new graded per-band sweep. ` +
        `${BLOCKED} (see ${PICK_PATH})`,
    ).toEqual([]);
    const pkg = JSON.parse(
      readFileSync(join(root, "packages/openclinxr/xr-scene/package.json"), "utf8"),
    ) as { exports?: Record<string, unknown> };
    const subpaths = Object.keys(pkg.exports ?? {});
    const hits = subpaths.filter((sub) => hitIdentifiers(sub).length > 0);
    expect(
      hits,
      `remove the lid-ray export subpath (${hits.join(", ") || "none found"}) from ` +
        `packages/openclinxr/xr-scene/package.json; a reviewer-added export must default off and ` +
        `needs a new graded per-band sweep. ${BLOCKED} (see ${PICK_PATH})`,
    ).toEqual([]);
  });
});
