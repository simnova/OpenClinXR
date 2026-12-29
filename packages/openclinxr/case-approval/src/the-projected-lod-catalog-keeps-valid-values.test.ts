/**
 * P3 — the learner LOD catalog projection keeps every valid value the
 * browser loader reads, drops unknown keys at every depth, and refuses
 * (throws; the route answers damaged) a required field that is invalid
 * instead of silently rewriting it.
 *
 * Loader contract read from `parseHumanoidLodCatalog`
 * (packages/openclinxr/stations/humanoid-lod/src/catalog.ts), which the
 * xr-asset-loading runtime uses for built-bundle catalogs:
 * - schemaVersion === 1; initialTier === "room";
 *   inspectionFallbackTier === "full"; anatomyProfile null|string.
 * - source { file: string, bytes: safe int > 0, sha256: hex64 }.
 * - tiers room/approach/full: url `tiers/<id>.glb`, bytes > 0 safe int,
 *   sha256 hex64, triangles safe int >= 0, mode string.
 * - regions: id /^[a-z][a-z0-9-]{0,63}$/, url `regions/<id>.bin`,
 *   bytes/sha256 as above, baseTier === "room".
 * - roomSatisfiedRegions: id strings, disjoint from regions, unique.
 * - unavailableRegions: { name: id, fallbackTier: "full", reason: string },
 *   disjoint from regions + roomSatisfiedRegions, unique.
 * - full tier bytes/sha256 must equal source bytes/sha256.
 * Resolve-time reads (`resolveHumanoidLodSelection`): tier url (with the
 * tier record spread), region url + baseTier, roomSatisfiedRegions,
 * inspectionFallbackTier, and initialTier as the default selection.
 * The free-text fields the loader only type-checks (source.file, tier
 * mode, anatomyProfile, unavailable reason) pass only through the
 * grammars the builders actually emit (basename `<stem>.glb`, the room
 * builder's mode enum, profile-name tokens, kebab reason tokens), so a
 * planted secret string cannot ride along inside a "valid" field.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { projectLodManifestForLearner, runsDirOf } from "@openclinxr/case-approval";

const SOURCE_SHA = "a".repeat(64);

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

describe("projectLodManifestForLearner (P3)", () => {
  it("passes a valid catalog through unchanged", () => {
    const catalog = validCatalog();
    expect(projectLodManifestForLearner(catalog)).toEqual(catalog);
  });

  it("the real shipped manifests project to themselves, so the loader result is identical before and after", () => {
    const lodDir = new URL("../../../../apps/ui-xr/public/generated-humanoids/lod", import.meta.url);
    const manifests = readdirSync(lodDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(lodDir.pathname, entry.name, "manifest.json"));
    expect(manifests.length).toBeGreaterThan(0);
    for (const path of manifests) {
      const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      expect(projectLodManifestForLearner(manifest), path).toEqual(manifest);
    }
  });

  it.skipIf(!existsSync(join(runsDirOf({}), "g1_unknown_proof_v1", "g1_unknown_proof_v1__v1__patient_g1_proof_v1", "humanoid_lod", "catalog", "manifest.json")))(
    "the G1 bundle manifest projects to itself, so the loader result is identical before and after",
    () => {
      const path = join(runsDirOf({}), "g1_unknown_proof_v1", "g1_unknown_proof_v1__v1__patient_g1_proof_v1", "humanoid_lod", "catalog", "manifest.json");
      const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      expect(projectLodManifestForLearner(manifest)).toEqual(manifest);
    },
  );

  it("reviewer example: a pelvis unavailable region passes through unchanged", () => {
    const catalog = validCatalog();
    (catalog["unavailableRegions"] as unknown[]).push({ name: "pelvis", fallbackTier: "full", reason: "regional-build-unavailable" });
    expect(projectLodManifestForLearner(catalog)).toEqual(catalog);
  });

  it("reviewer example: face listed in both regions and roomSatisfiedRegions is refused, not silently dropped from one side", () => {
    const catalog = validCatalog();
    catalog["roomSatisfiedRegions"] = ["face"];
    expect(() => projectLodManifestForLearner(catalog)).toThrow(/room-satisfied|face/u);
  });

  it("reviewer example: initialTier full is refused, not rewritten to room", () => {
    const catalog = validCatalog();
    catalog["initialTier"] = "full";
    expect(() => projectLodManifestForLearner(catalog)).toThrow(/initialTier/u);
  });

  it("drops unknown keys at every depth and keeps every known value", () => {
    const catalog = validCatalog();
    catalog["note"] = "SENTINELP3SECRET";
    (catalog["source"] as Record<string, unknown>)["note"] = "SENTINELP3SECRET";
    ((catalog["tiers"] as Record<string, Record<string, unknown>>)["room"]!)["note"] = "SENTINELP3SECRET";
    (catalog["tiers"] as Record<string, unknown>)["evil"] = { url: "tiers/evil.glb" };
    ((catalog["regions"] as Record<string, Record<string, unknown>>)["face"]!)["note"] = "SENTINELP3SECRET";
    ((catalog["unavailableRegions"] as Array<Record<string, unknown>>)[0]!)["note"] = "SENTINELP3SECRET";

    const projected = projectLodManifestForLearner(catalog);
    expect(JSON.stringify(projected)).not.toContain("SENTINELP3SECRET");
    expect(projected).toEqual(validCatalog());
  });

  it("refuses every other invalid required value the loader rejects, instead of rewriting it", () => {
    const cases: Array<[string, (catalog: Record<string, unknown>) => void]> = [
      ["schemaVersion 2", (c) => { c["schemaVersion"] = 2; }],
      ["inspectionFallbackTier room", (c) => { c["inspectionFallbackTier"] = "room"; }],
      ["anatomyProfile secret token", (c) => { c["anatomyProfile"] = "SENTINELP3SECRET"; }],
      ["source file secret token", (c) => { (c["source"] as Record<string, unknown>)["file"] = "SENTINELP3SECRET"; }],
      ["tier mode secret token", (c) => { ((c["tiers"] as Record<string, Record<string, unknown>>)["room"]!)["mode"] = "SENTINELP3SECRET"; }],
      ["tier url wrong", (c) => { ((c["tiers"] as Record<string, Record<string, unknown>>)["room"]!)["url"] = "tiers/evil.glb"; }],
      ["tier bytes zero", (c) => { ((c["tiers"] as Record<string, Record<string, unknown>>)["room"]!)["bytes"] = 0; }],
      ["tier sha256 not hex64", (c) => { ((c["tiers"] as Record<string, Record<string, unknown>>)["room"]!)["sha256"] = "xyz"; }],
      ["triangles negative", (c) => { ((c["tiers"] as Record<string, Record<string, unknown>>)["room"]!)["triangles"] = -1; }],
      ["full tier differs from source", (c) => { ((c["tiers"] as Record<string, Record<string, unknown>>)["full"]!)["bytes"] = 99; }],
      ["region baseTier full", (c) => { ((c["regions"] as Record<string, Record<string, unknown>>)["face"]!)["baseTier"] = "full"; }],
      ["region id grammar", (c) => { c["regions"] = { SENTINELP3SECRET: { url: "regions/x.bin", bytes: 1, sha256: "e".repeat(64), baseTier: "room" } }; c["roomSatisfiedRegions"] = []; c["unavailableRegions"] = []; }],
      ["unavailable reason secret token", (c) => { ((c["unavailableRegions"] as Array<Record<string, unknown>>)[0]!)["reason"] = "SENTINELP3SECRET"; }],
      ["unavailable duplicates a region", (c) => { c["unavailableRegions"] = [{ name: "face", fallbackTier: "full", reason: "regional-build-unavailable" }]; }],
      ["roomSatisfied duplicate", (c) => { c["roomSatisfiedRegions"] = ["hand", "hand"]; }],
      ["missing tiers.room", (c) => { delete (c["tiers"] as Record<string, unknown>)["room"]; }],
      ["anatomyProfile number", (c) => { c["anatomyProfile"] = 7; }],
      ["source and full bytes zero", (c) => { (c["source"] as Record<string, unknown>)["bytes"] = 0; ((c["tiers"] as Record<string, Record<string, unknown>>)["full"]!)["bytes"] = 0; }],
      ["source sha256 not hex64", (c) => { (c["source"] as Record<string, unknown>)["sha256"] = "xyz"; }],
      ["source not a record", (c) => { c["source"] = "person.glb"; }],
      ["tiers.full sha differs from source", (c) => { ((c["tiers"] as Record<string, Record<string, unknown>>)["full"]!)["sha256"] = "f".repeat(64); }],
      ["tier triangles non-integer", (c) => { ((c["tiers"] as Record<string, Record<string, unknown>>)["room"]!)["triangles"] = 1.5; }],
      ["region url wrong", (c) => { ((c["regions"] as Record<string, Record<string, unknown>>)["face"]!)["url"] = "regions/evil.bin"; }],
      ["region bytes zero", (c) => { ((c["regions"] as Record<string, Record<string, unknown>>)["face"]!)["bytes"] = 0; }],
      ["region sha256 not hex64", (c) => { ((c["regions"] as Record<string, Record<string, unknown>>)["face"]!)["sha256"] = "xyz"; }],
      ["region entry not a record", (c) => { (c["regions"] as Record<string, unknown>)["face"] = "regions/face.bin"; }],
      ["regions not a record", (c) => { c["regions"] = []; }],
      ["roomSatisfiedRegions not an array", (c) => { c["roomSatisfiedRegions"] = "hand"; }],
      ["roomSatisfiedRegions secret token", (c) => { c["roomSatisfiedRegions"] = ["SENTINELP3SECRET"]; }],
      ["unavailableRegions not an array", (c) => { c["unavailableRegions"] = { name: "foot" }; }],
      ["unavailable fallbackTier room", (c) => { ((c["unavailableRegions"] as Array<Record<string, unknown>>)[0]!)["fallbackTier"] = "room"; }],
      ["unavailable name secret token", (c) => { ((c["unavailableRegions"] as Array<Record<string, unknown>>)[0]!)["name"] = "SENTINELP3SECRET"; }],
      ["unavailable duplicates roomSatisfied", (c) => { c["unavailableRegions"] = [{ name: "hand", fallbackTier: "full", reason: "regional-build-unavailable" }]; }],
      ["unavailable entry not a record", (c) => { c["unavailableRegions"] = ["foot"]; }],
    ];
    for (const [label, mutate] of cases) {
      const catalog = validCatalog();
      mutate(catalog);
      expect(() => projectLodManifestForLearner(catalog), label).toThrow();
    }
  });

  it("runsDirOf uses the explicit dir, then the env override, then the default runs directory", () => {
    const saved = process.env["OPENCLINXR_RECIPE_RUNS_DIR"];
    try {
      delete process.env["OPENCLINXR_RECIPE_RUNS_DIR"];
      expect(runsDirOf({})).toBe("/Volumes/files/openclinxr-assets/store/recipe-runs");
      process.env["OPENCLINXR_RECIPE_RUNS_DIR"] = "/tmp/sp3-runs";
      expect(runsDirOf({})).toBe("/tmp/sp3-runs");
      expect(runsDirOf({ runsDir: "/tmp/sp3-explicit" })).toBe("/tmp/sp3-explicit");
    } finally {
      if (saved === undefined) {
        delete process.env["OPENCLINXR_RECIPE_RUNS_DIR"];
      } else {
        process.env["OPENCLINXR_RECIPE_RUNS_DIR"] = saved;
      }
    }
  });
});
