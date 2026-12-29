import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ROOM_CHAIN_RECIPES, occlusionExcludesParam, runRoomChain } from "@openclinxr/room-building/room-chain";
import { validateRoomFinishFeatures } from "@openclinxr/room-finish";

/**
 * Room-chain recipe registry, cornice/finish validation and CLI parsing,
 * through the published interfaces (SP4B). The stage-cache primitives moved
 * to `@room-building-lib/stage-cache` with their own test file; what remains
 * here is exercised through `@openclinxr/room-building/room-chain`,
 * `@openclinxr/room-finish`'s `validateRoomFinishFeatures`, and the real
 * `cli.ts` as a child process. Accepted chain inputs are driven with a
 * recording fake Blender plus an isolated empty HOME, so the chain fails
 * at the Infinigen venv check immediately after asking Blender for its
 * version — no real room chain, Blender stage or Infinigen generate ever
 * runs, and "Blender was asked" is the acceptance signal.
 */

function findRepoRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error("repo root not found");
}

const REPO_ROOT = findRepoRoot();
const TSX_CLI = path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs");
const CHAIN_CLI = path.join(REPO_ROOT, "packages/openclinxr/room-building/src/room_chain/cli.ts");

function makeFakeBlender(work: string): { fake: string; record: string } {
  const record = path.join(work, "blender-calls.txt");
  rmSync(record, { force: true });
  const fake = path.join(work, "fake-blender.cjs");
  writeFileSync(
    fake,
    `#!/usr/bin/env node\nrequire("node:fs").appendFileSync(${JSON.stringify(record)}, process.argv.slice(2).join(" ") + "\\n");\nprocess.exit(1);\n`,
    "utf8",
  );
  chmodSync(fake, 0o755);
  return { fake, record };
}

/**
 * Run the chain (or its CLI child) with Blender/HOME isolated so an accepted
 * input gets no further than the stage-1 cache probe and the missing-venv
 * refusal. Restores every env var it touched.
 */
async function runChainIsolated(
  work: string,
  run: () => Promise<unknown>,
): Promise<{ error: unknown; calls: string | null }> {
  const { fake, record } = makeFakeBlender(work);
  const home = mkdtempSync(path.join(tmpdir(), "sp4b-chain-home-"));
  const saved = {
    HOME: process.env["HOME"],
    BLENDER: process.env["BLENDER"],
    INFINIGEN_SOURCE: process.env["INFINIGEN_SOURCE"],
  };
  process.env["HOME"] = home;
  process.env["BLENDER"] = fake;
  process.env["INFINIGEN_SOURCE"] = home;
  let error: unknown = null;
  try {
    await run();
  } catch (err) {
    error = err;
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  }
  return { error, calls: existsSync(record) ? readFileSync(record, "utf8") : null };
}

