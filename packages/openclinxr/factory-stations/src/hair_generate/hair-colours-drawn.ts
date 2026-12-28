import type { ResolvedHairColour } from "./menu.js";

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
