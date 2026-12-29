/**
 * The one hair style menu (S1): the only place that lists styles the strand-hair
 * generator can make. Each `description` is a hairbox/generate.py request
 * description (paired with an explicit `color` override at run time), checked
 * against `generate.resolve_recipe` in the station tests.
 *
 * `offeredTo` is who a style is offered to BY DEFAULT. A
 * styleId outside this menu is refused at plan time in plain words (never
 * silently replaced). A style that fails on a body group is marked in `notOffered`
 * with the reason instead of being tuned, and planHairGenerate REFUSES such a
 * style when the actor's age is given (S1d; without age only the head size
 * measured at run decides child or adult). Styles merely absent from
 * `offeredTo` remain explicitly requestable.
 *
 * Person groups: adult woman (adult-female), adult man (adult-male), girl,
 * boy, and older person. "Older person" is not a separate style group: at
 * older ages the style menu is the adult menu for that sex.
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

type HairStyleMenuEntry = {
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

const CHILD_PONYTAIL_HIGH_REASON =
  "S1b native captures on the MPFB child body: high ponytail tail fans out in the groom itself " +
  "(tip spread ~2x an adult high ponytail, wispy strands over the chest) — not offered to children; " +
  "mid/low ponytails and buns cover like adults after the station generation-scale fix";

export const HAIR_STYLE_MENU: readonly HairStyleMenuEntry[] = [
  {
    id: "straight-shoulder-side-part",
    label: "Shoulder length, side part",
    description: "shoulder-length straight hair with a side part",
    lengthClass: "shoulder",
    physics: true,
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
  },
  {
    id: "straight-shoulder-centre-part",
    label: "Shoulder length, centre part",
    description: "shoulder-length straight hair with a centre part",
    lengthClass: "shoulder",
    physics: true,
    offeredTo: ["adult-female", "girl"],
  },
  {
    id: "straight-long-side-part",
    label: "Long, side part",
    description: "long straight hair with a side part",
    lengthClass: "long",
    physics: true,
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
  },
  {
    id: "straight-long-centre-part",
    label: "Long, centre part",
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
    notOffered: { girl: CHILD_PONYTAIL_HIGH_REASON, boy: CHILD_PONYTAIL_HIGH_REASON },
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
    offeredTo: ["adult-female", "adult-male", "girl", "boy"],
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
 * Hair colours: the ONE table (S1c; hue rule added in S1d). Each named colour carries:
 * - `nameHex`: the name colour — the sRGB a person should see (the target).
 * - `materialHex`: the material colour — the sRGB hex written into the
 *   strand-hair index entry, which the app reads as the hair albedo
 *   (`attachment.color` -> `uAlbedo`). In the clinic room the legacy hair
 *   shader renders far darker than the material hex, so `materialHex` is
 *   much lighter than `nameHex` for most names.
 *
 * `materialHex` was measured, not guessed (S1c proof, store
 * cleanup-2026-12-19/s1c): on one head (pedparent) with one straight style
 * (straight-long-centre-part, seed 41, the S1b groom), 12 probe materials
 * (9 greys #000000..#ffffff plus #ff0000/#00ff00/#0000ff, entry colour only —
 * the groom bytes do not depend on colour) were captured in the clinic room
 * front and side. The lit hair was measured as the brightest 30% of hair-mask
 * pixels in the #ffffff probe (mask = pixels differing between the #ffffff
 * and #000000 probes, eroded); grey probes give a per-channel curve
 * material -> rendered lit mean, inverted per name and clamped to
 * 0..255, then refined once against the measured renders, subject to the
 * rendered order white > platinum > blonde > light brown > brown >
 * dark brown > black and pairwise distinctness. On that head the maximum
 * rendered lit mean (material #ffffff) averages (128,122,116) sRGB, so
 * white, platinum, strawberry blonde, blonde and silver cannot reach their
 * name colours within dE76 12 (best effort taken, differences stated in the
 * S1c RESULT); ginger reaches it front but not side. The same materials
 * render brighter on heads standing closer to the clinic lights (measured
 * on a short crop, a ponytail and a dark-skinned straight head): order and
 * hue hold there, absolute Lab distances do not — one table cannot match
 * two lighting gains at once.
 *
 * S1d hue rule (supersedes dE-only fitting, which let blonde render olive,
 * strawberry khaki and silver green while distances looked acceptable):
 * rendered lit hair must keep the NAME colour's Lab hue angle within
 * 8 degrees for coloured names (name chroma >= 5), grey/silver/white must
 * render at chroma < 4, and where brightness cannot be reached the hue is
 * kept and less brightness accepted — the blue channel is not driven toward
 * zero; chroma is lowered instead. Materials were re-fit on the S1c curve
 * (hue-ray targets: keep hue, accept less L, lower C where unreachable),
 * then refined against S1d captures on the same head/style (store
 * cleanup-2026-12-19/s1d; finals-measured.json): every coloured name
 * renders within 3.2 degrees of name hue (front and profile), grey-family
 * chroma <= 3.0, septuple L order holds in both views. Neutral materials
 * are slightly blue-compensated (#dadfe2/#e8eef1/#f6fdff) to cancel the
 * renderer's warm tint on neutral greys. Ginger/red materials were muted
 * (higher G/B) so blue does not clamp toward zero; blonde reads golden,
 * strawberry blonde light red-gold, platinum cream-hued at the reachable
 * brightness (still far below its name L* on this head — stated in S1d).
 *
 * `nameHex` values are the previous station/playbook hexes, except white:
 * raised from #d9d6d0 (whose lightness sits below platinum) to #f3f1ec so
 * the white > platinum order holds for the name colours themselves.
 * `greyFamily` colours (grey/gray/silver/white) are never offered to
 * children. `gray` is a spelling alias of `grey` (same hexes).
 */
