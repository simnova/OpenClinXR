import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Robert Hayes's room tier (33,495 triangles) outranked his approach tier (24,386) because the cast
// profile held eyebrow cards at full detail in room only. A lower tier is a download chosen for
// distance; it must never carry more geometry than the tier above it.
const LOD = join(import.meta.dirname, "../../../../../apps/ui-xr/public/generated-humanoids/lod");

interface Tier { url: string; triangles: number; sha256: string }
interface Manifest { tiers: { room: Tier; approach: Tier; full: Tier } }

const stems: string[] = JSON.parse(readFileSync(join(LOD, "index.json"), "utf8")).stems;
const manifest = (stem: string): Manifest => JSON.parse(readFileSync(join(LOD, stem, "manifest.json"), "utf8"));

describe("shipped body-LOD tiers are ordered by triangle count", () => {
  it("lists the shipped cast catalogs", () => {
    expect(stems.length).toBeGreaterThanOrEqual(6);
  });

  it.each(stems)("%s: room <= approach <= full", (stem) => {
    const { tiers } = manifest(stem);
    expect(tiers.room.triangles, `${stem} room exceeds approach`).toBeLessThanOrEqual(tiers.approach.triangles);
    expect(tiers.approach.triangles, `${stem} approach exceeds full`).toBeLessThanOrEqual(tiers.full.triangles);
  });

  it.each(stems)("%s: manifest counts describe the shipped room and approach bytes", (stem) => {
    const { tiers } = manifest(stem);
    for (const tier of [tiers.room, tiers.approach]) {
      const bytes = readFileSync(join(LOD, stem, tier.url));
      expect(createHash("sha256").update(bytes).digest("hex"), `${stem} ${tier.url}`).toBe(tier.sha256);
    }
  });
});
