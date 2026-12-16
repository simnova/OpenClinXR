import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// At the 2.7 m gate (2026-12-16) Robert Hayes's gown chest showed orange skin patches in approach and room and none in
// full, and Kevin's left upper sleeve showed one in approach: decimation moved the gown and sleeve inward by up to the
// tier's errorLimit (1 cm) until they passed under the skin. Pre-fix, the passing skin area rose from 6,371 cm2 (full)
// to 6,809 (approach) and 7,625 (room) for Robert, and from 418 to 608 and 696 for Kevin, summed over the poses.
// Triangle counts alone missed Robert's approach tier (3,452 against full's 5,973): decimated skin passes the cloth
// with fewer, larger triangles, so the area is compared too.
//
// "Passes" (cloth-cover.mjs countBodyThroughCloth): a visible skin vertex that sits under a garment at rest has the
// garment within POKE_PROBE_M behind it in a pose. Poses: the runtime's clips with the idle posture pass, seated and
// supine (room/cast-poses.fixture.json, pnpm lod:cover-poses).
interface BodyThroughCloth { triangles: number; areaM2: number }
interface ClothCover {
  POKE_PROBE_M: number;
  catalogBodyThroughCloth(stem: string, tierBytes: Record<string, Uint8Array>): Record<string, BodyThroughCloth>;
}
// The station's room builder is plain ESM without declarations; load it by URL.
const { catalogBodyThroughCloth, POKE_PROBE_M } = (await import(
  new URL("../room/cloth-cover.mjs", import.meta.url).href
)) as ClothCover;
const LOD = join(import.meta.dirname, "../../../../../apps/ui-xr/public/generated-humanoids");
const stems: string[] = JSON.parse(readFileSync(join(LOD, "lod/index.json"), "utf8")).stems;

describe("no lower body-LOD tier pushes more skin through the clothes than full", () => {
  it("probes a few centimetres behind the skin", () => {
    expect(POKE_PROBE_M).toBeGreaterThan(0.01);
    expect(POKE_PROBE_M).toBeLessThan(0.05);
  });

  it.each(stems)("%s: approach and room pass no more skin through the cloth than full", (stem) => {
    const read = (file: string) => readFileSync(join(LOD, file));
    const result = catalogBodyThroughCloth(stem, {
      full: read(`${stem}.glb`),
      approach: read(`lod/${stem}/tiers/approach.glb`),
      room: read(`lod/${stem}/tiers/room.glb`),
    });
    const full = result["full"]!;
    // The measure sees the cast's own tucked edges: every shipped full tier has some skin at a garment edge.
    expect(full.triangles, `${stem} full`).toBeGreaterThan(0);
    for (const tier of ["approach", "room"]) {
      const lower = result[tier]!;
      expect(lower.triangles, `${stem} ${tier} body-through-cloth triangles`).toBeLessThanOrEqual(full.triangles);
      expect(lower.areaM2 * 1e4, `${stem} ${tier} body-through-cloth cm2`).toBeLessThanOrEqual(full.areaM2 * 1e4 + 1e-6);
    }
  }, 120_000);
});