function runCliIsolated(work: string, args: readonly string[]): { status: number | null; stdout: string; stderr: string; calls: string | null } {
  const { fake, record } = makeFakeBlender(work);
  const home = mkdtempSync(path.join(tmpdir(), "sp4b-cli-home-"));
  try {
    const result = spawnSync(process.execPath, [TSX_CLI, CHAIN_CLI, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        HOME: home,
        BLENDER: fake,
        INFINIGEN_SOURCE: home,
      },
    });
    return {
      status: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      calls: existsSync(record) ? readFileSync(record, "utf8") : null,
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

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
    const home = ROOM_CHAIN_RECIPES.telehealth_home_visit_v1;
    expect(home.finish?.floor.kind).toBe("wood-plank");
    expect(home.finish?.ceiling).toMatchObject({ kind: "painted", troffer: false });
    expect(home.finish?.door.kind).toBe("residential");
    expect(home.door.style).toBe("panel");
    expect(home.door as Record<string, unknown>).not.toHaveProperty("liteRect");
    const behavioral = ROOM_CHAIN_RECIPES.behavioral_health_private_room_v1;
    expect(behavioral.finish?.door).toMatchObject({ kind: "behavioral-solid", casing: false, lite: false, hinges: false });
    expect(behavioral.finish?.ceiling.kind).toBe("painted");
  });

  it("accepts the shipped ward recipe", () => {
    const ward = ROOM_CHAIN_RECIPES.inpatient_ward_room_v1;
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
    expect(ward.door as Record<string, unknown>).not.toHaveProperty("transom");
    expect(ward.door as Record<string, unknown>).not.toHaveProperty("kickPlate");
    expect(ROOM_CHAIN_RECIPES.stepdown_room_v1.door.transom).toBe("infill");
    expect(ROOM_CHAIN_RECIPES.stepdown_room_v1.door.kickPlate).toBe(true);
  });

  it("fails closed with a named error on an unknown field (finish level, through the published validator and chain)", async () => {
    const shipped = ROOM_CHAIN_RECIPES.inpatient_ward_room_v1;
    const finish = shipped.finish;
    if (finish === undefined) throw new Error("ward recipe must carry a finish");
    expect(() => validateRoomFinishFeatures({ ...finish, typo: true })).toThrow(/unknown field.*typo/);
    const work = mkdtempSync(path.join(tmpdir(), "sp4b-unknown-field-"));
    try {
      const { error, calls } = await runChainIsolated(work, () =>
        runRoomChain({
          environmentId: "inpatient_ward_room_v1",
          outDir: path.join(work, "out"),
          finishOverride: { ...finish, typo: true } as never,
        }),
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/unknown field.*typo/);
      // Refused before any stage runs: Blender was never asked.
      expect(calls).toBe(null);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("validates optional ceiling cornice modes and preserves legacy omission", async () => {
    const shipped = ROOM_CHAIN_RECIPES.inpatient_ward_room_v1;
    const finish = shipped.finish;
    if (finish === undefined) throw new Error("ward recipe must carry a finish");
    const legacyCeiling = { kind: "acoustic-tbar" as const, troffer: true, tbarMm: 24 };
    const legacy = validateRoomFinishFeatures({ ...finish, ceiling: legacyCeiling });
    expect(legacy.ceiling).toEqual({ kind: "acoustic-tbar", troffer: true, tbarMm: 24 });
    expect(legacy.ceiling.cornice).toBeUndefined();

    const variantCeiling = {
      kind: "acoustic-tbar" as const,
      troffer: true,
      tbarMm: 24,
      cornice: "wall-angle" as const,
      corniceWidthMm: 15,
      corniceColorSource: "wall" as const,
      corniceProfile: "angle" as const,
      corniceMaterial: "tile" as const,
    };
    expect(validateRoomFinishFeatures({ ...finish, ceiling: variantCeiling }).ceiling).toEqual(variantCeiling);
    for (const corniceMaterial of ["tile", "tbar", "wall"] as const) {
      expect(
        validateRoomFinishFeatures({ ...finish, ceiling: { ...variantCeiling, corniceMaterial } }).ceiling.corniceMaterial,
      ).toBe(corniceMaterial);
    }

    expect(() => validateRoomFinishFeatures({ ...finish, ceiling: { ...legacyCeiling, cornice: "dark-band" } })).toThrow(
      /ceiling\.cornice must be none or wall-angle/,
    );
    expect(() => validateRoomFinishFeatures({ ...finish, ceiling: { ...variantCeiling, corniceWidthMm: 0 } })).toThrow(
      /corniceWidthMm must be > 0/,
    );
    expect(() => validateRoomFinishFeatures({ ...finish, ceiling: { ...variantCeiling, corniceColorSource: "ceiling" } })).toThrow(
      /corniceColorSource must be tbar or wall/,
    );
    expect(() => validateRoomFinishFeatures({ ...finish, ceiling: { ...variantCeiling, corniceProfile: "stepped" } })).toThrow(
      /corniceProfile must be angle or flush/,
    );
    expect(() => validateRoomFinishFeatures({ ...finish, ceiling: { ...variantCeiling, corniceMaterial: "plastic" } })).toThrow(
      /corniceMaterial must be tile, tbar or wall/,
    );

    // Through the published chain with a recording fake Blender: the legacy
    // (cornice-less) finish is accepted — Blender is asked for its version
    // during the stage-1 cache probe, then the isolated chain stops at the
    // missing Infinigen venv. The invalid width is refused before that.
    // (The recipe-root unknown-field case of the pre-move test cannot be
    // driven this way: recipes enter only from the registry, which
    // validates each shipped recipe at import; the finish-level unknown
    // field above is the reachable equivalent.)
    const acceptedWork = mkdtempSync(path.join(tmpdir(), "sp4b-cornice-accepted-"));
    try {
      const accepted = await runChainIsolated(acceptedWork, () =>
        runRoomChain({
          environmentId: "inpatient_ward_room_v1",
          outDir: path.join(acceptedWork, "out"),
          finishOverride: { ...finish, ceiling: legacyCeiling },
        }),
      );
      expect(accepted.error).toBeInstanceOf(Error);
      expect((accepted.error as Error).message).toMatch(/infinigen venv python missing/);
      expect(accepted.calls).toContain("--version");
    } finally {
      rmSync(acceptedWork, { recursive: true, force: true });
    }
    const refusedWork = mkdtempSync(path.join(tmpdir(), "sp4b-cornice-refused-"));
    try {
      const refused = await runChainIsolated(refusedWork, () =>
        runRoomChain({
          environmentId: "inpatient_ward_room_v1",
          outDir: path.join(refusedWork, "out"),
          finishOverride: { ...finish, ceiling: { ...variantCeiling, corniceWidthMm: 0 } } as never,
        }),
      );
      expect(refused.error).toBeInstanceOf(Error);
      expect((refused.error as Error).message).toMatch(/corniceWidthMm must be > 0/);
      expect(refused.calls).toBe(null);
    } finally {
      rmSync(refusedWork, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("room-chain CLI (real cli.ts child process)", () => {
  it("defaults to cache on and parses --no-cache", () => {
    const work = mkdtempSync(path.join(tmpdir(), "sp4b-cli-nocache-"));
    try {
      const cached = runCliIsolated(work, ["--out-dir", path.join(work, "out-a")]);
      expect(cached.stdout).toContain("[ward-chain] stage 1 room_generate seed=205");
      expect(cached.stdout).not.toContain("[ward-chain] --no-cache");
      expect(cached.status).not.toBe(0);
      expect(cached.stderr).toMatch(/infinigen venv python missing/);
      expect(cached.calls).toContain("--version");

      const uncached = runCliIsolated(work, ["--no-cache", "--out-dir", path.join(work, "out-b")]);
      expect(uncached.stdout).toContain("[ward-chain] --no-cache: every stage runs for real");
      expect(uncached.stdout).toContain("[ward-chain] stage 1 room_generate seed=205");
      expect(uncached.status).not.toBe(0);
      expect(uncached.calls).toContain("--version");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);

  it("parses help before any chain work is requested", () => {
    for (const flag of ["--help", "-h"]) {
      const work = mkdtempSync(path.join(tmpdir(), "sp4b-cli-help-"));
      try {
        const result = runCliIsolated(work, [flag]);
        expect(result.status, flag).toBe(0);
        expect(result.stdout).toContain("Usage: ward-finish-chain-cli.ts [options]");
        expect(result.stdout).toContain("--no-cache");
        expect(result.stdout).toContain(".openclinxr/evidence/ward-finish-chain");
        expect(result.stdout).toContain("3600000");
        expect(result.calls).toBe(null);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }
  }, 120_000);

  it("rejects a bad flag value before any Blender starts", () => {
    const work = mkdtempSync(path.join(tmpdir(), "sp4b-cli-badflag-"));
    try {
      const badSeed = runCliIsolated(work, ["--seed", "not-a-number", "--out-dir", path.join(work, "out")]);
      expect(badSeed.status).not.toBe(0);
      expect(badSeed.stderr).toMatch(/--seed must be a finite number/);
      expect(badSeed.calls).toBe(null);

      const badTimeout = runCliIsolated(work, ["--pass-timeout-ms", "0", "--out-dir", path.join(work, "out")]);
      expect(badTimeout.status).not.toBe(0);
      expect(badTimeout.stderr).toMatch(/--pass-timeout-ms must be a positive number/);
      expect(badTimeout.calls).toBe(null);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);

  it("selects a recipe environment and rejects ids with no recipe", () => {
    const work = mkdtempSync(path.join(tmpdir(), "sp4b-cli-env-"));
    try {
      const selected = runCliIsolated(work, [
        "--environment",
        "pediatric_fever_urgent_care_bay_v1",
        "--out-dir",
        path.join(work, "out"),
      ]);
      expect(selected.stdout).toContain("[ward-chain] stage 1 room_generate seed=34");
      expect(selected.status).not.toBe(0);
      expect(selected.stderr).toMatch(/infinigen venv python missing/);
      expect(selected.calls).toContain("--version");

      const unknown = runCliIsolated(work, ["--environment", "ed_bay_v1", "--out-dir", path.join(work, "out2")]);
      expect(unknown.status).not.toBe(0);
      expect(unknown.stderr).toMatch(/Unknown environment ed_bay_v1; allowed ids: .*pediatric_fever_urgent_care_bay_v1/);
      expect(unknown.calls).toBe(null);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);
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
      const expected =
        recipe.finish?.ceiling?.kind === "painted"
          ? { occlusionExcludes: { shellCornice: true, shellCeiling: true } }
          : {};
      expect(occlusionExcludesParam(recipe.finish)).toEqual(expected);
    }
  });
});