type HairColour = {
  readonly name: string;
  /** Plain-words label for admin/recipe lists ("Light brown"). */
  readonly label: string;
  /** Name colour: what a person should see (target rendered sRGB hex). */
  readonly nameHex: string;
  /** Material colour: hex written to the strand-hair index (albedo). */
  readonly materialHex: string;
  /** Back-compatible alias of `materialHex` (what older consumers read). */
  readonly hex: string;
  readonly greyFamily: boolean;
};

export const HAIR_COLOURS: readonly HairColour[] = [
  { name: "jet black", label: "Jet black", nameHex: "#0e0c0c", materialHex: "#4c4a4e", hex: "#4c4a4e", greyFamily: false },
  { name: "black", label: "Black", nameHex: "#1b1716", materialHex: "#666264", hex: "#666264", greyFamily: false },
  { name: "dark brown", label: "Dark brown", nameHex: "#3b2a1e", materialHex: "#9d8572", hex: "#9d8572", greyFamily: false },
  { name: "chestnut", label: "Chestnut", nameHex: "#5b3420", materialHex: "#ce9674", hex: "#ce9674", greyFamily: false },
  { name: "light brown", label: "Light brown", nameHex: "#8a6342", materialHex: "#ffd1a0", hex: "#ffd1a0", greyFamily: false },
  { name: "brown", label: "Brown", nameHex: "#5a3a24", materialHex: "#cb9f7b", hex: "#cb9f7b", greyFamily: false },
  { name: "auburn", label: "Auburn", nameHex: "#6e2f1c", materialHex: "#eb8c69", hex: "#eb8c69", greyFamily: false },
  { name: "ginger", label: "Ginger", nameHex: "#a04a22", materialHex: "#ffb38c", hex: "#ffb38c", greyFamily: false },
  { name: "red", label: "Red", nameHex: "#8c2f1a", materialHex: "#fd957a", hex: "#fd957a", greyFamily: false },
  { name: "strawberry blonde", label: "Strawberry blonde", nameHex: "#c08a5e", materialHex: "#ffc38a", hex: "#ffc38a", greyFamily: false },
  { name: "platinum", label: "Platinum", nameHex: "#e2d7c1", materialHex: "#faf6e1", hex: "#faf6e1", greyFamily: false },
  { name: "blonde", label: "Blonde", nameHex: "#c9a66b", materialHex: "#ffe9b5", hex: "#ffe9b5", greyFamily: false },
  { name: "copper", label: "Copper", nameHex: "#8a3b1e", materialHex: "#ff9157", hex: "#ff9157", greyFamily: false },
  { name: "grey", label: "Grey", nameHex: "#8d8a86", materialHex: "#dadfe2", hex: "#dadfe2", greyFamily: true },
  { name: "gray", label: "Gray", nameHex: "#8d8a86", materialHex: "#dadfe2", hex: "#dadfe2", greyFamily: true },
  { name: "silver", label: "Silver", nameHex: "#b9b6b2", materialHex: "#e8eef1", hex: "#e8eef1", greyFamily: true },
  { name: "white", label: "White", nameHex: "#f3f1ec", materialHex: "#f6fdff", hex: "#f6fdff", greyFamily: true },
];

