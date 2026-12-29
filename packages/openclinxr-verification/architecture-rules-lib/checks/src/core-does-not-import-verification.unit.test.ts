import { describe, expect, it } from "vitest";
import { coreImportsVerification } from "@architecture-rules-lib/checks";

/**
 * RI11: in-memory-source counterweight tests moved from architecture-rules
 * `core-does-not-import-verification.test.ts` into the owning checks part.
 * Same inputs and expected values; the live-tree assertion stays in the
 * archunit test.
 */
describe("core does not import verification (counterweights)", () => {
  it("catches a planted core → verification edge (static and dynamic)", () => {
    const planted = coreImportsVerification({
      sources: [
        {
          file: "packages/openclinxr/xr-humanoid-animation/src/animation-loop.ts",
          text: `import { buildHumanoidSpeechEvidence } from "./gaze-evidence.js";\nconst lazy = () => import("./speech-evidence.js");`,
        },
        {
          file: "packages/openclinxr/asset-registry/src/frozen-scene-replay-mod.ts",
          text: `import { verifyCommittedScenePlanAgainstDisk } from '@openclinxr/xr-humanoid-animation-evidence';`,
        },
      ],
    });
    expect(planted.map((e) => `${e.file} -> ${e.specifier}`)).toEqual([
      "packages/openclinxr/xr-humanoid-animation/src/animation-loop.ts -> ./gaze-evidence.js",
      "packages/openclinxr/xr-humanoid-animation/src/animation-loop.ts -> ./speech-evidence.js",
      "packages/openclinxr/asset-registry/src/frozen-scene-replay-mod.ts -> @openclinxr/xr-humanoid-animation-evidence",
    ]);
  });

  it("allows verification → core, core → core, and test → verification", () => {
    const allowed = coreImportsVerification({
      sources: [
        {
          file: "packages/openclinxr/xr-humanoid-animation-evidence/src/speech-evidence.ts",
          text: `import type { HumanoidSpeechPlayback } from "@openclinxr/xr-humanoid-animation";`,
        },
        {
          file: "packages/openclinxr/xr-humanoid-animation/src/animation-loop.ts",
          text: `import { updateHumanoidGazeCue } from "./speech-gaze-drive.js";`,
        },
        {
          file: "packages/openclinxr/asset-registry/src/sha256-hex.test.ts",
          text: `import { verifyCommittedScenePlanAgainstDisk } from "./scene-plan-disk-verification.js";`,
        },
        {
          file: "packages/openclinxr/asset-registry/src/scene-plan-disk-verification.ts",
          text: `import type { DurableAcceptedScenePlanRecord } from "./accepted-scene-plan-record.js";`,
        },
      ],
    });
    expect(allowed).toEqual([]);
  });
});
