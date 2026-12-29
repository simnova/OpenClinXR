/**
 * General PNG measurement any consumer may use: the shared 8-bit PNG decoder and the
 * region-aware luminance reader evidence contracts grade captures with. The capture-grading
 * verdict (uniform or not) lives on `./evidence-capture`, not here.
 */

/** Decoded PNG pixels: dimensions, luminance, per-channel bytes, and the greyscale flag. */
export type { DecodedPng } from "./decode-png.js";
/** Decode an 8-bit non-interlaced PNG into per-pixel luminance and channels; null when undecodable. */
export { decodePng } from "./decode-png.js";

