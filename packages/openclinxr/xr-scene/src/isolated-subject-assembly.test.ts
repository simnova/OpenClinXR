import { describe, expect, it } from "vitest";

import { buildSubjectRoot } from "./isolated-subject-assembly.js";
import type { IsolatedSubjectSpec } from "./isolated-subject-lab.js";

/**
 * K2-4: the GLB route accepts an absolute http(s) URL only on loopback
 * hosts (the recipe stills capture file server). A non-loopback absolute
 * URL refuses before any fetch; a loopback one proceeds to the loader
 * (which then fails on the closed test port — a different error).
 */
function glbSpec(bodyGlb: string): IsolatedSubjectSpec {
  return { subjectId: "k2-loopback", subjectKind: "glb", bodyGlb } as unknown as IsolatedSubjectSpec;
}

describe("loadHumanoid absolute URL loopback guard (K2-4)", () => {
  it("refuses non-loopback absolute GLB URLs", async () => {
    for (const bodyGlb of [
      "https://evil.example/person.glb",
      "http://localhost.evil.example/person.glb",
      "http://127.0.0.1.evil.example/person.glb",
      "//evil.example/person.glb",
    ]) {
      await expect(buildSubjectRoot(glbSpec(bodyGlb)), bodyGlb).rejects.toThrow(/loopback/);
    }
  });

  it("lets loopback absolute GLB URLs through to the loader", async () => {
    for (const bodyGlb of [
      "http://127.0.0.1:9/person.glb",
      "http://localhost:9/person.glb",
      "http://[::1]:9/person.glb",
    ]) {
      // Port 9 is closed: the loader fails, but NOT with the loopback refusal.
      await expect(buildSubjectRoot(glbSpec(bodyGlb)), bodyGlb).rejects.not.toThrow(/loopback/);
    }
  });
});
