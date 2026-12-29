/**
 * Aisha-parity HDRI world (P1a): the studio HDRI only, strength 1, Z rot 0.
 *
 * Equirect -> PMREMGenerator for scene.environment; the equirect texture
 * itself as scene.background (Blender film_transparent=False shows the HDRI
 * behind the subject). Rotation via scene.backgroundRotation /
 * scene.environmentRotation (three Y-up == Blender world-Z).
 */

import type { Scene, WebGLRenderer } from "three";
import { EquirectangularReflectionMapping, Euler, PMREMGenerator } from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { brightestDirection } from "./parity-hdri-scan.js";
import type { HdriRig } from "./parity-types.js";

export type HdriReadback = {
  url: string;
  width: number;
  height: number;
  mapping: string;
  rotationYDeg: number;
  intensity: number;
  background: boolean;
  brightestUv: [number, number];
  brightestDir: [number, number, number];
  brightestLum: number;
  brightestCol: number;
  brightestRowTop: number;
  envMapPresent: boolean;
};

export async function loadParityHdri(
  renderer: WebGLRenderer,
  scene: Scene,
  hdri: HdriRig,
): Promise<HdriReadback> {
  const texture = await new HDRLoader().loadAsync(hdri.url);
  // HDRLoader leaves mapping at UVMapping (its docstring tells the caller to
  // set equirect). Without this the background box projection smears the
  // studio while the PMREM env stays correct — a silent brightness/pattern
  // mismatch against Blender. PMREM reads the pixels as equirect either way.
  texture.mapping = EquirectangularReflectionMapping;
  const w = texture.image.width as number;
  const h = texture.image.height as number;
  const data = texture.image.data as Uint16Array;
  const bright = brightestDirection(data, w, h);
  const pmrem = new PMREMGenerator(renderer);
  const env = pmrem.fromEquirectangular(texture).texture;
  pmrem.dispose();
  scene.environment = env;
  const rad = (hdri.rotationYDeg * Math.PI) / 180;
  scene.environmentRotation = new Euler(0, rad, 0);
  if (hdri.background) {
    scene.background = texture;
    scene.backgroundRotation = new Euler(0, rad, 0);
  }
  if (Number.isFinite(hdri.intensity)) {
    (scene as unknown as { environmentIntensity?: number }).environmentIntensity = hdri.intensity;
  }
  return {
    url: hdri.url,
    width: w,
    height: h,
    mapping: "EquirectangularReflectionMapping",
    rotationYDeg: hdri.rotationYDeg,
    intensity: hdri.intensity,
    background: hdri.background,
    brightestUv: [Math.round(bright.uv[0] * 1e5) / 1e5, Math.round(bright.uv[1] * 1e5) / 1e5],
    brightestDir: [
      Math.round(bright.dir[0] * 1e5) / 1e5,
      Math.round(bright.dir[1] * 1e5) / 1e5,
      Math.round(bright.dir[2] * 1e5) / 1e5,
    ],
    brightestLum: Math.round(bright.lum * 1000) / 1000,
    brightestCol: bright.col,
    brightestRowTop: bright.rowTop,
    envMapPresent: scene.environment != null,
  };
}
