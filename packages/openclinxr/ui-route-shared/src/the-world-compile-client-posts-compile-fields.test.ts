import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
const CLIENT = readFileSync(join(SRC, "compile-encounter-world-mod.ts"), "utf8");

describe("faculty world-compile client posts compile fields", () => {
  it("(4) COUNTERWEIGHT: faculty client still POSTs /internal/world-compile", () => {
    expect(CLIENT).toContain("/internal/world-compile");
  });

  it("(5) faculty client JSON body can include compileNodes and facultyLocks", () => {
    expect(CLIENT).toMatch(/compileNodes:/);
    expect(CLIENT).toMatch(/facultyLocks:/);
  });

  it("(8) the faculty client sends stationPayloads in the POST body", () => {
    expect(CLIENT).toMatch(/stationPayloads/);
  });
});
