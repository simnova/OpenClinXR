import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("animation-loop source contract", () => {
  it("keeps standing idle root on baseY (no vertical bob translation) while preserving subtle scale breathing", () => {
    const frameLoopSource = readFileSync(new URL("./animation-loop.ts", import.meta.url), "utf8");
    expect(frameLoopSource).toContain("slot.root.position.y = slot.baseY;");
    expect(frameLoopSource).not.toContain("slot.root.position.y = slot.baseY + breathing");
    expect(frameLoopSource).toContain("slot.root.scale.y = slot.baseScaleY + breathing * 0.012");
  });
});
