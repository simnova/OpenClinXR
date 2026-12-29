import { describe, expect, it } from "vitest";
import { decodePng } from "@openclinxr/png-measure";
import * as evidencePng from "@openclinxr/png-measure/evidence-png";

/**
 * Entrypoint wiring: every published symbol resolves. A name missing from an entrypoint
 * index fails only at runtime ("is not a function"), so this pins the entrypoint split
 * without re-asserting any contract threshold. Since surface S8 (2026-12-18) each name
 * is published by exactly one entry: `decodePng` lives on "." only.
 */
describe("png-measure entrypoints", () => {
  it("publishes general measurement on '.'", () => {
    expect(typeof decodePng).toBe("function");
  });

  it("publishes no duplicate on './evidence-png' (S8 one entry per name)", () => {
    expect("decodePng" in evidencePng).toBe(false);
  });

  it("rejects non-PNG bytes without throwing", () => {
    const junk = new Uint8Array([1, 2, 3]);
    expect(decodePng(junk)).toBeNull();
  });
});
