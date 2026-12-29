import { resolveScenarioActorCast } from "@openclinxr/asset-registry/runtime-bundles";
import { describe, expect, it } from "vitest";

const PHYSICIAN_GLB = "mpfb-clinical-physician-adult.glb";

describe("the physician resolves to its own MPFB body", () => {
  it("the physician GLB constant mirrors the runtime path in cast-asset-constants", () => {
    const cast = resolveScenarioActorCast("ward_delirium_med_rec_v1");
    const physician = cast.find((entry) => entry.role === "physician");
    expect(physician?.runtimeAssetPath.endsWith(`/${PHYSICIAN_GLB}`)).toBe(true);
  });
});
