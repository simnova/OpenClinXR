import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOM_CHAIN_RECIPES } from "@openclinxr/factory-stations/room-chain";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalJson,
  collectStageKeyInputs,
  lookupStageCache,
  readCachedResult,
  resolveStageKeyFiles,
  restoreStageCache,
  scrubLightingKeyInput,
  sha256Hex,
  stageKeyDigest,
  storeStageCache,
} from "./cache.js";
import {
  paintedCeilingOcclusionExcludes,
  parseWardChainArgs,
  RoomChainRecipeValidationError,
  validateRoomChainRecipe,
} from "./run.js";

/**
 * Room-chain stage cache unit tests. Pure: no Blender, no Infinigen install,
 * no network. Filesystem reads stay inside the repo (script sources) or a
 * tmp dir; the Blender/Git probes are bypassed via overrides.
 *
 * Cache primitives and CLI parsing remain private unit-test seams. The public
 * runRoomChain/ROOM_CHAIN_RECIPES contract is exercised through ./room-chain by the
 * cwd tests; these private imports count toward the unchanged import ceiling.
 */

const GEN_INPUT = {
  environmentId: "inpatient_ward_room_v1",
  infinigenPrompt: "inpatient ward room",
  seed: 205,
  layoutVariant: "default",
  footprintMeters: { width: 8.77, depth: 7.77, ceilingHeight: 2.42 },
  door: { doorWall: "+y", wallOffsetM: 0.5, hingeSide: "+x", style: "lite", widthM: 0.95, heightM: 2.1 },
};

const FINISH_INPUT = {
  environmentId: "inpatient_ward_room_v1",
  preset: "ward_photo",
  seed: 205,
};

const LIGHT_INPUT = {
  environmentId: "inpatient_ward_room_v1",
  roomGlbPath: "ward-chain.work.glb",
  bboxJson: JSON.stringify({ minX: -4.385, maxX: 4.385, minY: -3.885, maxY: 3.885, minZ: 0, maxZ: 2.42 }),
  castJson: JSON.stringify([{ actorId: "patient", position: [0, 0.5, 1.0] }]),
  mood: "clinic_day",
  seed: 205,
};

const PROBE_OVERRIDES = {
  blenderVersion: "Blender 5.1.1 (test)",
  infinigenCommit: "b11700ebac77695d8f53538705cfdc0cd890c54d",
  infinigenDecorateSha256: "decorate-test-sha",
};

const fakeFileSha256 = (absPath: string): string | null => sha256Hex(`fake-content:${absPath}`);

let tempRoot: string | null = null;

afterEach(() => {
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  tempRoot = null;
});

function makeTempRoot(): string {
  tempRoot = mkdtempSync(path.join(tmpdir(), "room-chain-cache-test-"));
  return tempRoot;
}

