import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
const CANVAS = readFileSync(join(SRC, "admin-compile-graph-canvas-mod.tsx"), "utf8");

describe("CompileGraphCanvas wiring guards (owning package)", () => {
  it("exposes add/remove node callbacks", () => {
    expect(CANVAS).toMatch(/onAddNode|onRemoveNode/);
  });

  it("COUNTERWEIGHT: ReactFlow view remains (do not delete the canvas)", () => {
    expect(CANVAS).toContain("ReactFlow");
    expect(CANVAS).toContain("buildCompileGraphModel");
  });

  it("compile graph canvas remains (read-only today)", () => {
    const canvas = readFileSync(join(SRC, "admin-compile-graph-canvas.tsx"), "utf8");
    expect(canvas).toContain("CompileGraphCanvas");
  });
});
