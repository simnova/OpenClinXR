import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { planRoomClinicFinish, runRoomClinicFinish } from "@openclinxr/room-finish";

/**
 * OBSERVABLE: room_clinic_finish emits a deterministic recipe (room + preset
 * -> same palette) and cites the compose.py Blender stage.
 *
 * Through the published `@openclinxr/room-finish` interface (SP4B):
 * `planRoomClinicFinish` returns the recipe in its plan, so recipe, palette,
 * schema-version and preset behaviour is read from that plan;
 * `designRoomFinishRecipe` stays unpublished (its only outside-package
 * caller is this package's own runner, which writes the same recipe to
 * `--recipe-json` — case (6) reads that file through a recording fake
 * Blender). No real Blender in this test.
 */

const SRC = dirname(fileURLToPath(import.meta.url));

function validInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { environmentId: "ed_exam_bay_v1", preset: "peds_calm", seed: 7, ...overrides };
}

type RecipeForTest = {
  schemaVersion: string;
  environmentId: string;
  preset: string;
  palette: { wallAlbedo: number[]; trimAlbedo: number[]; accentAlbedo: number[]; roughness: number; signageAnchors: string[] };
  modules: Array<{ module: string; version: string }>;
  options: { crashRail: boolean };
  finish?: { floor: unknown; cove: unknown; ceiling: unknown };
  finishPassLlm: boolean;
};

function recipeFromPlan(input: Record<string, unknown>): RecipeForTest {
  const planned = planRoomClinicFinish(input);
  expect(planned.issues, JSON.stringify(planned.issues)).toBeUndefined();
  if (planned.issues !== undefined) throw new Error("unreachable");
  return planned.plan["recipe"] as unknown as RecipeForTest;
}

function makeFakeBlender(work: string): { fake: string; record: string } {
  const record = join(work, "blender-calls.txt");
  const fake = join(work, "fake-blender.cjs");
  writeFileSync(
    fake,
    `#!/usr/bin/env node\nrequire("node:fs").appendFileSync(${JSON.stringify(record)}, process.argv.slice(2).join(" ") + "\\n");\nprocess.exit(1);\n`,
    "utf8",
  );
  chmodSync(fake, 0o755);
  return { fake, record };
}

