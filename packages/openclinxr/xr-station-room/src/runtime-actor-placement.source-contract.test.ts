import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("runtime-actor-placement source contract", () => {
  it("routes through supportedActorPlacementPosition and keeps no raw anchor substitution", () => {
    const source = readFileSync(new URL("./runtime-actor-placement.ts", import.meta.url), "utf8");
    expect(source).toContain("supportedActorPlacementPosition({");
    expect(source).not.toMatch(
      /position:\s*seated\s*\n\s*\?\s*\(familyChairWorldPosition\s*\?\?\s*seatedActorWorldPosition\(\{\}\)\)\s*\n\s*:\s*supine\s*\?\s*supineActorWorldPosition\(\{\}\)\s*:\s*position,/,
    );
  });

  it("passes mounted support, support id, authored offset, and support acceptance through placement", () => {
    const source = readFileSync(new URL("./runtime-actor-placement.ts", import.meta.url), "utf8");
    expect(source).toContain("mountedSupportInstanceIds: input.mountedSupportInstanceIds,");
    expect(source).toContain("{ supportInstanceId }");
    expect(source).toContain("{ authoredOffsetMeters: placement.plantOffsetMeters }");
    expect(source).toContain("supportAcceptance: supported.supportAcceptance,");
  });

  it("keeps canonical default placement literal in this module (IS-91 Clause D moved from ui-xr)", () => {
    const source = readFileSync(new URL("./runtime-actor-placement.ts", import.meta.url), "utf8");
    expect(source.match(/position: \{ x: -0\.72, y: 1\.06, z: -0\.12 \}/gu)).toHaveLength(1);
    expect(source).toContain("hasVector3(placement?.position) ? placement.position : input.fallback.position");
  });
});
