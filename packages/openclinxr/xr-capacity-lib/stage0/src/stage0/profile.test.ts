import { profileFacts } from "@xr-capacity-lib/stage0";
import type { WebGLRenderer } from "three";
import { describe, expect, it } from "vitest";

const selection: Parameters<typeof profileFacts>[2] = { selectedTargetHz: 90, targetSelection: "target-update-accepted", supported: [72, 90] };

function renderer(layer: Record<string, unknown>, target: { samples: number } | null, attributes: object | null): WebGLRenderer {
  return {
    xr: {
      getBaseLayer: () => layer,
      getCamera: () => ({ cameras: [{ viewport: { x: 0, y: 0, z: 1680, w: 1760 } }] }),
    },
    getContext: () => ({ SAMPLES: 1, getContextAttributes: () => attributes, getParameter: () => 4 }),
    getRenderTarget: () => target,
  } as unknown as WebGLRenderer;
}
const session = (facts: object): XRSession => facts as unknown as XRSession;

describe("headset profile", () => {
  it("records what the headset reports", () => {
    const profile = profileFacts(
      renderer({ textureWidth: 3360, textureHeight: 1760, fixedFoveation: 1 }, { samples: 4 }, { antialias: true }),
      session({ frameRate: 90, enabledFeatures: ["viewer", "hand-tracking", "local-floor"] }),
      selection,
      1,
    );
    expect(profile).toMatchObject({
      actualSessionFrameRate: 90,
      layerKind: "XRProjectionLayer",
      layerWidth: 3360,
      viewports: [[0, 0, 1680, 1760]],
      foveationReadback: 1,
      configuredSamples: 4,
      boundFramebufferSamples: 4,
      contextAttributes: { antialias: true },
      enabledFeatures: ["hand-tracking", "local-floor", "viewer"],
      availabilityMask: [],
    });
  });

  it.each([{}, { frameRate: 0 }, { frameRate: Number.NaN }])("names every fact the headset did not give (%o)", (facts) => {
    const profile = profileFacts(renderer({ framebufferWidth: 3360, framebufferHeight: 1760 }, null, null), session(facts), selection, 1);
    expect(profile.layerKind).toBe("XRWebGLLayer");
    expect(profile.actualSessionFrameRate).toBeNull();
    expect(profile.contextAttributes).toEqual({});
    expect(profile.availabilityMask).toEqual(["actualSessionFrameRate", "configuredSamples", "enabledFeatures", "foveationReadback"]);
  });
});
