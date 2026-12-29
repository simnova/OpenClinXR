import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectStageKeyInputs,
  lookupStageCache,
  readCachedResult,
  restoreStageCache,
  scrubLightingKeyInput,
  storeStageCache,
} from "@room-building-lib/stage-cache";

/**
 * Room-chain stage cache unit tests, through the published
 * `@room-building-lib/stage-cache` interface (SP4B: the cache primitives are
 * published because room-building's room chain consumes them in
 * production). Pure: no Blender, no Infinigen install, no network. Filesystem
 * reads stay inside the repo (script sources) or a tmp dir; the Blender/Git
 * probes are bypassed via overrides.
 *
 * File coverage is read from `collectStageKeyInputs`' returned inputs
 * (`files` + `patches`) instead of the former internal
 * `resolveStageKeyFiles`, and key changes are observed on the returned
 * `key`, so `stageKeyDigest` / `canonicalJson` / `sha256Hex` stay
 * unpublished: canonicalisation is covered here by field-order stability
 * of the key itself.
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

const sha256Hex = (data: string): string => createHash("sha256").update(data).digest("hex");
const fakeFileSha256 = (absPath: string): string | null => sha256Hex(`fake-content:${absPath}`);

let tempRoot: string | null = null;

afterEach(() => {
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  tempRoot = null;
  delete process.env["OPENCLINXR_ROOM_REALISM"];
});

function makeTempRoot(): string {
  tempRoot = mkdtempSync(path.join(tmpdir(), "room-chain-cache-test-"));
  return tempRoot;
}

function collectOk(stage: "room_generate" | "room_clinic_finish" | "lighting_design", options: Parameters<typeof collectStageKeyInputs>[1]) {
  const collected = collectStageKeyInputs(stage, options);
  expect(collected.ok).toBe(true);
  if (!collected.ok) throw new Error("unreachable");
  return collected;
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

  it("carries every key input verbatim: schema, stage, params, upstream, env, probes, files", () => {
    delete process.env["OPENCLINXR_ROOM_REALISM"];
    const collected = collectOk("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(collected.inputs.schemaVersion).toBe("openclinxr.room-chain-stage-key.v1");
    expect(collected.inputs.stage).toBe("room_generate");
    expect(collected.inputs.params).toEqual(GEN_INPUT);
    expect(collected.inputs.workGlbSha256).toBe(null);
    expect(collected.inputs.upstreamKey).toBe(null);
    expect(collected.inputs.env).toEqual({ OPENCLINXR_ROOM_REALISM: "<unset>" });
    expect(collected.inputs.blenderVersion).toBe("Blender 5.1.1 (test)");
    expect(collected.inputs.infinigen.commit).toBe(PROBE_OVERRIDES.infinigenCommit);
    expect(collected.inputs.infinigen.decorateSha256).toBe(PROBE_OVERRIDES.infinigenDecorateSha256);
    expect(typeof collected.inputs.infinigen.source).toBe("string");
    expect(collected.inputs.files.length).toBeGreaterThan(0);
    expect(collected.inputs.patches.length).toBeGreaterThan(0);
    for (const patch of collected.inputs.patches) expect(patch.rel.endsWith(".patch")).toBe(true);
    for (const file of collected.inputs.files) expect(file.rel.endsWith(".patch")).toBe(false);
    expect(collected.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when a stage param changes", () => {
    const base = collectOk("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const seeded = collectOk("room_generate", {
      input: { ...GEN_INPUT, seed: 206 },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(base.key).not.toBe(seeded.key);
    expect(seeded.inputs.params).toMatchObject({ seed: 206 });
  });

  it("changes when a probed input changes: blender version, infinigen commit, decorate hash, patch bytes, env", () => {
    const base = collectOk("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const variants: Array<Parameters<typeof collectStageKeyInputs>[1]> = [
      { input: { ...GEN_INPUT }, overrides: { ...PROBE_OVERRIDES, blenderVersion: "Blender 9.9.9 (test)", fileSha256: fakeFileSha256 } },
      { input: { ...GEN_INPUT }, overrides: { ...PROBE_OVERRIDES, infinigenCommit: "0000000000000000000000000000000000000000", fileSha256: fakeFileSha256 } },
      { input: { ...GEN_INPUT }, overrides: { ...PROBE_OVERRIDES, infinigenDecorateSha256: "other-decorate-sha", fileSha256: fakeFileSha256 } },
      {
        input: { ...GEN_INPUT },
        overrides: {
          ...PROBE_OVERRIDES,
          fileSha256: (absPath: string) => (absPath.endsWith(".patch") ? sha256Hex("patch-changed") : fakeFileSha256(absPath)),
        },
      },
    ];
    for (const variant of variants) {
      const collected = collectOk("room_generate", variant);
      expect(collected.key).not.toBe(base.key);
    }
    process.env["OPENCLINXR_ROOM_REALISM"] = "1";
    const envved = collectOk("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(envved.inputs.env).toEqual({ OPENCLINXR_ROOM_REALISM: "1" });
    expect(envved.key).not.toBe(base.key);
  });

  it("changes when one script byte changes", () => {
    const base = collectOk("room_clinic_finish", {
      input: { ...FINISH_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const changed = collectOk("room_clinic_finish", {
      input: { ...FINISH_INPUT },
      overrides: {
        ...PROBE_OVERRIDES,
        fileSha256: (absPath: string) =>
          absPath.endsWith("compose.py") ? sha256Hex("one-byte-different") : fakeFileSha256(absPath),
      },
    });
    expect(base.key).not.toBe(changed.key);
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
    const first = collectOk("room_clinic_finish", {
      input: { ...FINISH_INPUT },
      upstreamKey: "bake-key-aaa",
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const second = collectOk("room_clinic_finish", {
      input: { ...FINISH_INPUT },
      upstreamKey: "bake-key-bbb",
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(first.inputs.upstreamKey).toBe("bake-key-aaa");
    expect(second.inputs.upstreamKey).toBe("bake-key-bbb");
    expect(first.key).not.toBe(second.key);
  });

  it("lighting key is outDir-independent: same GLB name, different dir, same key", () => {
    const root = makeTempRoot();
    const cold = { ...LIGHT_INPUT, roomGlbPath: path.join(root, "red-cold", "ward-chain.work.glb") };
    const warm = { ...LIGHT_INPUT, roomGlbPath: path.join(root, "red-warm", "ward-chain.work.glb") };
    const keyOf = (input: Record<string, unknown>): string => {
      const collected = collectOk("lighting_design", {
        input: scrubLightingKeyInput(input),
        upstreamKey: "finish-key",
        overrides: {
          ...PROBE_OVERRIDES,
          fileSha256: (absPath: string) =>
            absPath.endsWith("ward-chain.work.glb") ? sha256Hex("glb-bytes") : fakeFileSha256(absPath),
        },
        workGlbPath: path.join(root, "ward-chain.work.glb"),
      });
      expect(collected.inputs.params["roomGlbPath"]).toBe("ward-chain.work.glb");
      expect(collected.inputs.workGlbSha256).toBe(sha256Hex("glb-bytes"));
      return collected.key;
    };
    // Same basename but different byte content must still miss.
    const sameDir = collectOk("lighting_design", {
      input: scrubLightingKeyInput(cold),
      upstreamKey: "finish-key",
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
      workGlbPath: path.join(root, "ward-chain.work.glb"),
    });
    expect(keyOf(cold)).toBe(keyOf(warm));
    expect(keyOf(cold)).not.toBe(sameDir.key);
  });

  it("canonical JSON is field-order stable (same key for reordered fields)", () => {
    const reordered = {
      door: { heightM: 2.1, widthM: 0.95, style: "lite", hingeSide: "+x", wallOffsetM: 0.5, doorWall: "+y" },
      layoutVariant: "default",
      footprintMeters: { ceilingHeight: 2.42, depth: 7.77, width: 8.77 },
      seed: 205,
      infinigenPrompt: "inpatient ward room",
      environmentId: "inpatient_ward_room_v1",
    };
    const first = collectOk("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const second = collectOk("room_generate", {
      input: reordered,
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    expect(second.key).toBe(first.key);
  });
});

describe("room-chain stage file lists (from the collected key inputs, real files)", () => {
  function keyFiles(stage: "room_generate" | "room_clinic_finish" | "lighting_design", input: Record<string, unknown>): string[] {
    const collected = collectOk(stage, { input: { ...input }, overrides: { ...PROBE_OVERRIDES } });
    return [...collected.inputs.files, ...collected.inputs.patches].map((file) => file.rel);
  }

  it("generate key covers every bake script but never compose.py", () => {
    const files = keyFiles("room_generate", GEN_INPUT);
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
    const files = keyFiles("room_clinic_finish", FINISH_INPUT);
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
    const files = keyFiles("lighting_design", LIGHT_INPUT);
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
    const collected = collectOk("lighting_design", {
      input: { ...LIGHT_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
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
    // The stored key.json carries the collected inputs (digest + file list).
    const storedKey = JSON.parse(readFileSync(path.join(entry, "key.json"), "utf8")) as {
      digest: string;
      inputs: { files: Array<{ rel: string }>; stage: string };
    };
    expect(storedKey.digest).toBe(collected.key);
    expect(storedKey.inputs).toEqual(collected.inputs);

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
    const collected = collectOk("room_generate", {
      input: { ...GEN_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    // Simulate a killed run: key.json written, but no artifacts and no COMPLETE.
    const partial = path.join(root, ".openclinxr/cache/room-chain/room_generate", collected.key);
    mkdirSync(partial, { recursive: true });
    writeFileSync(path.join(partial, "key.json"), "{}\n", "utf8");
    expect(lookupStageCache("room_generate", collected.key, root)).toBe(null);
    expect(existsSync(partial)).toBe(false);
  });

  it("never serves an entry with a missing artifact or a mismatched digest, and removes it", () => {
    const root = makeTempRoot();
    const collected = collectOk("lighting_design", {
      input: { ...LIGHT_INPUT },
      overrides: { ...PROBE_OVERRIDES, fileSha256: fakeFileSha256 },
    });
    const rigSrc = path.join(root, "rig.json");
    const reportSrc = path.join(root, "report.json");
    writeFileSync(rigSrc, "{}\n", "utf8");
    writeFileSync(reportSrc, "{}\n", "utf8");
    const store = (): string => {
      storeStageCache(
        "lighting_design",
        collected.key,
        collected.inputs,
        { stationId: "lighting_design", blenderExit: 0 },
        { "rig.json": rigSrc, "report.json": reportSrc },
        root,
      );
      const entry = lookupStageCache("lighting_design", collected.key, root);
      if (entry === null) throw new Error("stored entry must be servable");
      return entry;
    };

    const entry = store();
    rmSync(path.join(entry, "rig.json"));
    expect(lookupStageCache("lighting_design", collected.key, root)).toBe(null);
    expect(existsSync(entry)).toBe(false);

    const entry2 = store();
    const keyJsonPath = path.join(entry2, "key.json");
    const stored = JSON.parse(readFileSync(keyJsonPath, "utf8")) as { digest: string };
    writeFileSync(keyJsonPath, `${JSON.stringify({ ...stored, digest: "bogus-digest" })}\n`, "utf8");
    expect(lookupStageCache("lighting_design", collected.key, root)).toBe(null);
    expect(existsSync(entry2)).toBe(false);
  });
});
