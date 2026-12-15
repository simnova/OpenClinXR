/**
 * HS-1 hair score math: pure functions over raw RGB(A) pixel buffers.
 *
 * The capture side (`score-actor.ts`) renders measurement passes into the app
 * canvas and ships the pixels here; every number in score.json comes from
 * these functions, and `score-math.test.ts` pins them on synthetic images.
 *
 * Coordinate convention: row-major, top-down, `(0,0)` is the top-left pixel.
 */

export type RgbImage = { w: number; h: number; data: Uint8Array };

function assertMaskSize(mask: Uint8Array, w: number, h: number, label: string): void {
  if (mask.length !== w * h) throw new Error(`${label}: mask size ${mask.length} != ${w}x${h}`);
}

/** Magenta-ward change between a normal render and the same render with the
 *  scalp material swapped to flat unlit magenta. Tone mapping + sRGB keep the
 *  absolute colour unpredictable, so both passes are compared differentially:
 *  the scalp's dark tinted surface always gains a lot of R and B and little G. */
export function isMagentaShift(nr: number, ng: number, nb: number, mr: number, mg: number, mb: number): boolean {
  return mr - nr > 40 && mb - nb > 40 && mg - ng < 100;
}

/** Pixel mask (1 = scalp) from a scalp-only normal/magenta render pair. */
export function scalpMask(normal: RgbImage, magenta: RgbImage): Uint8Array {
  if (normal.w !== magenta.w || normal.h !== magenta.h || normal.data.length !== magenta.data.length) {
    throw new Error("scalpMask: image size mismatch");
  }
  const out = new Uint8Array(normal.w * normal.h);
  const a = normal.data;
  const b = magenta.data;
  for (let i = 0, p = 0; i < a.length; i += 3, p++) {
    if (isMagentaShift(a[i]!, a[i + 1]!, a[i + 2]!, b[i]!, b[i + 1]!, b[i + 2]!)) out[p] = 1;
  }
  return out;
}

/** bare = share of the hair-covered scalp that shows through the hair.
 *  S = scalp pixel set (scalp-only pass); B = scalp pixels still visible in
 *  the full scene. The intersection keeps stray magenta-ward noise elsewhere
 *  in the frame (specular flicker between the two renders) out of the count. */
export function bareRatio(scalp: Uint8Array, visible: Uint8Array): { bare: number; scalpPixels: number; visiblePixels: number } {
  if (scalp.length !== visible.length) throw new Error("bareRatio: mask size mismatch");
  let s = 0;
  let v = 0;
  for (let i = 0; i < scalp.length; i++) {
    if (scalp[i] === 1) {
      s++;
      if (visible[i] === 1) v++;
    }
  }
  return { bare: s === 0 ? 0 : v / s, scalpPixels: s, visiblePixels: v };
}

function discOffsets(diameter: number): ReadonlyArray<readonly [number, number]> {
  if (!Number.isInteger(diameter) || diameter < 1 || diameter % 2 === 0) {
    throw new Error(`disc diameter must be a positive odd integer, got ${diameter}`);
  }
  const radius = Math.floor(diameter / 2);
  const radiusSq = (diameter / 2) ** 2;
  const offsets: Array<readonly [number, number]> = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy <= radiusSq) offsets.push([dx, dy]);
    }
  }
  return offsets;
}

/** Binary morphological opening with a circular structuring element. */
export function openMaskDisc(mask: Uint8Array, w: number, h: number, diameter: number): Uint8Array {
  assertMaskSize(mask, w, h, "openMaskDisc");
  const offsets = discOffsets(diameter);
  const eroded = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let keep = true;
      for (const [dx, dy] of offsets) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || xx >= w || yy < 0 || yy >= h || mask[yy * w + xx] !== 1) {
          keep = false;
          break;
        }
      }
      if (keep) eroded[y * w + x] = 1;
    }
  }
  const opened = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (eroded[y * w + x] !== 1) continue;
      for (const [dx, dy] of offsets) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && xx < w && yy >= 0 && yy < h) opened[yy * w + xx] = 1;
      }
    }
  }
  return opened;
}

type Component = { pixels: number[]; x0: number; x1: number; y0: number; y1: number };

function components(mask: Uint8Array, w: number, h: number): Component[] {
  assertMaskSize(mask, w, h, "components");
  const seen = new Uint8Array(mask.length);
  const found: Component[] = [];
  for (let seed = 0; seed < mask.length; seed++) {
    if (mask[seed] !== 1 || seen[seed] === 1) continue;
    const queue = [seed];
    seen[seed] = 1;
    const pixels: number[] = [];
    let x0 = w;
    let x1 = -1;
    let y0 = h;
    let y1 = -1;
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q]!;
      const x = i % w;
      const y = Math.floor(i / w);
      pixels.push(i);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
          const next = yy * w + xx;
          if (mask[next] === 1 && seen[next] === 0) {
            seen[next] = 1;
            queue.push(next);
          }
        }
      }
    }
    found.push({ pixels, x0, x1, y0, y1 });
  }
  return found;
}