describe("the room clinic finish station composes a deterministic finish", () => {
  it("(1) plan() passes room, preset, palette through and cites compose.py", () => {
    const planned = planRoomClinicFinish(validInput());
    expect(planned.issues !== undefined).toBe(false);
    if (planned.issues !== undefined) return;
    expect(planned.plan["mode"]).toBe("dry-run");
    expect(planned.plan["stationId"]).toBe("room_clinic_finish");
    expect(planned.plan["preset"]).toBe("peds_calm");
    expect(planned.plan["environmentId"]).toBe("ed_exam_bay_v1");
    expect(String(planned.plan["stageScriptRel"])).toBe(
      "packages/openclinxr/room-finish/src/room_clinic_finish/compose.py",
    );
    const recipe = planned.plan["recipe"] as Record<string, unknown>;
    expect(recipe["finishPassLlm"]).toBe(false);
    expect(recipe["schemaVersion"]).toBe("openclinxr.room-clinic-finish.v1");
    expect(Array.isArray(planned.plan["signageAnchors"])).toBe(true);
  });

  it("(2) same input twice -> identical recipe (no LLM)", () => {
    const recipeA = recipeFromPlan(validInput());
    const recipeB = recipeFromPlan(validInput());
    expect(recipeB).toEqual(recipeA);
  });

  it("(3) presets differ in palette and anchors", () => {
    const calm = recipeFromPlan(validInput({ preset: "peds_calm" }));
    const evening = recipeFromPlan(validInput({ preset: "evening_calm" }));
    expect(evening.palette.wallAlbedo).not.toEqual(calm.palette.wallAlbedo);
    expect(evening.palette.signageAnchors.length).toBeLessThanOrEqual(calm.palette.signageAnchors.length);
    // Preset membership, through the plan: every golden preset is accepted
    // and echoes its own name (the ROOM_FINISH_PRESETS constant stays
    // unpublished; no outside-package consumer needs it).
    for (const preset of ["peds_calm", "clinic_day", "evening_calm", "ward_photo"]) {
      expect(recipeFromPlan(validInput({ preset })).preset).toBe(preset);
    }
  });

  it("(4) plan() refuses unknown room, unknown preset, and missing fields", () => {
    const badRoom = planRoomClinicFinish(validInput({ environmentId: "icu_penthouse_v9" }));
    expect(badRoom.issues !== undefined).toBe(true);
    const badPreset = planRoomClinicFinish(validInput({ preset: "midnight_horror" }));
    expect(badPreset.issues !== undefined).toBe(true);
    if (!(badPreset.issues !== undefined)) return;
    expect(badPreset.issues.map((issue) => issue.message).join("; ")).toMatch(/unknown preset/);
    const { preset: _drop, ...noPreset } = validInput();
    expect(planRoomClinicFinish(noPreset).issues !== undefined).toBe(true);
  });

  it("(5) compose.py validates the recipe schema and emits finish geometry", () => {
    const composeSrc = readFileSync(join(SRC, "compose.py"), "utf8");
    expect(composeSrc).toContain("--recipe-json");
    expect(composeSrc).toContain("--report");
    expect(composeSrc).toContain("RECIPE_SCHEMA_VERSION");
    expect(composeSrc).toContain("openclinxr.room-clinic-finish.v1");
    expect(composeSrc).toContain("movedGeometry");
    expect(composeSrc).toContain("openclinxr_signage_");
    const runSrc = readFileSync(join(SRC, "run.ts"), "utf8");
    expect(runSrc).toContain("packages/openclinxr/room-finish/src/room_clinic_finish/compose.py");
    expect(runSrc).toContain("spawnBlenderProcess");
  });

  it("(6) run() refuses invalid input before spawning Blender, and writes the planned recipe when valid", async () => {
    const work = mkdtempSync(join(tmpdir(), "clinic-finish-run-"));
    try {
      const { fake, record } = makeFakeBlender(work);
      const workGlb = join(work, "work.glb");
      writeFileSync(workGlb, "fixture", "utf8");
      const recipeJsonOut = join(work, "recipe.json");
      const report = join(work, "report.json");
      await expect(
        runRoomClinicFinish(validInput({ preset: "nope" }), { blender: fake, workGlb, recipeJsonOut, report }),
      ).rejects.toThrow(/unknown preset/);
      expect(existsSync(record)).toBe(false);
      expect(existsSync(recipeJsonOut)).toBe(false);

      // Valid input: the runner writes the recipe JSON, then spawns the
      // (fake) Blender once against compose.py with --input/--output.
      const result = await runRoomClinicFinish(validInput(), { blender: fake, workGlb, recipeJsonOut, report });
      expect(result["blenderExit"]).not.toBe(0);
      const calls = readFileSync(record, "utf8");
      expect(calls).toContain("compose.py");
      expect(calls).toContain("--input");
      expect(calls).toContain("--recipe-json");
      const written = JSON.parse(readFileSync(recipeJsonOut, "utf8")) as RecipeForTest;
      expect(written).toEqual(recipeFromPlan(validInput()));
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("(7) geometry stage wired: recipe, plan, and compose cover geometry", () => {
    const recipe = recipeFromPlan(validInput());
    expect(recipe.modules.map((entry) => entry.module)).toContain("geometry");
    expect(recipe.modules.find((entry) => entry.module === "geometry")?.version).toBe("clinic-finish-geometry-v1");
    const planned = planRoomClinicFinish(validInput());
    expect(planned.issues !== undefined).toBe(false);
    if (planned.issues !== undefined) return;
    expect((planned.plan["modules"] as string[])).toContain("geometry");
    expect((planned.plan["moduleScripts"] as string[]).some((entry) => entry.endsWith("geometry.py"))).toBe(true);
    const composeSrc = readFileSync(join(SRC, "compose.py"), "utf8");
    expect(composeSrc).toContain("clinic-finish-geometry-v1");
  });

  it("(8) ward preset + room resolve, and floor/kept-leaf photo-textures are wired with bytes on disk", () => {
    const ward = recipeFromPlan(validInput({ environmentId: "inpatient_ward_room_v1", preset: "ward_photo" }));
    expect(ward.environmentId).toBe("inpatient_ward_room_v1");
    expect(ward.preset).toBe("ward_photo");
    expect(ward.palette.wallAlbedo).toEqual([0.72, 0.74, 0.72]);
    const composeSrc = readFileSync(join(SRC, "compose.py"), "utf8");
    expect(composeSrc).toContain("_photo_object_material");
    expect(composeSrc).toContain("_texture_kept_door_leaf");
    expect(composeSrc).toContain("floor-vinyl.jpg");
    expect(composeSrc).toContain("door-maple.jpg");
    expect(composeSrc).toContain("openclinxr_finish_floor_photo");
    expect(composeSrc).toContain("openclinxr_finish_door_photo");
    expect(existsSync(join(SRC, "textures", "floor-vinyl.jpg"))).toBe(true);
    expect(existsSync(join(SRC, "textures", "door-maple.jpg"))).toBe(true);
    expect(existsSync(join(SRC, "textures", "ceiling-tile-face.png"))).toBe(true);
  });

  it("(8b) finish features preserve the shell bake and wire full PBR on tile + leaf", () => {
    const composeSrc = readFileSync(join(SRC, "compose.py"), "utf8");
    expect(composeSrc).not.toContain('recipe.get("preset") == "ward_photo"');
    expect(composeSrc).toContain('finish.get("preserveShell", False)');
    expect(composeSrc).toContain("preserve_shell");
    expect(composeSrc).toContain("emit_floor");
    // Ceiling tile face: procedural albedo plus derived normal/roughness via
    // the shell-bake Normal-Map pattern (files exist on disk).
    expect(composeSrc).toContain("CEILING_NORMAL_FILE");
    expect(composeSrc).toContain("CEILING_ROUGHNESS_FILE");
    expect(composeSrc).toContain("ShaderNodeNormalMap");
    expect(existsSync(join(SRC, "textures", "ceiling-tile-face-derived-normal.png"))).toBe(true);
    expect(existsSync(join(SRC, "textures", "ceiling-tile-face-derived-roughness.png"))).toBe(true);
    // Door leaf: leaf-aspect crop plus edge-clamped derived maps (files exist).
    expect(composeSrc).toContain("DOOR_LEAF_FILE");
    expect(composeSrc).toContain("door-maple-leaf.jpg");
    expect(composeSrc).toContain("DOOR_NORMAL_FILE");
    expect(composeSrc).toContain("DOOR_ROUGHNESS_FILE");
    expect(existsSync(join(SRC, "textures", "door-maple-leaf.jpg"))).toBe(true);
    expect(existsSync(join(SRC, "textures", "door-maple-normal.png"))).toBe(true);
    expect(existsSync(join(SRC, "textures", "door-maple-roughness.png"))).toBe(true);
    const texturePipeline = readFileSync(join(SRC, "textures", "make_imagine_textures_tileable.py"), "utf8");
    // Corrected pose-04 boxes are on the orange maple leaf; the former
    // 0.6 desaturation was calibrated against a wall crop.
    expect(texturePipeline).toContain("DOOR_DESAT = 0.0");
    expect(texturePipeline).toContain("LEAF_CONTRAST = 1.5");
  });

  it("(8c) validates the complete ward feature block and fails closed on an unknown field", () => {
    const finish = {
      preserveShell: true,
      floor: { kind: "vinyl-tile", moduleM: 0.6 },
      cove: { kind: "cove", heightM: 0.1 },
      door: { kind: "hospital", photoPbr: true, casing: true, lite: true, lever: true, hinges: true },
      ceiling: { kind: "acoustic-tbar", troffer: true, tbarMm: 24 },
      wallMatteRoughness: 0.85,
      neutralTints: { casingRgb: [0.79, 0.81, 0.83], coveRgb: [0.313, 0.323, 0.352] },
    };
    const valid = planRoomClinicFinish(validInput({ finish }));
    expect(valid.issues).toBeUndefined();
    if (valid.issues !== undefined) return;
    expect((valid.plan["recipe"] as { finish: { floor: unknown } }).finish.floor)
      .toEqual({ kind: "vinyl-tile", moduleM: 0.6 });
    const invalid = planRoomClinicFinish(validInput({ finish: { ...finish, surprise: true } }));
    expect(invalid.issues?.map((issue) => issue.message).join("; "))
      .toMatch(/RoomFinishFeatureValidationError:.*unknown field.*surprise/);
    // Defaults for the two optional kinds, and the numeric ranges.
    const noKinds = recipeFromPlan(validInput({
      finish: { ...finish, cove: { heightM: 0.1 }, ceiling: { troffer: true, tbarMm: 24 } },
    }));
    expect(noKinds.finish?.cove).toEqual({ kind: "cove", heightM: 0.1 });
    expect(noKinds.finish?.ceiling).toEqual({ kind: "acoustic-tbar", troffer: true, tbarMm: 24 });
    const refused = (bad: unknown): string =>
      planRoomClinicFinish(validInput({ finish: bad })).issues?.map((issue) => issue.message).join("; ") ?? "";
    expect(refused({ ...finish, floor: { kind: "vinyl-tile", moduleM: 0 } })).toMatch(/floor\.moduleM must be > 0/);
    expect(refused({ ...finish, wallMatteRoughness: 2 })).toMatch(/wallMatteRoughness must be > 0 and <= 1/);
    expect(refused({ ...finish, neutralTints: { casingRgb: [1.2, 0.5, 0.5], coveRgb: [0.3, 0.3, 0.3] } }))
      .toMatch(/casingRgb must be three finite channels/);
    expect(refused({ ...finish, ceiling: { kind: "painted", troffer: true, tbarMm: 24 } }))
      .toMatch(/ceiling\.troffer must be false for a painted ceiling/);
  });

  it("(8d) preserves the legacy no-finish recipe contract", () => {
    const legacy = recipeFromPlan(validInput({ preset: "clinic_day" }));
    expect(legacy).not.toHaveProperty("finish");
    expect(legacy.options).toEqual({ crashRail: false });
    expect(legacy.palette).toEqual({
      wallAlbedo: [0.9, 0.9, 0.88], trimAlbedo: [0.96, 0.96, 0.94],
      accentAlbedo: [0.25, 0.5, 0.68], roughness: 0.8,
      signageAnchors: ["door_header", "exam_table_foot"],
    });
  });

  it("(9) S5 finish rework: corridor props deleted, crash rail off by default, no fixed ceiling height", () => {
    const composeSrc = readFileSync(join(SRC, "compose.py"), "utf8");
    // Deleted emissions: exam table, exit sign, hand-built door kit, old
    // ceiling field name. (S6 rebuilds the ceiling properly: the tile field
    // is openclinxr_ceiling_tiles and the T-bar grid is real openclinxr_tbar_*
    // strip geometry -- see the ceiling-grid-and-flat-troffer test.)
    for (const gone of [
      "openclinxr_exam_table",
      "openclinxr_exam_base",
      "openclinxr_exam_cushion",
      "openclinxr_exam_backrest",
      "openclinxr_exit_sign",
      "openclinxr_door_jamb",
      "openclinxr_door_header",
      "openclinxr_door_slab",
      "openclinxr_door_panel_",
      "openclinxr_door_lever",
      "openclinxr_ceiling_field",
      "2.744",
    ]) {
      expect(composeSrc).not.toContain(gone);
    }
    // Crash rail gated behind options.crashRail, default off.
    expect(composeSrc).toContain("openclinxr_crash_rail");
    expect(composeSrc).toContain("crash_rail_enabled");
    // The selected step-down reference has a kick plate. Its replacement is
    // recipe-gated rather than part of the deleted hand-built door kit.
    expect(composeSrc).toContain("openclinxr_door_kick_plate");
    expect(composeSrc).toContain('door_opt.get("kickPlate", False)');
    const defaultRecipe = recipeFromPlan(validInput());
    expect(defaultRecipe.options).toEqual({ crashRail: false });
    const railed = recipeFromPlan(validInput({ crashRail: true }));
    expect(railed.options).toEqual({ crashRail: true });
    // Ceiling fragment derives the T-bar height from measured bounds, no fixed constant.
    const ceilingSrc = readFileSync(join(SRC, "ceiling.py"), "utf8");
    expect(ceilingSrc).not.toContain("2.744");
    expect(ceilingSrc).toContain("ceiling_tbar_z");
    // The kept Infinigen leaf/casing/skirting survive the strip into the room prefix.
    const stripSrc = readFileSync(join(SRC, "..", "..", "..", "room-shell", "src", "room_generate", "infinigen_generate", "strip_room_shell_placeholders.py"), "utf8");
    for (const want of ["door_leaf", "door_casing", "skirting_floor", "skirting_ceiling", "DoorCasingFactory", "skirtingboard_"]) {
      expect(stripSrc).toContain(want);
    }
  });
});

// NOT TESTED: live Blender compose.py execution (see the imports-its-input-glb
// and ceiling-grid tests); palette appearance in Model Vetting;
// ui-xr runtime consumption; Quest; clinical validity.
