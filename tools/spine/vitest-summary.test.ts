import { describe, expect, it } from "vitest";
import { passedFilesPerRun } from "./vitest-summary.js";

const ESC = String.fromCharCode(27);

describe("passedFilesPerRun", () => {
  it("counts the same with GitHub's colours and without", () => {
    const plain = " Test Files  2 passed (2)\n      Tests  86 passed (86)\n Test Files  1 passed (1)\n";
    const coloured = `${ESC}[2m Test Files ${ESC}[22m ${ESC}[1m${ESC}[32m2 passed${ESC}[39m${ESC}[22m${ESC}[90m (2)${ESC}[39m\n${ESC}[2m Test Files ${ESC}[22m ${ESC}[1m${ESC}[32m1 passed${ESC}[39m${ESC}[22m${ESC}[90m (1)${ESC}[39m\n`;
    expect(passedFilesPerRun(plain)).toEqual([2, 1]);
    expect(passedFilesPerRun(coloured)).toEqual([2, 1]);
  });

  it("does not count a run with a failed file, or one that found no tests", () => {
    expect(passedFilesPerRun(" Test Files  1 failed | 3 passed (4)\n")).toEqual([]);
    expect(passedFilesPerRun("No test files found, exiting with code 1\n")).toEqual([]);
  });
});
