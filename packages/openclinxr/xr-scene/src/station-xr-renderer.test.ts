import { describe, expect, it, vi } from "vitest";
import type { WebGLRenderer } from "three";
import { enableStationXrAtFullQuality } from "./station-xr-renderer.js";

describe("enableStationXrAtFullQuality", () => {
  it("enables XR with no fixed foveation (three defaults to 1, maximum)", () => {
    const xr = { enabled: false, setFoveation: vi.fn() };
    enableStationXrAtFullQuality({ xr } as unknown as WebGLRenderer);
    expect(xr.enabled).toBe(true);
    expect(xr.setFoveation).toHaveBeenCalledExactlyOnceWith(0);
  });
});
