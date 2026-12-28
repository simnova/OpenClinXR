import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("xr-station-room index-mod source contract", () => {
  it("mounts station environment through mountStationEnvironmentForRuntime (no inline parametric fallback)", () => {
    const stationRoomSource = readFileSync(new URL("./index-mod.ts", import.meta.url), "utf8");
    expect(stationRoomSource).toContain("mountStationEnvironmentForRuntime");
    expect(stationRoomSource).toContain("await mountStationEnvironmentForRuntime({");
    expect(stationRoomSource).toContain("environmentId: envId");
    expect(stationRoomSource).toContain("environment: bundle.environment");
    expect(stationRoomSource).not.toMatch(
      /const stationEnvironment = buildStationEnvironment\(\{\s*environmentId: activeEnvironmentId\s*\}\)/,
    );
  });

  it("loads package-generated environment through assetLoadingContext slot shell", () => {
    const stationRoomSource = readFileSync(new URL("./index-mod.ts", import.meta.url), "utf8");
    expect(stationRoomSource).toMatch(/loadPackageGeneratedEnvironmentIntoSceneSlot\(\s*assetLoadingContext\(\),\s*\w*(?:[Ss]hell|[Ss]lot)/u);
  });
});