/** Area of the largest 8-connected foreground component. */
export function largestComponentArea(mask: Uint8Array, w: number, h: number): number {
  return components(mask, w, h).reduce((largest, component) => Math.max(largest, component.pixels.length), 0);
}

/**
 * Estimate the width of elongated part-line components. For each component
 * whose long axis is at least twice its short axis, collect foreground run
 * lengths perpendicular to the long axis and return their median.
 */
export function partLineWidthPx(mask: Uint8Array, w: number, h: number): number | null {
  const widths: number[] = [];
  for (const component of components(mask, w, h)) {
    const bw = component.x1 - component.x0 + 1;
    const bh = component.y1 - component.y0 + 1;
    if (component.pixels.length < 3 || Math.max(bw, bh) < 2 * Math.min(bw, bh)) continue;
    const own = new Set(component.pixels);
    if (bh >= bw) {
      for (let y = component.y0; y <= component.y1; y++) {
        let run = 0;
        for (let x = component.x0; x <= component.x1 + 1; x++) {
          if (x <= component.x1 && own.has(y * w + x)) run++;
          else if (run > 0) {
            widths.push(run);
            run = 0;
          }
        }
      }
    } else {
      for (let x = component.x0; x <= component.x1; x++) {
        let run = 0;
        for (let y = component.y0; y <= component.y1 + 1; y++) {
          if (y <= component.y1 && own.has(y * w + x)) run++;
          else if (run > 0) {
            widths.push(run);
            run = 0;
          }
        }
      }
    }
  }
  if (widths.length === 0) return null;
  widths.sort((a, b) => a - b);
  const mid = Math.floor(widths.length / 2);
  return widths.length % 2 === 1 ? widths[mid]! : (widths[mid - 1]! + widths[mid]!) / 2;
}

/** 1.5x the measured part width, rounded up to a valid odd disc diameter. */
export function openingDiscDiameter(partWidthPx: number, marginScale = 1.5): number {
  if (!(partWidthPx > 0) || !(marginScale >= 1)) throw new Error("openingDiscDiameter: invalid width or scale");
  let diameter = Math.max(1, Math.ceil(partWidthPx * marginScale));
  if (diameter % 2 === 0) diameter++;
  return diameter;
}

export function barePatch(
  scalp: Uint8Array,
  visible: Uint8Array,
  w: number,
  h: number,
  discDiameter: number,
): { barePatchPx: number; barePatchShare: number; opened: Uint8Array } {
  assertMaskSize(scalp, w, h, "barePatch scalp");
  assertMaskSize(visible, w, h, "barePatch visible");
  const withinScalp = new Uint8Array(scalp.length);
  let scalpPixels = 0;
  for (let i = 0; i < scalp.length; i++) {
    if (scalp[i] === 1) {
      scalpPixels++;
      if (visible[i] === 1) withinScalp[i] = 1;
    }
  }
  const opened = openMaskDisc(withinScalp, w, h, discDiameter);
  const barePatchPx = largestComponentArea(opened, w, h);
  return { barePatchPx, barePatchShare: scalpPixels === 0 ? 0 : barePatchPx / scalpPixels, opened };
}

/** Hair pixels from the hair-only pass (black background, lit hair):
 *  anything visibly non-black. Deep shadow roots below the floor drop out of
 *  both the mask and the ROI, so they cannot inflate or dilute the streak. */
export function hairMask(hairOnly: RgbImage, floor = 16): Uint8Array {
  const out = new Uint8Array(hairOnly.w * hairOnly.h);
  const d = hairOnly.data;
  for (let i = 0, p = 0; i < d.length; i += 3, p++) {
    if (Math.max(d[i]!, d[i + 1]!, d[i + 2]!) > floor) out[p] = 1;
  }
  return out;
}

/**
 * Crown/upper ROI, ported from store tools/rays.py: bounding box of the hair
 * mask, x clamped to the 2nd/98th percentile columns, rows from the top of the
 * box down 45% of its height, intersected with the mask.
 */
