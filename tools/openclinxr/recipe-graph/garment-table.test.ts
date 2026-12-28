import { caseValueHoldsFactoryRecipePick } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { postureForSupportSurface } from "../../../packages/openclinxr/asset-registry/src/case-actor-placements-mod.js";
import { describeTool } from "./describe.js";
import { garmentOfferable, garmentOfferableForActor, garmentRowForToken, garmentTable, hospitalGownRefusal, isHospitalGownToken } from "./garment-table.js";
import { mpfbBakeStep } from "./steps/mpfb-bake.js";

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
      // K4 owner grade: flats FAIL (red lining through the upper, upper
      // through the sole on F41, vamp crumples walking) -- withheld.
      "toigo_flats.mhclo": "fail",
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
    // K4: flats fail the owner grade (lining/sole show-through, vamp
    // crumple) and are never offered; cloth shoes pass and are offered.
    expect(garmentRowForToken("toigo_flats")?.status).toBe("fail");
    expect(garmentOfferable("toigo_flats")).toBe(false);
    expect(garmentOfferable("toigo_mj_cloth_shoes")).toBe(true);
    expect(garmentOfferable("culturalibre_male_boots")).toBe(false);
  });

  it("K4: the default shoe (SHOE_BY_REFERENCE None) is a passing shoe, never the flats", () => {
    const desc = describeTool(mpfbBakeStep.tool);
    const table = (desc.tables?.["SHOE_BY_REFERENCE"] ?? {}) as Record<string, unknown>;
    const fallback = table["None"];
    expect(fallback, "default shoe token").toBe("toigo_mj_cloth_shoes");
    expect(garmentOfferable(String(fallback))).toBe(true);
    expect(Object.values(table)).not.toContain("toigo_flats");
  });

  it("K4/K6: poses tested are recorded beside the status in the one table", () => {
    const gown = garmentRowForToken("hospital_gown")!;
    // K6: standing is no longer claimed -- poses tested says lying only.
    expect(gown.posesTested).toContain("lying");
    expect(gown.posesTested).not.toContain("standing");
    expect(gown.posesTested).not.toContain("seated");
    expect(gown.posesTested).not.toContain("walking");
    // The gown row states both K4 faults as the reason it is pose-gated.
    expect(gown.offer).toContain("leg through the skirt seated");
    expect(gown.offer).toContain("torn hem walking");
    const flats = garmentRowForToken("toigo_flats")!;
    expect(flats.posesTested).toContain("walking");
    expect(flats.offer).toContain("red lining shows through the upper");
    expect(flats.offer).toContain("vamp crumples");
    const cloth = garmentRowForToken("toigo_mj_cloth_shoes")!;
    expect(cloth.posesTested).toContain("walking");
    // (a2) residuals are stated, not claimed 0.
    expect(cloth.offer).toContain("not 0");
  });

  it("K4: gown gate -- lying patient offered, seated/standing patient refused in a plain sentence", () => {
    const lying = { role: "patient", placement: { supportSurface: "stretcher" } };
    expect(hospitalGownRefusal(lying)).toBeNull();
    expect(garmentOfferableForActor("hospital_gown", lying)).toBe(true);
    expect(hospitalGownRefusal({ role: "patient", placement: { supportSurface: "bed" } })).toBeNull();
    expect(hospitalGownRefusal({ role: "patient", placement: { supportSurface: "exam_table" } })).toBeNull();
    const chair = { role: "patient", placement: { supportSurface: "chair" } };
    expect(hospitalGownRefusal(chair)).toContain("sits on a chair");
    expect(garmentOfferableForActor("hospital_gown", chair)).toBe(false);
    expect(hospitalGownRefusal({ role: "patient", placement: { supportSurface: "none" } })).toContain("not lying");
    expect(hospitalGownRefusal({ role: "patient" })).toContain("not lying");
    expect(garmentOfferableForActor("hospital_gown", { role: "nurse", placement: { supportSurface: "stretcher" } })).toBe(false);
    // Non-gown garments are unaffected by the gate.
    expect(garmentOfferableForActor("toigo_mj_cloth_shoes", chair)).toBe(true);
    expect(garmentOfferableForActor("toigo_flats", lying)).toBe(false);
  });

  // K5: SUPINE_SUPPORTS stays private here because asset-registry's export
  // ceiling does not admit postureForSupportSurface as a public export for
  // this consumer (architecture: 161 > 160). Pin the private set to the
  // source-of-truth answer for every schema support surface (shared-schemas
  // ActorPlacementSchema: stretcher | bed | exam_table | chair | none) plus
  // absent/unknown surfaces, so the two can never drift apart silently.
  it("K5: the gown gate's supine set matches postureForSupportSurface for every support surface", () => {
    const surfaces: Array<string | undefined> = [
      "stretcher",
      "bed",
      "exam_table",
      "chair",
      "none",
      undefined,
      "floor",
      "unknown_surface",
    ];
    for (const surface of surfaces) {
      const expected = postureForSupportSurface(surface) === "supine";
      const gateAllows = hospitalGownRefusal({ role: "patient", placement: { supportSurface: surface } }) === null;
      expect(gateAllows, `supportSurface=${String(surface)}`).toBe(expected);
    }
  });
});

describe("the gown word (CH6)", () => {
  it("means the same thing to the save rule and to the recipe", () => {
    const words = [
      "hospital_gown", "Hospital_Gown", "hospital_gown.mhclo", "a/b/hospital_gown.mhclo", "hospital_gown/",
      "blue_hospital_gown", "hospital_gown_blue", "scrub_top", "casual_top", "",
    ];
    for (const word of words) {
      expect(caseValueHoldsFactoryRecipePick("garmentLayers", "upper_mhclo", [word]), word).toBe(isHospitalGownToken(word));
    }
  });
});
