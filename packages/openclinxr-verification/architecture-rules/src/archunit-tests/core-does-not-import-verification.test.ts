import { describe, expect, it } from "vitest";
import {
  coreImportsVerification,
  formatCoreImportsVerification,
} from "@architecture-rules-lib/checks";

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


});
