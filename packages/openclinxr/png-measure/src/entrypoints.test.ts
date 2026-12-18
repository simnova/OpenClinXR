import { describe, expect, it } from "vitest";
import * as evidencePng from "./evidence-png.js";
import { decodePng } from "./index.js";
import { classifyCaptureFrame, regionLuminance, UNIFORM_SD_CEILING } from "./png-region-luminance.js";

/**
 * Entrypoint wiring: every published symbol resolves. A name missing from an entrypoint
 * index fails only at runtime ("is not a function"), so this pins the entrypoint split
 * without re-asserting any contract threshold. Since surface S8 (2026-12-18) each name
 * is published by exactly one entry: `decodePng` lives on "." only.
 */
describe("png-measure entrypoints", () => {
  it("publishes general measurement on '.'", () => {
    expect(typeof decodePng).toBe("function");
    expect(typeof regionLuminance).toBe("function");
  });

  it("publishes the capture-grading verdict on './evidence-capture'", () => {
    expect(typeof classifyCaptureFrame).toBe("function");
    expect(UNIFORM_SD_CEILING).toBe(9.22);
  });

  it("publishes no duplicate on './evidence-png' (S8 one entry per name)", () => {
    expect("decodePng" in evidencePng).toBe(false);
  });

  it("rejects non-PNG bytes without throwing", () => {
    const junk = new Uint8Array([1, 2, 3]);
    expect(decodePng(junk)).toBeNull();
    expect(regionLuminance(junk)).toBeNull();
    expect(classifyCaptureFrame(junk)).toBeNull();
  });
});