/**
 * The ONE plain-words label table for styles and colours (S1d), for the
 * admin list and exported from the package root for the recipe graph
 * (`tools/openclinxr/recipe-graph/steps/strand-hair.ts` derives its colour
 * choice labels from this — no second table anywhere). Derived once from
 * HAIR_STYLE_MENU / HAIR_COLOURS above, never hand-written twice.
 */
export const HAIR_LABELS = {
  styles: HAIR_STYLE_MENU.map((entry) => ({ id: entry.id, label: entry.label })),
  colours: HAIR_COLOURS.map((entry) => ({ name: entry.name, label: entry.label, materialHex: entry.materialHex })),
};

export type ResolvedHairColour = {
  readonly name: string | null;
  /** Plain-words label for a named colour ("Light brown"); null for custom hex. */
  readonly label: string | null;
  /** Material hex (back-compatible field name): what goes to the index. */
  readonly hex: string;
  /** Name colour target for a named colour; null for a custom #rrggbb. */
  readonly nameHex: string | null;
  readonly materialHex: string;
};

/**
 * Resolve a colour name or a custom #rrggbb hex. Case colour words used in
 * cases (black, brown, dark_brown, light_brown, grey, ...) resolve here:
 * underscores/hyphens/case/extra spaces are normalised to the table name
 * (`dark_brown` -> `dark brown`). A custom `#rrggbb` is NOT name-calibrated:
 * it stays a material colour exactly as given (documented behaviour), so
 * `nameHex` is null and the hex is written to the index unchanged.
 * Null when unknown: never guess.
 */
export function resolveHairColour(colour: string): ResolvedHairColour | null {
  const text = colour.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return { name: null, label: null, hex: text, nameHex: null, materialHex: text };
  const normalized = text.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  const found = HAIR_COLOURS.find((entry) => entry.name === normalized);
  return found
    ? { name: found.name, label: found.label, hex: found.materialHex, nameHex: found.nameHex, materialHex: found.materialHex }
    : null;
}

/** Eyebrows read a shade darker than the head hair: linear light kept from the name colour. */
const BROW_SHARE_OF_NAME_COLOUR = 0.55;
/** A custom hex is a material colour (much paler than the hair it draws), so it is cut further. */
const BROW_SHARE_OF_CUSTOM_MATERIAL = 0.17;

/**
 * Short hair barely shades itself, so the materials measured on long hair draw it far too pale:
 * in the clinic room black crops read grey and dark brown read light brown. This share of the
 * name colour's linear light draws short hair as its name says.
 */
const SHORT_HAIR_SHARE_OF_NAME_COLOUR = 2;

const toLinear = (s: number): number => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
const toSrgb = (linear: number): number => (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055);

/** `hex` with its linear light multiplied by `share`; no channel goes above `ceiling`. */
function shareOfHex(hex: string, share: number, ceiling = "#ffffff"): string {
  const channels = (value: string) => (value.slice(1).match(/../g) ?? []).map((pair) => toLinear(Number.parseInt(pair, 16) / 255));
  const limits = channels(ceiling);
  const scaled = channels(hex).map((linear, i) => Math.min(linear * share, limits[i] ?? 1));
  return `#${scaled.map((linear) => Math.round(toSrgb(linear) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** Eyebrow colour (sRGB hex) that goes with a resolved hair colour. */
export function browHexFor(colour: ResolvedHairColour): string {
  return colour.nameHex === null
    ? shareOfHex(colour.materialHex, BROW_SHARE_OF_CUSTOM_MATERIAL)
    : shareOfHex(colour.nameHex, BROW_SHARE_OF_NAME_COLOUR);
}

/** Material colour for one style: a custom hex and long hair keep the menu's material. */
export function hairMaterialHexFor(colour: ResolvedHairColour, lengthClass: "shoulder" | "long" | "short"): string {
  if (lengthClass !== "short" || colour.nameHex === null) return colour.materialHex;
  return shareOfHex(colour.nameHex, SHORT_HAIR_SHARE_OF_NAME_COLOUR, colour.materialHex);
}
