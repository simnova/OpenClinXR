/**
 * The registry pin is checked before solve (MADR 0061 d5, d7).
 *
 * A pin naming an unknown solver id or a skewed version throws from the
 * resolver, so the mismatch never reaches a solver. Fast clauses use
 * in-memory pins and a fake module list carrying the pinned id/version
 * literals; only pin.json is read from disk, never a GLB. The resolver
 * takes the module list as a parameter because only the registry package
 * may import a solver package (solver allowlist); the registry passes its
 * generated map.
 */
import { readFileSync } from "node:fs";
import { loadPin, loadPinnedSolver } from "@station-mouth-registry-lib/pin-resolver";
import { describe, expect, it } from "vitest";

const PINNED_MODULE = {
  id: "mouth-closedform",
  version: "0.1.0",
  solve: (problem: { inputHash: string }) => ({
    solverId: "mouth-closedform",
    solverVersion: "0.1.0",
    inputHash: problem.inputHash,
    frames: [],
  }),
};

describe("the pin is checked before solve", () => {
  it("pin.json carries exactly solverId and solverVersion, matching the checked module", () => {
    const pinText = readFileSync(new URL("./pin.json", import.meta.url), "utf8");
    expect(Object.keys(JSON.parse(pinText)).sort()).toEqual(["solverId", "solverVersion"]);
    const pin = loadPin();
    expect(pin).toEqual({
      solverId: PINNED_MODULE.id,
      solverVersion: PINNED_MODULE.version,
    });
  });

  it("the generated map holds the checked module with an id, a version and a solve", () => {
    const module = loadPinnedSolver(loadPin(), [PINNED_MODULE]);
    expect(typeof module.id).toBe("string");
    expect(typeof module.version).toBe("string");
    expect(typeof module.solve).toBe("function");
    expect(module).toBe(PINNED_MODULE);
  });

  it("a pin naming an unknown solver id throws before solve", () => {
    expect(() =>
      loadPinnedSolver({ solverId: "mouth-other", solverVersion: "0.1.0" }, [PINNED_MODULE]),
    ).toThrow(/not in the generated map/);
  });

  it("a pin with a skewed version throws before solve", () => {
    expect(() =>
      loadPinnedSolver({ solverId: PINNED_MODULE.id, solverVersion: "9.9.9" }, [PINNED_MODULE]),
    ).toThrow(/pin wants/);
  });
});