export function crownRoi(mask: Uint8Array, w: number, h: number, topFrac = 0.45): Uint8Array {
  const out = new Uint8Array(w * h);
  let y0 = h;
  let y1 = -1;
  const colCounts = new Uint16Array(w);
  let total = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] === 1) {
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        colCounts[x]!++;
        total++;
      }
    }
  }
  if (total === 0 || y1 < y0) return out;
  // 2nd/98th percentile columns by cumulative hair-pixel count.
  let lo = 0;
  let acc = 0;
  while (lo < w && acc + colCounts[lo]! < 0.02 * total) {
    acc += colCounts[lo]!;
    lo++;
  }
  let hi = w - 1;
  acc = 0;
  while (hi > lo && acc + colCounts[hi]! < 0.02 * total) {
    acc += colCounts[hi]!;
    hi--;
  }
  const yEnd = Math.min(h - 1, y0 + Math.floor(topFrac * (y1 - y0)));
  for (let y = y0; y <= yEnd; y++) {
    for (let x = lo; x <= hi; x++) {
      if (mask[y * w + x] === 1) out[y * w + x] = 1;
    }
  }
  return out;
}

/** Shrink a mask by `radius`: a pixel survives only if its whole
 *  (2r+1)^2 neighbourhood is set. Used on the streak ROI so every scored
 *  pixel's 9px median window is fully supported by hair (no black-background
 *  bleed at silhouettes), matching the interior-layer signal rays.py saw
 *  against a bright wall. */
export function erodeMask(mask: Uint8Array, w: number, h: number, radius = 4): Uint8Array {
  const out = new Uint8Array(w * h);
  const colSum = new Uint16Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = mask[y * w + x]!;
      colSum[y * w + x] = v + (y > 0 ? colSum[(y - 1) * w + x]! : 0);
    }
  }
  const side = radius * 2 + 1;
  for (let y = radius; y < h - radius; y++) {
    for (let x = radius; x < w - radius; x++) {
      let n = 0;
      for (let dx = -radius; dx <= radius; dx++) {
        n += colSum[(y + radius) * w + x + dx]! - (y - radius > 0 ? colSum[(y - radius - 1) * w + x + dx]! : 0);
      }
      if (n === side * side) out[y * w + x] = 1;
    }
  }
  return out;
}
/** ITU-R 601 luma, matching PIL convert("L"). */
export function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

export function lumaPlane(img: RgbImage): Float64Array {
  const out = new Float64Array(img.w * img.h);
  const d = img.data;
  for (let i = 0, p = 0; i < d.length; i += 3, p++) {
    out[p] = luminance(d[i]!, d[i + 1]!, d[i + 2]!);
  }
  return out;
}

/** 9x9 box median, clamp-to-edge (PIL MedianFilter(9) pads with edge pixels). */
export function median9(src: Float64Array, w: number, h: number, radius = 4): Float64Array {
  const out = new Float64Array(w * h);
  const win: number[] = new Array((radius * 2 + 1) * (radius * 2 + 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          win[n++] = src[yy * w + xx]!;
        }
      }
      const sorted = win.slice(0, n).sort((p, q) => p - q);
      out[y * w + x] = sorted[Math.floor(n / 2)]!;
    }
  }
  return out;
}

/** streak = share of ROI hair pixels >18 luma above their 9px median
 *  (thin bright strands over a darker layer). Ports store tools/rays.py. */
export function streakShares(
  img: RgbImage,
  roi: Uint8Array,
  delta = 18,
  relativeFraction = 0.25,
  relativeFloor = 6,
): { streak: number; streakRel: number; roiPixels: number } {
  if (roi.length !== img.w * img.h) throw new Error("streakShare: mask size mismatch");
  const luma = lumaPlane(img);
  const med = median9(luma, img.w, img.h);
  let n = 0;
  let s = 0;
  let sr = 0;
  for (let i = 0; i < roi.length; i++) {
    if (roi[i] === 1) {
      n++;
      if (luma[i]! - med[i]! > delta) s++;
      if (luma[i]! - med[i]! > Math.max(relativeFloor, relativeFraction * med[i]!)) sr++;
    }
  }
  return { streak: n === 0 ? 0 : s / n, streakRel: n === 0 ? 0 : sr / n, roiPixels: n };
}

export function streakShare(img: RgbImage, roi: Uint8Array, delta = 18): { streak: number; roiPixels: number } {
  const { streak, roiPixels } = streakShares(img, roi, delta);
  return { streak, roiPixels };
}

/** Pack a 1-bit mask for transfer (base64 of bit-packed bytes, MSB first). */
export function packMask(mask: Uint8Array): string {
  const bytes = new Uint8Array(Math.ceil(mask.length / 8));
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) bytes[Math.floor(i / 8)]! |= 1 << (7 - (i % 8));
  }
  let bin = "";
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return Buffer.from(bin, "binary").toString("base64");
}

export function unpackMask(b64: string, pixels: number): Uint8Array {
  const bytes = Buffer.from(b64, "base64");
  const out = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    out[i] = (bytes[Math.floor(i / 8)]! >> (7 - (i % 8))) & 1;
  }
  return out;
}
