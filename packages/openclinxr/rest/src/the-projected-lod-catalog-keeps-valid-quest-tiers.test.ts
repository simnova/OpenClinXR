/**
 * questTiers — the shipped manifests' record of the native-Quest
 * `tiers/<tier>.quest.glb` siblings, pinned by the licences gate
 * (tools/spine/checks/licences.ts). The browser loader ignores the
 * record and the body-LOD runtime rewrites shipped tier URLs itself,
 * so it is provenance only; the learner projection must still pass a
 * valid record through unchanged (the shipped manifests project to
 * themselves), refuse a present-but-invalid one as damaged, and omit
 * it when absent so older/built manifests are unchanged.
 */
import { describe, expect, it } from "vitest";
import { projectLodManifestForLearner } from "./built-bundle-resolution.js";

const SOURCE_SHA = "a".repeat(64);

function validQuestTiers(): Record<string, Record<string, unknown>> {
  return {
    room: { url: "tiers/room.quest.glb", bytes: 20, sha256: "e".repeat(64) },
    approach: { url: "tiers/approach.quest.glb", bytes: 30, sha256: "f".repeat(64) },
  };
}

function validCatalog(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    source: { file: "person.glb", bytes: 100, sha256: SOURCE_SHA },
    anatomyProfile: "mpfb-test.profile",
    tiers: {
      room: { url: "tiers/room.glb", triangles: 10, mode: "geometry-only", bytes: 20, sha256: "b".repeat(64) },
      approach: { url: "tiers/approach.glb", triangles: 50, mode: "geometry-and-textures", bytes: 30, sha256: "c".repeat(64) },
      full: { url: "tiers/full.glb", triangles: 100, mode: "source", bytes: 100, sha256: SOURCE_SHA },
    },
    regions: {
      face: { url: "regions/face.bin", bytes: 10, sha256: "d".repeat(64), baseTier: "room" },
    },
    unavailableRegions: [{ name: "foot", fallbackTier: "full", reason: "regional-build-unavailable" }],
    roomSatisfiedRegions: ["hand"],
    initialTier: "room",
    inspectionFallbackTier: "full",
  };
}

function questTiersOf(catalog: Record<string, unknown>): Record<string, Record<string, unknown>> {
  return catalog["questTiers"] as Record<string, Record<string, unknown>>;
}

describe("projectLodManifestForLearner questTiers", () => {
  it("passes a valid questTiers record through unchanged", () => {
    const catalog = validCatalog();
    catalog["questTiers"] = validQuestTiers();
    expect(projectLodManifestForLearner(catalog)).toEqual(catalog);
  });

  it("omits questTiers when absent, leaving the projection unchanged", () => {
    const catalog = validCatalog();
    const projected = projectLodManifestForLearner(catalog);
    expect(projected).toEqual(catalog);
    expect(projected).not.toHaveProperty("questTiers");
  });

  it("refuses every invalid questTiers value, instead of rewriting or dropping it", () => {
    const cases: Array<[string, (catalog: Record<string, unknown>) => void]> = [
      ["not a record", (c) => { c["questTiers"] = "SENTINELQUESTSECRET"; }],
      ["null", (c) => { c["questTiers"] = null; }],
      ["missing approach", (c) => { delete questTiersOf(c)["approach"]; }],
      ["missing room", (c) => { delete questTiersOf(c)["room"]; }],
      ["unknown full entry", (c) => { questTiersOf(c)["full"] = { url: "tiers/full.quest.glb", bytes: 1, sha256: "1".repeat(64) }; }],
      ["unknown entry key", (c) => { questTiersOf(c)["room"]!["note"] = "SENTINELQUESTSECRET"; }],
      ["extra triangles key", (c) => { questTiersOf(c)["room"]!["triangles"] = 10; }],
      ["room entry not a record", (c) => { (c["questTiers"] as Record<string, unknown>)["room"] = "tiers/room.quest.glb"; }],
      ["room url is the default tier url", (c) => { questTiersOf(c)["room"]!["url"] = "tiers/room.glb"; }],
      ["approach url swapped to room quest url", (c) => { questTiersOf(c)["approach"]!["url"] = "tiers/room.quest.glb"; }],
      ["url secret token", (c) => { questTiersOf(c)["room"]!["url"] = "SENTINELQUESTSECRET"; }],
      ["bytes zero", (c) => { questTiersOf(c)["room"]!["bytes"] = 0; }],
      ["bytes negative", (c) => { questTiersOf(c)["approach"]!["bytes"] = -1; }],
      ["bytes non-integer", (c) => { questTiersOf(c)["room"]!["bytes"] = 1.5; }],
      ["bytes string", (c) => { questTiersOf(c)["room"]!["bytes"] = "20"; }],
      ["bytes missing", (c) => { delete questTiersOf(c)["room"]!["bytes"]; }],
      ["sha256 not hex64", (c) => { questTiersOf(c)["room"]!["sha256"] = "xyz"; }],
      ["sha256 uppercase", (c) => { questTiersOf(c)["approach"]!["sha256"] = "F".repeat(64); }],
    ];
    for (const [label, mutate] of cases) {
      const catalog = validCatalog();
      catalog["questTiers"] = validQuestTiers();
      mutate(catalog);
      expect(() => projectLodManifestForLearner(catalog), label).toThrow(/damaged LOD catalog: invalid questTiers/u);
    }
  });
});
