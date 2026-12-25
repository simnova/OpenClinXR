import { describe, expect, it } from "vitest";
import { garmentOfferable, garmentRowForToken, garmentTable } from "./garment-table.js";

/**
 * J1-1: ONE status table. The fifth field of GARMENTS_BY_FILE is the only
 * offer status; garment-table.ts derives `status`/`offerable` from it.
 * Failed rows and lab coats ("worn over a scrub top") are never offerable
 * as a garment choice (a lab coat refuses as the only upper garment).
 */
describe("garment table (J1-1)", () => {
  it("every row's status is pass, fail, or worn over a scrub top, and offerable exactly when pass", () => {
    const rows = [...garmentTable().values()];
    expect(rows.length).toBeGreaterThan(15);
    for (const row of rows) {
      expect(["pass", "fail", "worn over a scrub top"], `${row.file}: ${row.offer}`).toContain(row.status);
      expect(row.offerable, `${row.file}: offerable iff pass`).toBe(row.status === "pass");
      expect(row.offer.startsWith(row.status === "worn over a scrub top" ? "worn over a scrub top" : row.status),
        `${row.file}: raw fifth field ${row.offer}`).toBe(true);
    }
  });

  it("lab coats carry the plain status 'worn over a scrub top' and are not offerable as a top", () => {
    for (const token of ["crudelabcoatopen", "male_crude_labcoatop"]) {
      const row = garmentRowForToken(token)!;
      expect(row, token).toBeDefined();
      expect(row.status).toBe("worn over a scrub top");
      expect(row.offerable).toBe(false);
      expect(garmentOfferable(token)).toBe(false);
    }
  });

  it("failed rows are not offerable (cargo trousers: sparse fit cannot cover the legs)", () => {
    expect(garmentRowForToken("cargo_pants")?.status).toBe("fail");
    expect(garmentOfferable("cargo_pants")).toBe(false);
    expect(garmentOfferable("toigo_flats")).toBe(false);
    expect(garmentOfferable("culturalibre_male_boots")).toBe(false);
  });
});
