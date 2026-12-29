import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { clampParam } from "@factory-stations-lib/hair-editor-plan";
import { PRODUCTION_STATION_IDS, stationRunners } from "@openclinxr/factory-stations";
import { factoryStationSchemas } from "@openclinxr/factory-station-core/catalog";

/**
 * OBSERVABLE: hair has only the MakeClothes .mhclo fit path plus painted scalp.
 * This station is the Hair Editor alternative; the mhclo path stays default.
 */

const VALID = {
  actorId: "actor_a",
  family: "bob",
  hairAsset: "UNRESOLVED",
  targetReadJson: '{"length_class":"jaw","curl_class":"wave","color_name":"dark_brown","volume_class":"natural","density_class":"normal"}',
  round: 0,
};

describe("the hair editor station is an alternative to mhclo", () => {
  it("(1) hair_editor is registered with its runner", () => {
    expect(PRODUCTION_STATION_IDS).toContain("hair_editor");
    expect(stationRunners.hair_editor.stationId).toBe("hair_editor");
  });

  it("(2) catalog accepts VALID and rejects an unknown key", () => {
    expect(factoryStationSchemas.hair_editor["~standard"].validate(VALID)).toEqual({ value: VALID });
    const bad = factoryStationSchemas.hair_editor["~standard"].validate({ ...VALID, bogus: 1 });
    expect(bad.issues).toBeDefined();
  });

  it("(3) clamps hit the spec bounds", () => {
    expect(clampParam("length", 99, "short")).toBe(10);
    expect(clampParam("length", -1, "short")).toBe(0);
    expect(clampParam("thickness", 1, "short")).toBe(0.003);
  });

  it("(4) parting is not a slider", () => {
    const result = clampParam("parting", 0.5, "short");
    expect(result).toEqual(expect.objectContaining({ error: expect.any(String) }));
  });

  it("(5) propose maps shoulder and coil into range", () => {
    const shoulder = stationRunners.hair_editor.plan({
      ...VALID,
      targetReadJson: JSON.stringify({ length_class: "shoulder" }),
    });
    expect(shoulder.issues).toBeUndefined();
    if (shoulder.issues !== undefined) return;
    const shoulderParams = shoulder.plan["params"] as Record<string, number>;
    expect(shoulderParams["length"]).toBeGreaterThanOrEqual(2.5);
    expect(shoulderParams["length"]).toBeLessThanOrEqual(4.5);
    const coil = stationRunners.hair_editor.plan({
      ...VALID,
      targetReadJson: JSON.stringify({ curl_class: "coil" }),
    });
    expect(coil.issues).toBeUndefined();
    if (coil.issues !== undefined) return;
    const coilParams = coil.plan["params"] as Record<string, number>;
    expect(coilParams["curl"]).toBeGreaterThanOrEqual(0.7);
    expect(coilParams["curl"]).toBeLessThanOrEqual(1.0);
  });

  it("(11) plan() is a dry-run for hair_editor", () => {
    const result = stationRunners.hair_editor.plan(VALID);
    expect(result.issues).toBeUndefined();
    if (result.issues !== undefined) return;
    expect(result.plan["mode"]).toBe("dry-run");
    expect(result.plan["stationId"]).toBe("hair_editor");
  });

  it("(12) run() without the blend env is blocked", async () => {
    const saved = process.env["OPENCLINXR_HAIR_EDITOR_BLEND"];
    delete process.env["OPENCLINXR_HAIR_EDITOR_BLEND"];
    try {
      const result = await stationRunners.hair_editor.run(VALID);
      expect(result["stop_reason"]).toBe("install Hair editor pack");
      expect(result["status"]).toBe("blocked");
    } finally {
      if (saved !== undefined) process.env["OPENCLINXR_HAIR_EDITOR_BLEND"] = saved;
    }
  });

  it("(13) station plan and blocked run never fall back to mhclo", async () => {
    const planned = stationRunners.hair_editor.plan(VALID);
    expect(planned.issues).toBeUndefined();
    if (planned.issues !== undefined) return;
    expect(planned.plan["stageScriptRel"]).toContain("apply_hair_editor.py");
    expect(JSON.stringify(planned.plan)).not.toContain(".mhclo");
    expect(JSON.stringify(planned.plan)).not.toContain("embed_library_hair");
    const saved = process.env["OPENCLINXR_HAIR_EDITOR_BLEND"];
    delete process.env["OPENCLINXR_HAIR_EDITOR_BLEND"];
    try {
      const result = await stationRunners.hair_editor.run(VALID);
      expect(result["stop_reason"]).toBe("install Hair editor pack");
      expect(JSON.stringify(result)).not.toContain("generate_hair_cards");
      expect(JSON.stringify(result)).not.toContain("bake_hair");
      expect(JSON.stringify(result)).not.toContain(".mhclo");
    } finally {
      if (saved !== undefined) process.env["OPENCLINXR_HAIR_EDITOR_BLEND"] = saved;
    }
  });

  it("(14) missing pack exits 2 with system python", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const env = { ...process.env };
    delete env["OPENCLINXR_HAIR_EDITOR_BLEND"];
    let stdout = "";
    let code = 0;
    try {
      stdout = execFileSync("python3", [join(dir, "apply_hair_editor.py")], { env, encoding: "utf8" });
    } catch (err) {
      const typed = err as { status?: number; stdout?: string };
      code = typed.status ?? 1;
      stdout = String(typed.stdout ?? "");
    }
    expect(code).toBe(2);
    expect(stdout).toContain("install Hair editor pack");
  });
});
