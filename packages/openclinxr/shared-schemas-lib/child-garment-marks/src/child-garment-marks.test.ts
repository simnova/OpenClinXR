import { describe, expect, it } from "vitest";
import {
  CHILD_GARMENT_MARKS,
  CHILD_GARMENT_TOKEN_ALIASES,
  childGarmentMarkForToken,
} from "@shared-schemas-lib/child-garment-marks";

describe("child garment marks", () => {
  it("the one marked list carries file, range, tested sexes and verdict for every library mark; no shorts row exists (none cached)", () => {
    const libraryMarks = CHILD_GARMENT_MARKS.filter((mark) => mark.file.length > 0);
    // CH2b: punkduck_female_tight_jeans removed by the owner (straight-leg
    // jeans pass on every body); every mark records its tested sexes.
    expect(libraryMarks.map((mark) => mark.file).sort()).toEqual([
      "elvs_jeans_straight_leg.mhclo",
      "punkduck_male_classic_jeans.mhclo",
      "toigo_basic_tucked_t-shirt.mhclo",
      "toigo_fisherman_sweater.mhclo",
      "toigo_mj_cloth_shoes.mhclo",
    ]);
    expect(childGarmentMarkForToken("punkduck_female_tight_jeans")).toBeUndefined();
    for (const mark of CHILD_GARMENT_MARKS) {
      expect(mark.ageMin, mark.token).toBe(6);
      expect(mark.ageMax, mark.token).toBe(18);
      expect(mark.testedSexes.length, mark.token).toBeGreaterThan(0);
      expect(mark.verdict.length, mark.token).toBeGreaterThan(10);
      expect(childGarmentMarkForToken(mark.token), mark.token).toBe(mark);
      expect(childGarmentMarkForToken(`some/path/${mark.token}.mhclo`), mark.token).toBe(mark);
    }
    // Classic jeans: CH2 tested boys; CH2b tested the three girls too.
    expect(CHILD_GARMENT_MARKS.find((m) => m.token === "punkduck_male_classic_jeans")?.testedSexes).toEqual(["female", "male"]);
    expect(CHILD_GARMENT_MARKS.find((m) => m.token === "elvs_jeans_straight_leg")?.testedSexes).toEqual(["female", "male"]);
    // CH2b: the exam-top token is not its own pass; it reads the real
    // tucked T-shirt's mark.
    expect(CHILD_GARMENT_MARKS.some((m) => m.token === "short_sleeve_exam_tshirt")).toBe(false);
    expect(childGarmentMarkForToken("short_sleeve_exam_tshirt")?.token).toBe("toigo_basic_tucked_t-shirt");
    // No shorts garment is marked: no cached shorts exist to fit (CH2).
    expect(CHILD_GARMENT_MARKS.some((mark) => mark.token.includes("shorts"))).toBe(false);
    // Scrub pieces are not marked: the bake fit refuses them on child bodies.
    expect(childGarmentMarkForToken("scrub_shirt")).toBeUndefined();
    expect(childGarmentMarkForToken("scrub_pants")).toBeUndefined();
    expect(childGarmentMarkForToken("crudegown")).toBeUndefined();
  });

  it("resolves tokens case-insensitively by token, file basename, path and alias target", () => {
    expect(CHILD_GARMENT_TOKEN_ALIASES["short_sleeve_exam_tshirt"]).toBe("toigo_basic_tucked_t-shirt");
    expect(childGarmentMarkForToken("TOIGO_BASIC_TUCKED_T-SHIRT.MHCLO")?.token).toBe("toigo_basic_tucked_t-shirt");
    expect(childGarmentMarkForToken("elvs_jeans_straight_leg.mhclo")?.slot).toBe("lower");
    expect(childGarmentMarkForToken("/wardrobe/toigo_mj_cloth_shoes")?.slot).toBe("shoe");
    expect(childGarmentMarkForToken("")).toBeUndefined();
  });
});
