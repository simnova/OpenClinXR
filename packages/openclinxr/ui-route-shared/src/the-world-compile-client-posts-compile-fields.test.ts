import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileEncounterWorld } from "@openclinxr/ui-route-shared/compile-encounter-world";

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

  it("(9) a refusal for outdated locks reaches the faculty member in the server's own words", async () => {
    const reason = "The case has changed since these items were locked: patient. Check each one, then switch its lock off and on again.";
    const fetch = async () => Response.json({ error: "outdated_faculty_locks", reason }, { status: 409 });
    await expect(compileEncounterWorld({ scenarioId: "case" }, { baseUrl: "http://api.test", fetch })).rejects.toThrow(reason);
  });
});
