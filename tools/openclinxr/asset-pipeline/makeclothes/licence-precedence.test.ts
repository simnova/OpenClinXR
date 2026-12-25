/**
 * F2c-3: one licence rule in one place. The rank in licence-precedence.ts is
 * the only bar: exactly CC0, CC-BY at any version, MIT and public-domain
 * forms clear it (rank >= 2); NC/SA/ND variants, GPL/AGPL and unknown tokens
 * do not. Header strings below are the real forms found in cached .mhclo
 * headers (makehuman-shirts01/shoes01/scrub-shirt/cargo_pants, hair01).
 */
import { describe, expect, it } from "vitest";

import { licencePermissivenessRank } from "./licence-precedence.js";

const PASS: Array<[string, number]> = [
  ["# license CC0", 3],
  ["# license CC-0", 3],
  ["# license: CC-BY", 2],
  ["# license CC BY 4.0", 2],
  ["# license CC-BY 3.0", 2],
  ["# license CC_by", 2],
  ["# license MIT", 3],
  ["MIT License", 3],
  ["# This file is licensed under the MIT licence", 3],
  ["# license public domain", 3],
  ["# Cortu Johnstone - CC0", 3],
];

const REFUSE: string[] = [
  "# license CC-BY-SA",
  "# license CC-BY-SA 4.0",
  "# license CC BY-SA 3.0",
  "# license CC-BY-NC",
  "# license CC-BY-NC 4.0",
  "# license CC BY-NC-SA 4.0",
  "# license CC-BY-ND 4.0",
  "# license CC-BY-NonCommercial 4.0",
  "# license CC BY ShareAlike 3.0",
  "# license CC-BY NoDerivatives",
  "# license GPLv3",
  "# license GPL-3.0",
  "# license AGPL3",
  "# license: AGPLv3",
  "# license Apache-2.0",
  "# license All rights reserved",
  "# Fancy Custom Licence 9 (all rights reserved)",
  "",
];

describe("licencePermissivenessRank (F2c-3)", () => {
  it.each(PASS)("allows %s at rank %s", (token, rank) => {
    expect(licencePermissivenessRank(token)).toBe(rank);
  });

  it.each(REFUSE)("refuses %s below the CC0/CC-BY bar", (token) => {
    expect(licencePermissivenessRank(token)).toBeLessThan(2);
  });
});
