import { stripVTControlCharacters } from "node:util";

/** How many test files each Vitest run in this output says passed, one number per run. GitHub colours the output, so colours go first. */
export function passedFilesPerRun(output: string): number[] {
  return stripVTControlCharacters(output)
    .split("\n")
    .flatMap((line) => {
      const passed = /^\s*Test Files\s+(\d+) passed/.exec(line)?.[1];
      return passed === undefined ? [] : [Number(passed)];
    });
}
