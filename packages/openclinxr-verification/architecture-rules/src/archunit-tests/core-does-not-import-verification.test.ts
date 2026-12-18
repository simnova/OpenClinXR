import { describe, expect, it } from "vitest";
import {
  coreImportsVerification,
  formatCoreImportsVerification,
} from "../checks/core-does-not-import-verification.js";

/**
 * Core modules import no verification module, in either S6 cluster. See
 * `core-does-not-import-verification.ts` for the counted paths and why.
 *
 * PROBED 2026-12-18 (S6). RED on the pre-S6 tree: the check named
 * `animation-loop.ts` → all three evidence-writers, `index.ts` → gaze/speech
 * evidence, and `encounter-bundle-admission-mod.ts` → scene-plan-disk-verification
 * (full list in the S6 RESULT). Destructive probe after GREEN and the counterweight
 * probes below cover the planted-edge direction.
 *
 * NOT TESTED: runtime-assembled specifiers and `require()` (see the check header).
 */

describe("core does not import verification", () => {
  const edges = coreImportsVerification();
  const show = formatCoreImportsVerification(edges).join("\n  ");

  it("no core module of xr-humanoid-animation or asset-registry imports a verification module", () => {
    expect(edges, `${show}\nMove BEHAVIOUR into a core module named for what it does; route EVIDENCE through the core-owned observer port.`).toEqual([]);
  });

  it("catches a planted core → verification edge (static and dynamic)", () => {
    const planted = coreImportsVerification({
      sources: [
        {
          file: "packages/openclinxr/xr-humanoid-animation/src/animation-loop.ts",
          text: `import { buildHumanoidSpeechEvidence } from "./gaze-evidence.js";\nconst lazy = () => import("./speech-evidence.js");`,
        },
        {
          file: "packages/openclinxr/asset-registry/src/frozen-scene-replay-mod.ts",
          text: `import { verifyCommittedScenePlanAgainstDisk } from "@openclinxr/xr-humanoid-animation-evidence";`,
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
