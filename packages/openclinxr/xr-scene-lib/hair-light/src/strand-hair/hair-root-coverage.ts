/** Root coverage and hairline density (split from strand-hair.ts). */

import type { StrandHairData } from "@openclinxr/xr-strand-hair";

/** Root of one child strand, head-local. */
export function childRoot(data: StrandHairData, child: number): [number, number, number] {
  const w0 = data.childW0[child] as number;
  const w1 = data.childW1[child] as number;
  const at = (guide: number, axis: number): number => data.guides[guide * data.pointsPerGuide * 4 + axis] as number;
  return [0, 1, 2].map((axis) => w0 * at(data.childG0[child] as number, axis) + w1 * at(data.childG1[child] as number, axis)
    + (1 - w0 - w1) * at(data.childG2[child] as number, axis)) as [number, number, number];
}

/** How densely strands grow around each point, from 0 (bare) to 1, measured within 4 mm. */
export function rootCoverage(data: StrandHairData, points: ArrayLike<number>): Float32Array {
  const reach = 0.004;
  const cells = new Map<string, number[]>();
  const step = Math.max(1, Math.floor(data.childCount / 20000));
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const cell = (v: number): number => Math.floor(v / reach);
  for (let c = 0; c < data.childCount; c += step) {
    const root = childRoot(data, c);
    const k = key(cell(root[0]), cell(root[1]), cell(root[2]));
    const list = cells.get(k);
    if (list) list.push(...root);
    else cells.set(k, [...root]);
  }
  const counts = new Float32Array(points.length / 3);
  for (let p = 0; p < counts.length; p++) {
    const [x, y, z] = [points[p * 3] as number, points[p * 3 + 1] as number, points[p * 3 + 2] as number];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = cells.get(key(cell(x) + dx, cell(y) + dy, cell(z) + dz)) ?? [];
      for (let i = 0; i < list.length; i += 3) {
        const d = Math.hypot((list[i] as number) - x, (list[i + 1] as number) - y, (list[i + 2] as number) - z);
        if (d < reach) counts[p] = (counts[p] as number) + 1;
      }
    }
  }
  const grown = [...counts].filter((n) => n > 0).sort((a, b) => a - b);
  const full = grown[Math.floor(grown.length / 2)] ?? 1;
  return counts.map((n) => Math.min(n / full, 1));
}

/** Share of full-length strands at a child's root. The rest of the last 1.5 cm above the face is short, fine growth. */
export function hairlineDensity(data: StrandHairData, child: number): number {
  const skull = data.skull;
  if (!skull) return 1;
  const root = childRoot(data, child);
  const unit = root.map((v, axis) => (v - (skull.centre[axis] as number)) / (skull.radii[axis] as number)) as [number, number, number];
  const [x, y, z] = unit;
  if (z <= 0) return 1;
  const bin = ((Math.atan2(x, z) + Math.PI) / (2 * Math.PI)) * 16 - 0.5;
  const low = Math.floor(bin);
  const line = (skull.hairline[(low + 16) % 16] as number) * (1 - bin + low) + (skull.hairline[(low + 17) % 16] as number) * (bin - low);
  const above = (y / (Math.hypot(x, y, z) || 1) - line - 0.02) / 0.16;
  return Math.min(Math.max(above, 0.1), 1);
}
