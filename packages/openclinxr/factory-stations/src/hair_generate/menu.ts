/**
 * The one hair style menu (S1): the only place that lists styles the strand-hair
 * generator can make. Each `description` is a hairbox/generate.py request
 * description (paired with an explicit `color` override at run time), checked
 * against `generate.resolve_recipe` in the station tests.
 *
 * `offeredTo` is who a style is offered to BY DEFAULT in chooseHair; nothing is
 * forbidden — planHairGenerate accepts any menu style for any actor, and a
 * styleId outside this menu is refused at plan time in plain words (never
 * silently replaced). A style that fails on a body group is marked in
 * `notOffered` with the reason instead of being tuned.
 *
 * Person groups: adult woman (adult-female), adult man (adult-male), girl,
 * boy, and older person. "Older person" is not a separate style group: at
 * older ages (chooseHair age >= 70 in the proof counts) the style menu is
 * the adult menu for that sex, and age changes only the colour pool
 * (grey-family share rises with age; see greyFamilyShare).
 */

export type HairAudienceGroup = "adult-female" | "adult-male" | "girl" | "boy";

/** Audience group for an age/sex presentation (older adults: adult groups). */
export function hairAudienceGroupFor(age: number, sex: "female" | "male"): HairAudienceGroup {
  return age < 18 ? (sex === "female" ? "girl" : "boy") : sex === "female" ? "adult-female" : "adult-male";
}

/** Styles offered by default to a group (menu minus any notOffered mark). */
export function hairStylesOfferedTo(group: HairAudienceGroup): readonly HairStyleMenuEntry[] {
  return HAIR_STYLE_MENU.filter((entry) => entry.offeredTo.includes(group) && entry.notOffered?.[group] === undefined);
}

export type HairStyleMenuEntry = {
  readonly id: string;
  readonly label: string;
  /** Generator request description (hairbox/generate.py resolve_recipe input). */
  readonly description: string;
  readonly lengthClass: "shoulder" | "long" | "short";
  /** Guide simulation in the groom LODs (short cuts are static: dynamics 1.0). */
  readonly physics: boolean;
  readonly offeredTo: readonly HairAudienceGroup[];
  readonly notOffered?: Partial<Record<HairAudienceGroup, string>>;
};

// S1 withheld gathered styles from children after native captures showed
// bare front/side scalp. S1b found that cause in the station, not the
// generator: groom-only child gathers were scaled back by 1/measuredScaleUp
// although generated on the original GLB, burying roots ~7.4 mm inside the
// skin (signed-distance median -7.4 mm vs 0.0 mm for adults). With the
// generation-scale fix, child mid/low ponytails and buns cover
// front/side/rear like adults. The high ponytail still fails on the child
// head (tail guides fan in the groom file itself: tip spread 65-69 mm x /
// 117 mm z vs 34/34 mm for an adult high ponytail; wispy chest strands in
// front views, two seeds), so it alone stays withheld from children.

export const CHILD_PONYTAIL_HIGH_REASON =
  "S1b native captures on the MPFB child body: high ponytail tail fans out in the groom itself " +
  "(tip spread ~2x an adult high ponytail, wispy strands over the chest) — not offered to children; " +
  "mid/low ponytails and buns cover like adults after the station generation-scale fix";

export const HAIR_STYLE_MENU: readonly HairStyleMenuEntry[] = [
  {
    id: "straight-shoulder-side-part",
    label: "Shoulder-length straight, side part",
    description: "shoulder-length straight hair with a side part",
    lengthClass: "shoulder",
    physics: true,
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
  },
  {
    id: "straight-shoulder-centre-part",
    label: "Shoulder-length straight, centre part",
    description: "shoulder-length straight hair with a centre part",
    lengthClass: "shoulder",
    physics: true,
    offeredTo: ["adult-female", "girl"],
  },
  {
    id: "straight-long-side-part",
    label: "Long straight, side part",
    description: "long straight hair with a side part",
    lengthClass: "long",
    physics: true,
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
  },
  {
    id: "straight-long-centre-part",
    label: "Long straight, centre part",
    description: "long straight hair with a centre part",
    lengthClass: "long",
    physics: true,
    offeredTo: ["adult-female", "girl"],
  },
  {
    id: "short-tapered-crop",
    label: "Short tapered crop",
    description: "short tapered crop with close sides and a short nape",
    lengthClass: "short",
    physics: false,
    offeredTo: ["adult-male", "boy"],
  },
  {
    id: "short-side-swept",
    label: "Short side-swept",
    description: "short side-swept hair with tapered sides",
    lengthClass: "short",
    physics: false,
    offeredTo: ["adult-male", "boy"],
  },
  {
    id: "short-tight-coils",
    label: "Short tight coils",
    description: "short tightly coiled hair with tapered sides",
    lengthClass: "short",
    physics: false,
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
  },
  {
    id: "ponytail-high",
    label: "High ponytail",
    description: "long straight hair in a high ponytail",
    lengthClass: "long",
    physics: true,
    offeredTo: ["adult-female", "girl"],
    notOffered: { girl: CHILD_PONYTAIL_HIGH_REASON },
  },
  {
    id: "ponytail-mid",
    label: "Mid ponytail",
    description: "long straight hair in a mid ponytail",
    lengthClass: "long",
    physics: true,
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
  },
  {
    id: "ponytail-low",
    label: "Low ponytail",
    description: "long straight hair in a low ponytail",
    lengthClass: "long",
    physics: true,
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
  },
  {
    id: "bun-high",
    label: "High bun",
    description: "long straight hair in a high bun",
    lengthClass: "long",
    physics: true,
    offeredTo: ["adult-female", "adult-male", "girl"],
  },
  {
    id: "bun-mid",
    label: "Mid bun",
    description: "long straight hair in a mid bun",
    lengthClass: "long",
    physics: true,
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
  },
  {
    id: "bun-low",
    label: "Low bun",
    description: "long straight hair in a low bun",
    lengthClass: "long",
    physics: true,
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
  },
];

