import type { ResolvedHairColour } from "./menu.js";

/** Eyebrows read a shade darker than the head hair: linear light kept from the name colour. */
const BROW_SHARE_OF_NAME_COLOUR = 0.55;
/** A custom hex is a material colour (much paler than the hair it draws), so it is cut further. */
const BROW_SHARE_OF_CUSTOM_MATERIAL = 0.17;

/** Eyebrow colour (sRGB hex) that goes with a resolved hair colour. */
export function browHexFor(colour: ResolvedHairColour): string {
  const share = colour.nameHex === null ? BROW_SHARE_OF_CUSTOM_MATERIAL : BROW_SHARE_OF_NAME_COLOUR;
  const channels = (colour.nameHex ?? colour.materialHex).slice(1).match(/../g) ?? [];
  const darker = channels.map((pair) => {
    const s = Number.parseInt(pair, 16) / 255;
    const linear = share * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
    const back = linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
    return Math.round(back * 255).toString(16).padStart(2, "0");
  });
  return `#${darker.join("")}`;
}