describe("room-chain stage cache keys", () => {
  it("is deterministic for identical inputs", () => {
    const first = collectStageKeyInputs("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const second = collectStageKeyInputs("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) expect(first.key).toBe(second.key);
  });

  it("changes when a stage param changes", () => {
    const base = collectStageKeyInputs("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const seeded = collectStageKeyInputs("room_generate", {
      input: { ...GEN_INPUT, seed: 206 },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(base.ok && seeded.ok).toBe(true);
    if (base.ok && seeded.ok) expect(base.key).not.toBe(seeded.key);
  });

  it("changes when one script byte changes", () => {
    const base = collectStageKeyInputs("room_clinic_finish", {
      input: { ...FINISH_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const changed = collectStageKeyInputs("room_clinic_finish", {
      input: { ...FINISH_INPUT },
      overrides: {
        ...PROBE_OVERRIDES,
        fileSha256: (absPath: string) =>
          absPath.endsWith("compose.py")
            ? sha256Hex("one-byte-different")
            : fakeFileSha256(absPath),
      },
    });
    expect(base.ok && changed.ok).toBe(true);
    if (base.ok && changed.ok) expect(base.key).not.toBe(changed.key);
  });

  it("refuses the key when a file cannot be hashed", () => {
    const refused = collectStageKeyInputs("room_generate", {
      input: { ...GEN_INPUT },
      overrides: {
        ...PROBE_OVERRIDES,
        fileSha256: (absPath: string) =>
          absPath.endsWith("bake_shell_materials.py") ? null : fakeFileSha256(absPath),
      },
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.warning).toContain("bake_shell_materials.py");
  });

  it("chains the upstream key: same finish inputs, different bake, different key", () => {
    const first = collectStageKeyInputs("room_clinic_finish", {
      input: { ...FINISH_INPUT },
      upstreamKey: "bake-key-aaa",
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const second = collectStageKeyInputs("room_clinic_finish", {
      input: { ...FINISH_INPUT },
      upstreamKey: "bake-key-bbb",
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) expect(first.key).not.toBe(second.key);
  });

  it("lighting key is outDir-independent: same GLB name, different dir, same key", () => {
    const root = makeTempRoot();
    const cold = { ...LIGHT_INPUT, roomGlbPath: path.join(root, "red-cold", "ward-chain.work.glb") };
    const warm = { ...LIGHT_INPUT, roomGlbPath: path.join(root, "red-warm", "ward-chain.work.glb") };
    const keyOf = (input: Record<string, unknown>): string => {
      const collected = collectStageKeyInputs("lighting_design", {
        input: scrubLightingKeyInput(input),
        upstreamKey: "finish-key",
        overrides: {
          ...PROBE_OVERRIDES,
          fileSha256: (absPath: string) =>
            absPath.endsWith("ward-chain.work.glb") ? sha256Hex("glb-bytes") : fakeFileSha256(absPath),
        },
        workGlbPath: path.join(root, "ward-chain.work.glb"),
      });
      expect(collected.ok).toBe(true);
      if (!collected.ok) throw new Error("unreachable");
      return collected.key;
    };
    // Same basename but different byte content must still miss.
    const sameDir = collectStageKeyInputs("lighting_design", {
      input: scrubLightingKeyInput(cold),
      upstreamKey: "finish-key",
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
      workGlbPath: path.join(root, "ward-chain.work.glb"),
    });
    expect(sameDir.ok).toBe(true);
    expect(keyOf(cold)).toBe(keyOf(warm));
    if (sameDir.ok) expect(keyOf(cold)).not.toBe(sameDir.key);
  });

  it("canonical JSON is field-order stable", () => {
    const inputs = {
      stage: "lighting_design",
      params: { b: 1, a: [3, 2, { z: 1, y: 2 }] },
    };
    const reordered = {
      params: { a: [3, 2, { y: 2, z: 1 }], b: 1 },
      stage: "lighting_design",
    };
    expect(canonicalJson(inputs)).toBe(canonicalJson(reordered));
    expect(stageKeyDigest({ ...inputs, extra: 1 } as never)).not.toBe(
      stageKeyDigest(inputs as never),
    );
  });
});

describe("room-chain stage file lists (real derivation, read-only)", () => {
  it("generate key covers every bake script but never compose.py", () => {
    const files = resolveStageKeyFiles("room_generate", GEN_INPUT);
    const names = files.map((file) => path.basename(file));
    expect(names).toContain("bake_shell_materials.py");
    expect(names).toContain("room-albedo-ao-bake.py");
    expect(names).toContain("room-occlusion-bake.py");
    expect(names).toContain("run_fixed_footprint.py");
    expect(names).toContain("infinigen-single-room-extract.py");
    expect(files.some((file) => file.endsWith(".patch"))).toBe(true);
    expect(files.some((file) => path.basename(file) === "compose.py")).toBe(false);
    expect(files.some((file) => file.includes("room_clinic_finish"))).toBe(false);
    expect(files.some((file) => file.includes("lighting_design"))).toBe(false);
  });

  it("finish key covers compose.py, its modules and its textures", () => {
    const files = resolveStageKeyFiles("room_clinic_finish", FINISH_INPUT);
    const names = files.map((file) => path.basename(file));
    expect(names).toContain("compose.py");
    expect(names).toContain("floor-vinyl.jpg");
    expect(names).toContain("door-maple.jpg");
    expect(names).toContain("ceiling-tile-face.png");
    expect(files.some((file) => file.includes("lighting_design"))).toBe(false);
    // The only room_generate paths a finish key may carry are the shared
    // Infinigen patches (uniform schema); never a generate-stage script.
    for (const file of files.filter((entry) => entry.includes("room_generate"))) {
      expect(file.endsWith(".patch")).toBe(true);
    }
    expect(names).not.toContain("bake_shell_materials.py");
    expect(names).not.toContain("room-albedo-ao-bake.py");
  });

  it("lighting key covers the rig script and nothing from other stages", () => {
    const files = resolveStageKeyFiles("lighting_design", LIGHT_INPUT);
    const names = files.map((file) => path.basename(file));
    expect(names).toContain("lighting-rig.py");
    expect(files.some((file) => path.basename(file) === "compose.py")).toBe(false);
    for (const file of files.filter((entry) => entry.includes("room_generate"))) {
      expect(file.endsWith(".patch")).toBe(true);
    }
    expect(names).not.toContain("bake_shell_materials.py");
  });
});

describe("room-chain cache store and lookup", () => {
  it("round-trips artifacts and the stage result", () => {
    const root = makeTempRoot();
    const collected = collectStageKeyInputs("lighting_design", {
      input: { ...LIGHT_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;
    const rigSrc = path.join(root, "rig.json");
    const reportSrc = path.join(root, "report.json");
    writeFileSync(rigSrc, '{"rig":true}\n', "utf8");
    writeFileSync(reportSrc, '{"report":true}\n', "utf8");
    expect(lookupStageCache("lighting_design", collected.key, root)).toBe(null);

    storeStageCache(
      "lighting_design",
      collected.key,
      collected.inputs,
      { stationId: "lighting_design", blenderExit: 0 },
      { "rig.json": rigSrc, "report.json": reportSrc },
      root,
    );
    const entry = lookupStageCache("lighting_design", collected.key, root);
    expect(entry).not.toBe(null);
    if (entry === null) return;
    expect(readCachedResult(entry)).toEqual({ stationId: "lighting_design", blenderExit: 0 });

    const outDir = path.join(root, "out");
    mkdirSync(outDir, { recursive: true });
    restoreStageCache(entry, {
      "rig.json": path.join(outDir, "ward-chain.lighting-rig.json"),
      "report.json": path.join(outDir, "ward-chain.lighting-report.json"),
    });
    expect(readFileSync(path.join(outDir, "ward-chain.lighting-rig.json"), "utf8")).toBe(
      '{"rig":true}\n',
    );
  });

  it("never serves an incomplete entry and removes it", () => {
    const root = makeTempRoot();
    const collected = collectStageKeyInputs("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;
    // Simulate a killed run: key.json written, but no artifacts and no COMPLETE.
    const partial = path.join(root, ".openclinxr/cache/room-chain/room_generate", collected.key);
    mkdirSync(partial, { recursive: true });
    writeFileSync(path.join(partial, "key.json"), "{}\n", "utf8");
    expect(lookupStageCache("room_generate", collected.key, root)).toBe(null);
    expect(existsSync(partial)).toBe(false);
  });
});

describe("room-chain --no-cache flag", () => {
  it("defaults to false and parses the flag", () => {
    expect(parseWardChainArgs([]).noCache).toBe(false);
    expect(parseWardChainArgs(["--no-cache"]).noCache).toBe(true);
    expect(parseWardChainArgs(["--seed", "205", "--no-cache"]).noCache).toBe(true);
  });

  it("parses help before any chain work is requested", () => {
    expect(parseWardChainArgs(["--help"]).help).toBe(true);
    expect(parseWardChainArgs(["-h"]).help).toBe(true);
  });

  it("selects a recipe environment and rejects ids with no recipe", () => {
    const selected = parseWardChainArgs(["--environment", "pediatric_fever_urgent_care_bay_v1"]);
    expect(selected.environmentId).toBe("pediatric_fever_urgent_care_bay_v1");
    expect(selected.seed).toBe(34);
    expect(() => parseWardChainArgs(["--environment", "ed_bay_v1"])).toThrow(
      /Unknown environment ed_bay_v1; allowed ids: .*pediatric_fever_urgent_care_bay_v1/,
    );
  });
});

describe("room-chain recipe registry", () => {
  it("registers every shipped Infinigen room with its recorded deterministic seed", () => {
    expect(Object.keys(ROOM_CHAIN_RECIPES)).toHaveLength(14);
    expect(Object.fromEntries(Object.entries(ROOM_CHAIN_RECIPES).map(([id, recipe]) => [id, recipe.defaultSeed]))).toMatchObject({
      ed_exam_bay_v1: 22,
      pediatric_urgent_care_bay_v1: 13,
      primary_care_clinic_room_v1: 1,
      ed_stroke_bay_v1: 2,
      adult_ed_abdominal_bay_v1: 0,
      telehealth_home_visit_v1: 14,
      behavioral_health_private_room_v1: 16,
      oncology_consult_room_v1: 17,
      urgent_care_clinic_room_v1: 22,
      surgical_ward_room_v1: 25,
      ob_triage_room_v1: 27,
      inpatient_ward_room_v1: 205,
      stepdown_room_v1: 205,
      pediatric_fever_urgent_care_bay_v1: 34,
    });
  });

  it("keeps home and behavioral rooms out of the hospital finish profile", () => {
    const home = validateRoomChainRecipe(ROOM_CHAIN_RECIPES.telehealth_home_visit_v1);
    expect(home.finish?.floor.kind).toBe("wood-plank");
    expect(home.finish?.ceiling).toMatchObject({ kind: "painted", troffer: false });
    expect(home.finish?.door.kind).toBe("residential");
    expect(home.door.style).toBe("panel");
    expect(home.door.liteRect).toBeUndefined();
    const behavioral = validateRoomChainRecipe(ROOM_CHAIN_RECIPES.behavioral_health_private_room_v1);
    expect(behavioral.finish?.door).toMatchObject({ kind: "behavioral-solid", casing: false, lite: false, hinges: false });
    expect(behavioral.finish?.ceiling.kind).toBe("painted");
  });

  it("accepts the shipped ward recipe", () => {
    const ward = validateRoomChainRecipe(ROOM_CHAIN_RECIPES.inpatient_ward_room_v1, "inpatient_ward_room_v1");
    expect(ward.finish?.preserveShell).toBe(true);
    expect(ward.finish?.floor).toEqual({ kind: "vinyl-tile", moduleM: 0.6 });
    expect(ward.finish?.ceiling).toEqual({
      kind: "acoustic-tbar",
      troffer: true,
      tbarMm: 24,
      cornice: "wall-angle",
      corniceProfile: "flush",
      corniceMaterial: "tile",
      corniceWidthMm: 24,
      corniceColorSource: "wall",
    });
    expect(ROOM_CHAIN_RECIPES.stepdown_room_v1.finish?.ceiling).toEqual(ward.finish?.ceiling);
    expect(ward.door.transom).toBeUndefined();
    expect(ward.door.kickPlate).toBeUndefined();
    expect(ROOM_CHAIN_RECIPES.stepdown_room_v1.door.transom).toBe("infill");
    expect(ROOM_CHAIN_RECIPES.stepdown_room_v1.door.kickPlate).toBe(true);
  });

  it("fails closed with a named error on an unknown field", () => {
    expect(() => validateRoomChainRecipe({ ...ROOM_CHAIN_RECIPES.inpatient_ward_room_v1, typo: true }))
      .toThrow(RoomChainRecipeValidationError);
    expect(() => validateRoomChainRecipe({ ...ROOM_CHAIN_RECIPES.inpatient_ward_room_v1, typo: true }))
      .toThrow(/unknown field.*typo/);
  });

  it("validates optional ceiling cornice modes and preserves legacy omission", () => {
    const shipped = ROOM_CHAIN_RECIPES.inpatient_ward_room_v1;
    const legacy = {
      ...shipped,
      finish: shipped.finish && {
        ...shipped.finish,
        ceiling: { kind: "acoustic-tbar" as const, troffer: true, tbarMm: 24 },
      },
    };
    expect(validateRoomChainRecipe(legacy).finish?.ceiling.cornice).toBeUndefined();
    const invalid = {
      ...legacy,
      finish: legacy.finish && {
        ...legacy.finish,
        ceiling: { ...legacy.finish.ceiling, cornice: "dark-band" },
      },
    };
    expect(() => validateRoomChainRecipe(invalid)).toThrow(
      /ceiling\.cornice must be none or wall-angle/,
    );
    const variants = {
      ...shipped,
      finish: shipped.finish && {
        ...shipped.finish,
        ceiling: {
          ...shipped.finish.ceiling,
          corniceWidthMm: 15,
          corniceColorSource: "wall" as const,
          corniceProfile: "angle" as const,
        },
      },
    };
    expect(validateRoomChainRecipe(variants).finish?.ceiling).toMatchObject({
      cornice: "wall-angle",
      corniceWidthMm: 15,
      corniceColorSource: "wall",
      corniceProfile: "angle",
    });
    expect(() => validateRoomChainRecipe({
      ...variants,
      finish: variants.finish && {
        ...variants.finish,
        ceiling: { ...variants.finish.ceiling, corniceWidthMm: 0 },
      },
    })).toThrow(/corniceWidthMm must be > 0/);
    expect(() => validateRoomChainRecipe({
      ...variants,
      finish: variants.finish && {
        ...variants.finish,
        ceiling: { ...variants.finish.ceiling, corniceColorSource: "ceiling" },
      },
    })).toThrow(/corniceColorSource must be tbar or wall/);
    expect(() => validateRoomChainRecipe({
      ...variants,
      finish: variants.finish && {
        ...variants.finish,
        ceiling: { ...variants.finish.ceiling, corniceProfile: "stepped" },
      },
    })).toThrow(/corniceProfile must be angle or flush/);
    for (const corniceMaterial of ["tile", "tbar", "wall"] as const) {
      expect(validateRoomChainRecipe({ ...variants, finish: {
        ...variants.finish, ceiling: { ...variants.finish.ceiling, corniceMaterial },
      } }).finish?.ceiling.corniceMaterial).toBe(corniceMaterial);
    }
    expect(() => validateRoomChainRecipe({ ...variants, finish: {
      ...variants.finish, ceiling: { ...variants.finish.ceiling, corniceMaterial: "plastic" },
    } })).toThrow(/corniceMaterial must be tile, tbar or wall/);
  });
});

/**
 * Brown-band pin: a painted-ceiling finish deletes the shell cornice and the
 * shell ceiling plane after the occlusion bake, so the stage-1 bake must
 * exclude both as occluders. Acoustic-tbar rooms keep no excludes (identical
 * stage-1 keys, byte-identical GLBs).
 */
describe("painted-ceiling bakes exclude the finish-removed occluders", () => {
  it("returns both excludes for exactly the two painted-ceiling recipes", () => {
    const painted = Object.values(ROOM_CHAIN_RECIPES).filter((r) => r.finish?.ceiling?.kind === "painted");
    expect(painted.map((r) => r.environmentId).sort()).toEqual([
      "behavioral_health_private_room_v1",
      "telehealth_home_visit_v1",
    ]);
    for (const recipe of Object.values(ROOM_CHAIN_RECIPES)) {
      const expected = recipe.finish?.ceiling?.kind === "painted" ? { shellCornice: true, shellCeiling: true } : undefined;
      expect(paintedCeilingOcclusionExcludes(recipe.finish)).toEqual(expected);
    }
  });
});
