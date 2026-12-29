/** Linear HDRI sampling for the advanced strand-hair shading (A27); shared by the app studio mode and the parity lab. */

import type { AdvancedEnvData } from "@xr-scene-lib/hair-build";
import { buildEnvDirectionSamples, hdrRgbHalfRgba } from "@xr-scene-lib/hair-light";
import type { Texture } from "three";
import {
  ClampToEdgeWrapping,
  DataTexture,
  FloatType,
  LinearFilter,
  NearestFilter,
  RepeatWrapping,
  RGBAFormat,
} from "three";

function envDataTexture(samples: Float32Array, count: number): DataTexture {
  const packed = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    packed[i * 4] = samples[i * 3] as number;
    packed[i * 4 + 1] = samples[i * 3 + 1] as number;
    packed[i * 4 + 2] = samples[i * 3 + 2] as number;
    packed[i * 4 + 3] = 0;
  }
  const tex = new DataTexture(packed, count, 1, RGBAFormat, FloatType);
  tex.minFilter = NearestFilter;
  tex.magFilter = NearestFilter;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export async function buildAdvancedEnvData(
  url: string,
  opts: { envCount: number; lobeCount: number; seed: number },
): Promise<AdvancedEnvData> {
  const { envCount, lobeCount, seed } = opts;
  const { HDRLoader } = await import("three/addons/loaders/HDRLoader.js");
  const hdrTexture = await new HDRLoader().loadAsync(url);
  hdrTexture.flipY = false;
  hdrTexture.minFilter = LinearFilter;
  hdrTexture.magFilter = LinearFilter;
  hdrTexture.wrapS = RepeatWrapping;
  hdrTexture.wrapT = ClampToEdgeWrapping;
  hdrTexture.needsUpdate = true;
  const hdrData = hdrTexture.image as { data?: Uint16Array; width: number; height: number };
  if (!hdrData.data) throw new Error("strand hair: studio HDRI decoded without pixel data — refusing");
  const rgb = hdrRgbHalfRgba(hdrData.data, hdrData.width, hdrData.height);
  const samples = buildEnvDirectionSamples(rgb, hdrData.width, hdrData.height, envCount, 4, { seed });
  const ew = hdrData.width;
  const eh = hdrData.height;
  const packedEnv = new Float32Array(ew * eh * 4);
  for (let i = 0; i < ew * eh; i++) {
    packedEnv[i * 4] = rgb[i * 3] as number;
    packedEnv[i * 4 + 1] = rgb[i * 3 + 1] as number;
    packedEnv[i * 4 + 2] = rgb[i * 3 + 2] as number;
    packedEnv[i * 4 + 3] = 1;
  }
  const envTex = new DataTexture(packedEnv, ew, eh, RGBAFormat, FloatType);
  envTex.minFilter = NearestFilter;
  envTex.magFilter = NearestFilter;
  envTex.wrapS = RepeatWrapping;
  envTex.wrapT = ClampToEdgeWrapping;
  envTex.flipY = false;
  envTex.needsUpdate = true;
  return {
    dirTex: envDataTexture(samples.dirs, samples.count) as Texture,
    weightTex: envDataTexture(samples.weightsRgb, samples.count) as Texture,
    envTex: envTex as Texture,
    envCount: samples.count,
    lobeCount,
    totalLuminanceIntegral: samples.totalLuminanceIntegral,
    seed,
    clusterDirs: samples.clusterDirs.slice(0, 4) as [number, number, number][],
    sampleDirs: samples.dirs,
    sampleWeightsRgb: samples.weightsRgb,
  };
}
