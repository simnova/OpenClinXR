import { readFile } from "node:fs/promises";

import { decodePng } from "../../../../../../packages/openclinxr/png-measure/src/decode-png.js";
import { encodePngRgb } from "../../../../evidence/face-regression/src/png.js";

import type { RgbImage } from "./score-math.js";

export { encodePngRgb };

export function maskPng(mask: Uint8Array, w: number, h: number): Buffer {
  if (mask.length !== w * h) throw new Error(`maskPng: mask size ${mask.length} != ${w}x${h}`);
  const rgb = new Uint8Array(mask.length * 3);
  for (let i = 0; i < mask.length; i++) {
    const value = mask[i] === 1 ? 255 : 0;
    rgb[i * 3] = value;
    rgb[i * 3 + 1] = value;
    rgb[i * 3 + 2] = value;
  }
  return encodePngRgb(w, h, rgb);
}

export async function readRgbPng(filePath: string): Promise<RgbImage> {
  const decoded = decodePng(await readFile(filePath));
  if (!decoded) throw new Error(`cannot decode 8-bit PNG: ${filePath}`);
  const data = new Uint8Array(decoded.w * decoded.h * 3);
  for (let i = 0; i < decoded.w * decoded.h; i++) {
    data[i * 3] = decoded.r[i]!;
    data[i * 3 + 1] = decoded.g[i]!;
    data[i * 3 + 2] = decoded.b[i]!;
  }
  return { w: decoded.w, h: decoded.h, data };
}

export async function readMaskPng(filePath: string): Promise<{ w: number; h: number; mask: Uint8Array }> {
  const image = await readRgbPng(filePath);
  const mask = new Uint8Array(image.w * image.h);
  for (let i = 0; i < mask.length; i++) mask[i] = image.data[i * 3]! >= 128 ? 1 : 0;
  return { w: image.w, h: image.h, mask };
}
