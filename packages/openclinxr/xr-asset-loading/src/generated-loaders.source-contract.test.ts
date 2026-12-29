import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("generated-loaders source contract", () => {
  it("forces loaded humanoid child to identity scale and zero yaw", () => {
    const loaderSource = readFileSync(new URL("./generated-loaders.ts", import.meta.url), "utf8");
    expect(loaderSource).toContain("humanoid.scale.set(1, 1, 1);");
    expect(loaderSource).toContain("humanoid.rotation.y = 0;");
  });

  it("applies effective vertical offset through the resolved position contract", () => {
    const loaderSource = readFileSync(new URL("./generated-loaders.ts", import.meta.url), "utf8");
    expect(loaderSource).toContain("ctx.resolveEffectiveVerticalOffset({");
    expect(loaderSource).toContain("humanoid.position.set(0, effectiveVerticalOffset, 0)");
  });
  it("keeps every loaded person drawn", () => {
    const loaderSource = readFileSync(new URL("./generated-loaders.ts", import.meta.url), "utf8");
    expect(loaderSource).toContain("keepPosedPersonDrawn(humanoid);\n      actorSlot.add(humanoid);");
  });
});
