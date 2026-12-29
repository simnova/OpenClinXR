import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEyeShader } from "@xr-scene-lib/eye-optics";
import { MeshPhysicalMaterial } from "three";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const reportPath = join(here, "../../../../xr-scene/src/eye-shader/eye-shader-report.json");
const modulePath = join(here, "eye-parallax.ts");
const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
  parallax: {
    tsPredictionPx: Record<string, number>;
    perViewErrPx2D: Record<string, number>;
  };
  pupilIdentity: Record<string, string>;
  storeShas: Record<string, string>;
  cyclesRef: { centres: Record<string, [number, number]> };
};
const sha256File = (p: string) =>
  createHash("sha256").update(readFileSync(p)).digest("hex");

const STORE = "/Volumes/files/openclinxr-assets/store/eye-shader";
const storeExists = existsSync(STORE);

describe("the iris parallax matches a refraction render", () => {
  it("G1 rendered: Blender approximation renders match Cycles within 2px", () => {
    for (const yaw of ["0", "25", "-25", "40", "-40"]) {
      const err = report.parallax.perViewErrPx2D[yaw];
      if (err === undefined) throw new Error(`perViewErrPx2D[${yaw}] missing`);
      expect(err, `yaw ${yaw}: approx-vs-ref centre error`).toBeLessThanOrEqual(2);
    }
  });

  it("shader is a no-transmission plane-hit: refract present, transmission/emissive absent, no Unity 0.02", () => {
    const mat = new MeshPhysicalMaterial({ color: 0xffffff, roughness: 1 });
    applyEyeShader(mat);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: "#include <common>\nvoid main() {}\n#include <fog_vertex>",
      fragmentShader: "#include <common>\nvoid main() {}\n#include <map_fragment>",
    };
    mat.onBeforeCompile(shader as never, {} as never);
    const glsl = shader.fragmentShader;
    expect(glsl).toMatch(/refract\(/);
    expect(glsl).toMatch(/smoothstep/);
    expect(glsl).not.toMatch(/transmission/i);
    expect(glsl).not.toMatch(/emissive/i);
    expect(glsl).toMatch(/uPupilScale == 1\.0/);
    const src = readFileSync(modulePath, "utf8");
    // Bare 0.02 only: the h1 mesh-derived axis numerals contain 0.023112 /
    // 0.028234 (measured normals, not the Unity HDRP iris-plane offset), so a
    // trailing-digit lookahead keeps the guard exact without false-tripping.
    expect(src, "Unity 0.02 iris-plane offset must not appear").not.toMatch(/0\.02(?![0-9])/);
    expect(shader.uniforms["uCorneaIOR"]?.value).toBe(1.376);
  });

  it("applyEyeShader hooks the globe material and leaves transmission at 0", () => {
    const mat = new MeshPhysicalMaterial({ color: 0xffffff, roughness: 1 });
    mat.transmission = 0;
    let chained = false;
    mat.onBeforeCompile = () => {
      chained = true;
    };
    applyEyeShader(mat);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: "#include <common>\nvoid main() {}\n#include <fog_vertex>",
      fragmentShader: "#include <common>\nvoid main() {}\n#include <map_fragment>",
    };
    mat.onBeforeCompile(shader as never, {} as never);
    expect(chained, "existing onBeforeCompile must chain").toBe(true);
    for (const u of [
      "uIrisCenterL",
      "uIrisCenterR",
      "uIrisRadiusU",
      "uPupilScale",
      "uCorneaIOR",
      "uCorneaRM",
      "uChamberM",
      "uUvPerMetre",
    ]) {
      expect(shader.uniforms[u], `uniform ${u} set`).toBeDefined();
    }
    expect(shader.uniforms["uCorneaIOR"]?.value).toBe(1.376);
    expect(shader.vertexShader).toMatch(/vEyePosOS/);
    expect(shader.fragmentShader).toMatch(/refract\(/);
    expect(mat.transmission, "no transmission pass on Quest").toBe(0);
    expect(shader.uniforms["uIrisCenterL"]?.value).toEqual([299.55 / 1024, 724.0 / 1024]);
    expect(shader.uniforms["uIrisCenterR"]?.value).toEqual([724.65 / 1024, 302.72 / 1024]);
  });

  it(storeExists ? "store shas verify (assets:eye-shader/)" : "store absent — sha verification skipped", () => {
    if (!storeExists) return;
    const names = Object.keys(report.storeShas);
    expect(names.length).toBeGreaterThanOrEqual(20);
    for (const n of names) {
      const p = join(STORE, n);
      expect(existsSync(p), `store file present: ${n}`).toBe(true);
      expect(sha256File(p), `sha of ${n}`).toBe(report.storeShas[n]);
    }
  });

  it("report module sha matches the shipped source", () => {
    const full = JSON.parse(readFileSync(reportPath, "utf8")) as { moduleSha256: string };
    expect(sha256File(modulePath)).toBe(full.moduleSha256);
  });
});
