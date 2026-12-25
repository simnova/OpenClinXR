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

  // K1 (reviews/J1 FIX 3): the expected status of EVERY row is pinned here
  // from the production measures (J1-3 + K1-1/K1-2 chains and refits), not
  // derived from the table -- changing a fifth field without changing the
  // measure fails this test, and the invariant above alone cannot.
  it("every row carries its measured status (explicit expectations, not the table's own derivation)", () => {
    const expected: Record<string, string> = {
      "toigo_basic_tucked_t-shirt.mhclo": "pass",
      "elvs_crude_t-shirt_male.mhclo": "pass",
      "namuhekam_male_polo_shirt.mhclo": "fail",
      "toigo_fisherman_sweater.mhclo": "pass",
      "scrub_shirt.mhclo": "pass",
      "crudegown.mhclo": "pass",
      "crudelabcoatopen.mhclo": "worn over a scrub top",
      "male_crude_labcoatop.mhclo": "worn over a scrub top",
      "hospital_gown": "pass",
      "cargo_pants.mhclo": "fail",
      "toigo_wool_pants.mhclo": "fail",
      "elvs_jeans_bootcut.mhclo": "fail",
      "elvs_jeans_straight_leg.mhclo": "pass",
      "elvs_male_trouser.mhclo": "fail",
      "mindfront_male_trousers_1.mhclo": "pass",
      "mindfront_male_trousers_2.mhclo": "fail",
      "punkduck_female_tight_jeans.mhclo": "pass",
      "punkduck_male_classic_jeans.mhclo": "pass",
      "scrub_pants.mhclo": "pass",
      "culturalibre_male_boots.mhclo": "fail",
      "toigo_flats.mhclo": "pass",
      "toigo_mj_cloth_shoes.mhclo": "pass",
    };
    const rows = garmentTable();
    expect(new Set(rows.keys())).toEqual(new Set(Object.keys(expected).map((k) => k.toLowerCase())));
    for (const [file, status] of Object.entries(expected)) {
      expect(rows.get(file.toLowerCase())?.status, file).toBe(status);
    }
  });

  it("failed rows are not offerable (cargo trousers: sparse fit cannot cover the legs)", () => {
    expect(garmentRowForToken("cargo_pants")?.status).toBe("fail");
    expect(garmentOfferable("cargo_pants")).toBe(false);
    // K1-2: flats and cloth shoes pass under the low-shoe rule and are offered.
    expect(garmentOfferable("toigo_flats")).toBe(true);
    expect(garmentOfferable("toigo_mj_cloth_shoes")).toBe(true);
    expect(garmentOfferable("culturalibre_male_boots")).toBe(false);
  });
});