export function hairStyleById(styleId: string): HairStyleMenuEntry | undefined {
  return HAIR_STYLE_MENU.find((entry) => entry.id === styleId);
}

/**
 * Natural colours from the tracked hairbox playbook (`lexicon.color` in
 * tools/openclinxr/asset-pipeline/hair/hairbox/playbook.json). `greyFamily`
 * colours (grey/gray/silver/white) are age-weighted in chooseHair and never
 * offered to children. `gray` is a spelling alias of `grey` (weight 0: it
 * resolves as an input name but chooseHair returns `grey`).
 */
export type HairColour = {
  readonly name: string;
  readonly hex: string;
  readonly greyFamily: boolean;
  /** Relative weight inside its pool in chooseHair. */
  readonly weight: number;
};

export const HAIR_COLOURS: readonly HairColour[] = [
  { name: "jet black", hex: "#0e0c0c", greyFamily: false, weight: 8 },
  { name: "black", hex: "#1b1716", greyFamily: false, weight: 14 },
  { name: "dark brown", hex: "#3b2a1e", greyFamily: false, weight: 18 },
  { name: "chestnut", hex: "#5b3420", greyFamily: false, weight: 8 },
  { name: "light brown", hex: "#8a6342", greyFamily: false, weight: 12 },
  { name: "brown", hex: "#5a3a24", greyFamily: false, weight: 16 },
  { name: "auburn", hex: "#6e2f1c", greyFamily: false, weight: 4 },
  { name: "ginger", hex: "#a04a22", greyFamily: false, weight: 2 },
  { name: "red", hex: "#8c2f1a", greyFamily: false, weight: 3 },
  { name: "strawberry blonde", hex: "#c08a5e", greyFamily: false, weight: 3 },
  { name: "platinum", hex: "#e2d7c1", greyFamily: false, weight: 2 },
  { name: "blonde", hex: "#c9a66b", greyFamily: false, weight: 8 },
  { name: "copper", hex: "#8a3b1e", greyFamily: false, weight: 3 },
  { name: "grey", hex: "#8d8a86", greyFamily: true, weight: 50 },
  { name: "gray", hex: "#8d8a86", greyFamily: true, weight: 0 },
  { name: "silver", hex: "#b9b6b2", greyFamily: true, weight: 25 },
  { name: "white", hex: "#d9d6d0", greyFamily: true, weight: 25 },
];

/** Resolve a colour name or #rrggbb hex to a hex value. Null when unknown: never guess. */
export function resolveHairColour(colour: string): { name: string | null; hex: string } | null {
  const text = colour.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return { name: null, hex: text };
  const normalized = text.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  const found = HAIR_COLOURS.find((entry) => entry.name === normalized);
  return found ? { name: found.name, hex: found.hex } : null;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Share of picks that go to the grey-family pool, by age. Children: never. */
function greyFamilyShare(age: number): number {
  if (age < 18) return 0;
  if (age < 30) return 0.03;
  if (age < 40) return 0.06;
  if (age < 50) return 0.16;
  if (age < 60) return 0.3;
  if (age < 70) return 0.44;
  return 0.58;
}

function weightedPick<T extends { weight: number }>(pool: readonly T[], draw: number): T {
  const total = pool.reduce((sum, entry) => sum + entry.weight, 0);
  let cursor = draw * total;
  for (const entry of pool) {
    cursor -= entry.weight;
    if (cursor < 0) return entry;
  }
  return pool[pool.length - 1] as T;
}

export type HairChoice = {
  readonly styleId: string;
  readonly colourName: string;
  readonly colourHex: string;
  readonly seed: number;
};

/**
 * Deterministic style+colour for an age/sex presentation. Uniform over the
 * styles the menu offers to that group by default (minus any `notOffered`
 * group), so every offered style appears and none dominates.
 */
export function chooseHair(input: { age: number; sex: "female" | "male"; seed: number }): HairChoice {
  if (input.sex !== "female" && input.sex !== "male") {
    throw new Error(`chooseHair: sex must be "female" or "male", got ${String(input.sex)}`);
  }
  if (!Number.isFinite(input.age) || input.age < 0) {
    throw new Error(`chooseHair: age must be a nonnegative number, got ${String(input.age)}`);
  }
  if (!Number.isInteger(input.seed) || input.seed < 0) {
    throw new Error(`chooseHair: seed must be a nonnegative integer, got ${String(input.seed)}`);
  }
  const group = hairAudienceGroupFor(input.age, input.sex);
  const offered = hairStylesOfferedTo(group);
  const rng = mulberry32(input.seed);
  const style = offered[Math.floor(rng() * offered.length)] as HairStyleMenuEntry;
  const greyDraw = rng();
  const greyPool = HAIR_COLOURS.filter((c) => c.greyFamily && c.weight > 0);
  const naturalPool = HAIR_COLOURS.filter((c) => !c.greyFamily);
  const colour =
    greyDraw < greyFamilyShare(input.age) ? weightedPick(greyPool, rng()) : weightedPick(naturalPool, rng());
  return { styleId: style.id, colourName: colour.name, colourHex: colour.hex, seed: input.seed };
}
