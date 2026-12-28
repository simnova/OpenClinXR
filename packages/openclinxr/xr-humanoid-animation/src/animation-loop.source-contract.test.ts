import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("animation-loop source contract", () => {
  it("keeps standing idle root on baseY and never stretches, tilts or bobs the whole person", () => {
    const frameLoopSource = readFileSync(new URL("./animation-loop.ts", import.meta.url), "utf8");
    expect(frameLoopSource).toContain("slot.root.position.y = slot.baseY;");
    expect(frameLoopSource).not.toContain("slot.root.position.y = slot.baseY + breathing");
    expect(frameLoopSource).toContain("slot.root.scale.set(slot.baseScaleX, slot.baseScaleY, slot.baseScaleZ);");
    expect(frameLoopSource).not.toMatch(/slot\.root\.(position|rotation|scale)\.\w \+?= .*breathing/u);
  });
});
