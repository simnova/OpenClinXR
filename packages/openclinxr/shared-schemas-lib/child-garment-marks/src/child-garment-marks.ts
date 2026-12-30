/**
 * CH2: garments marked for children — THE one marked-garment list, extracted
 * from `@openclinxr/shared-schemas` (RI24) with its type, token aliases and
 * lookup. The owner package derives its CH1.R4 token table from this list
 * and republishes the lookup; every check that reads the list keeps its
 * present behaviour. The Python child-render guard pins its fragments to
 * the tokens below.
 */

/**
 * CH2: garments marked for children — THE one marked-garment list. Every
 * consumer reads this one place: `childGarment` and the child age range on
 * each row of the recipe garment table
 * (`tools/openclinxr/recipe-graph/garment-table.ts`, whose adult rows come
 * from `GARMENTS_BY_FILE` in the MPFB materializer), the recipe garment
 * filters, and the CH1.R4 check below.
 *
 * A garment is marked only when it was fitted NEW to child bodies through
 * the existing MakeClothes fit + refit (never an adult garment scaled
 * down) and passed the same bind checks as its adult row. The verdict
 * names the bodies it was measured on (CH2 proof, store
 * `cleanup-2026-12-19/ch2-work`, refit and bind-checked again in the CH2b
 * rebuild on the volume-solved bodies): ages 6, 10 and 15, a girl and a
 * boy each, one slim (girl 6) and one heavy (boy 10) among them. The
 * claimed range is ages 6 up to but not including 18 (`ageMin <= age <
 * ageMax` — 17.5 is a child and is inside; 18 is an adult and needs no
 * mark), interpolating between the tested 15-year-old bodies and the same
 * garment's passing adult row at 18+. Each mark records the sexes it was
 * actually TESTED on (`testedSexes`, CH2b): a garment is offered/accepted
 * only for a tested sex. No cached garment is shorts (`find` over the
 * provider cache found none, CH2), so no shorts row exists here and none
 * was downloaded; bottoms coverage comes from the jeans rows. Scrub
 * pieces are NOT marked: the materializer's own fit refuses scrub
 * trousers on the CH2 child bodies ("Cannot refit as we are not inside",
 * girl 10 and boy 15 direct bakes) and the swap route's scrub mesh names
 * do not resolve in the bind check, so scrub pyjama wear for children
 * stays unproved and unmarked (CH2 results).
 *
 * `file` is the `.mhclo` basename the garment table keys rows by. The
 * case-layer token `short_sleeve_exam_tshirt` (the pediatric asthma
 * patient's authored exam top) is NOT a mark of its own (CH2b review):
 * it maps to the real tucked T-shirt file's mark (TOKEN_ALIASES below),
 * dropped as a claimed garment pass of its own.
 *
 * CH2b: `punkduck_female_tight_jeans` was removed from this list (the
 * owner: straight-leg jeans pass on every body, so girls lose nothing,
 * and a marked list that agrees with the render guard matters more than
 * a second skinny jean).
 */
export interface ChildGarmentMark {
  file: string;
  token: string;
  slot: "upper" | "lower" | "shoe";
  covers: readonly string[];
  /** Inclusive lower age bound in years. */
  ageMin: number;
  /** Exclusive upper bound: covered ages are ageMin <= age < ageMax. */
  ageMax: number;
  /** Sexes this garment was actually fitted and bind-checked on. */
  testedSexes: readonly ("female" | "male")[];
  verdict: string;
}

const CH2_BODIES =
  "measured CH2 on bodies aged 6, 10 and 15 (girl and boy each; slim girl 6, heavy boy 10), fit new to each child body plus refit, bind a-e standing and seated; refit and bind-checked again in the CH2b rebuild on the volume-solved bodies";

const BOTH_SEXES: readonly ("female" | "male")[] = ["female", "male"];

export const CHILD_GARMENT_MARKS: readonly ChildGarmentMark[] = [
  {
    file: "toigo_basic_tucked_t-shirt.mhclo",
    token: "toigo_basic_tucked_t-shirt",
    slot: "upper",
    covers: ["chest", "belly"],
    ageMin: 6,
    ageMax: 18,
    testedSexes: BOTH_SEXES,
    verdict: `pass: ${CH2_BODIES}`,
  },
  {
    file: "toigo_fisherman_sweater.mhclo",
    token: "toigo_fisherman_sweater",
    slot: "upper",
    covers: ["chest", "belly"],
    ageMin: 6,
    ageMax: 18,
    testedSexes: BOTH_SEXES,
    verdict: `pass: ${CH2_BODIES}`,
  },
  {
    file: "elvs_jeans_straight_leg.mhclo",
    token: "elvs_jeans_straight_leg",
    slot: "lower",
    covers: ["hips", "thighs"],
    ageMin: 6,
    ageMax: 18,
    testedSexes: BOTH_SEXES,
    verdict: `pass: ${CH2_BODIES}`,
  },
  {
    file: "punkduck_male_classic_jeans.mhclo",
    token: "punkduck_male_classic_jeans",
    slot: "lower",
    covers: ["hips", "thighs"],
    ageMin: 6,
    ageMax: 18,
    // CH2 tested boys only; CH2b fitted it new to the three girl bodies
    // too (refit + bind a-e + guard coverage pass), so both sexes now.
    testedSexes: BOTH_SEXES,
    verdict: `pass on boy and girl bodies: ${CH2_BODIES}`,
  },
  {
    file: "toigo_mj_cloth_shoes.mhclo",
    token: "toigo_mj_cloth_shoes",
    slot: "shoe",
    covers: [],
    ageMin: 6,
    ageMax: 18,
    testedSexes: BOTH_SEXES,
    verdict: `pass: ${CH2_BODIES}`,
  },
];

/**
 * CH2b: case tokens that name a REAL marked garment file, mapped to that
 * file's mark. `short_sleeve_exam_tshirt` is the pediatric patient's
 * authored exam top; the garment it really is (and the one the recipe
 * builds) is the tucked T-shirt, so it reads that mark — it is not a
 * garment that passed as its own library fit.
 */
export const CHILD_GARMENT_TOKEN_ALIASES: Readonly<Record<string, string>> = {
  short_sleeve_exam_tshirt: "toigo_basic_tucked_t-shirt",
};

/** The mark for a garment token/file (basename, `.mhclo` optional), if any. */
export function childGarmentMarkForToken(token: string): ChildGarmentMark | undefined {
  const base = (token.split("/").filter((part) => part.length > 0).at(-1) ?? token)
    .toLowerCase()
    .replace(/\.mhclo$/i, "");
  const aliased = CHILD_GARMENT_TOKEN_ALIASES[base] ?? base;
  return CHILD_GARMENT_MARKS.find((mark) => mark.token === aliased || mark.file === `${aliased}.mhclo`);
}

