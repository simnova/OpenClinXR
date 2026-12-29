import { describe, expect, it } from "vitest";

import { resolveHumanoidGlbUrl } from "@xr-scene-lib/subject-lab";

/**
 * K2-4: the GLB route accepts an absolute http(s) URL only on loopback
 * hosts (the recipe stills capture file server). A non-loopback absolute
 * URL refuses before any fetch; a loopback one proceeds (returns the URL
 * verbatim for the loader).
 */
describe("resolveHumanoidGlbUrl loopback guard (K2-4)", () => {
  it("refuses non-loopback absolute GLB URLs", () => {
    for (const bodyGlb of [
      "https://evil.example/person.glb",
      "http://localhost.evil.example/person.glb",
      "http://127.0.0.1.evil.example/person.glb",
      "//evil.example/person.glb",
    ]) {
      expect(() => resolveHumanoidGlbUrl(bodyGlb), bodyGlb).toThrow(/loopback/);
    }
  });

  it("lets loopback absolute GLB URLs through to the loader", () => {
    for (const bodyGlb of [
      "http://127.0.0.1:9/person.glb",
      "http://localhost:9/person.glb",
      "http://[::1]:9/person.glb",
    ]) {
      // The guard passes; the loader itself then fetches (closed port in the
      // old integration form — the refusal under test is the loopback guard).
      expect(() => resolveHumanoidGlbUrl(bodyGlb), bodyGlb).not.toThrow();
    }
  });
});
