/**
 * Top hair detail level: strands wherever a hardware GPU renders, card hair where strands fail.
 * XR renders on a server GPU and streams to the headset (OpenCloudXR), so the headset is never the host test.
 *
 * A26: `?hairShading=advanced` (only together with strand drawing) selects
 * the shared Chiang branch inside createStrandHair. Absent/invalid values
 * keep the legacy renderer. Case pigment is resolved by the caller from
 * Scenario.actors[].phenotype.hair_pigment (generated-loaders passes the
 * matching actor record); `?hairEnv=studio` additionally supplies the same
 * linear studio HDRI the parity harness samples for the matched experiment.
 */

import type { Object3D, Texture } from "three";
import {
  ClampToEdgeWrapping,
  DataTexture,
  FloatType,
  LinearFilter,
  NearestFilter,
  RGBAFormat,
  RepeatWrapping,
} from "three";
import { attachStrandHair, type StrandHairAttachment } from "./attach-strand-hair.js";
import { sha256Hex, validateHairPigment } from "./fibre-material.js";
import type { AdvancedEnvData, StrandHairShading } from "./strand-hair.js";
import { buildEnvDirectionSamples, hdrRgbHalfRgba } from "./hdri-scan.js";

const INDEX_URL = "/generated-humanoids/strand-hair.json";
const STUDIO_HDRI_URL = "/cagematch/kevin-parity/studio_small_09_2k.hdr";

/** `?hair=strand` and `?hair=cards` override the host check. */
export function hostDrawsStrandHair(search: string, gpu: () => string): boolean {
  const asked = new URLSearchParams(search).get("hair");
  if (asked === "strand") return true;
  if (asked === "cards") return false;
  const name = gpu();
  return name !== "" && !/swiftshader|llvmpipe|software|basic render/i.test(name);
}

/** Only the exact opt-in selects advanced shading; absent/invalid retains legacy. */
export function requestedHairShading(search: string): StrandHairShading {
  return new URLSearchParams(search).get("hairShading") === "advanced" ? "advanced" : "legacy";
}

export type CasePigmentScenarioLike = {
  actors?: Array<{ actorId: string; phenotype?: { hair_pigment?: unknown } | null } | null> | null;
};

/** Raw case pigment for one actor (validation happens in the strand loader). */
export function caseHairPigmentForActor(scenario: CasePigmentScenarioLike | undefined | null, actorId: string): unknown {
  const actor = scenario?.actors?.find((a) => a?.actorId === actorId);
  return actor?.phenotype?.hair_pigment;
}

export type LoadStrandHairOptions = {
  actorId?: string;
  /** Raw Scenario.actors[].phenotype.hair_pigment for this actor (validated in the loader). */
  pigment?: unknown;
  shading?: StrandHairShading;
};

function gpuName(): string {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return "";
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return name;
}

let wanted: boolean | undefined;
let indexPromise: Promise<{ bytes: Uint8Array; sha256: string; index: Record<string, StrandHairAttachment> }> | undefined;
let studioEnvPromise: Promise<AdvancedEnvData> | undefined;

async function fetched(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`strand hair: ${url} answered ${response.status}`);
  return response;
}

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

function parseCountParam(search: string, name: string, fallback: number, min: number, max: number): number {
  const raw = new URLSearchParams(search).get(name);
  if (raw === null) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`strand hair: ${name}=${raw} out of range ${min}..${max} — refusing`);
  }
  return n;
}

/** A27: build AdvancedEnvData from any equirect HDRI URL (shared by the app studio mode and the parity lab app branch). */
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
  };
}

/** Load + sample the studio HDRI once (raw equirect samples, never PMREM). */
async function loadStudioEnv(search: string): Promise<AdvancedEnvData> {
  return buildAdvancedEnvData(STUDIO_HDRI_URL, {
    envCount: parseCountParam(search, "hairEnvSamples", 1024, 1, 4096),
    lobeCount: parseCountParam(search, "hairLobeSamples", 128, 0, 512),
    seed: parseCountParam(search, "hairEnvSeed", 0, 0, 1_000_000),
  });
}

/** Give a loaded actor its strands when this host can draw them; any failure leaves the card hair showing. */
export async function loadStrandHair(
  actor: Object3D,
  assetPath: string,
  options: LoadStrandHairOptions = {},
): Promise<boolean> {
  if (typeof document === "undefined") return false;
  const search = location.search;
  const shading: StrandHairShading = options.shading ?? requestedHairShading(search);
  wanted ??= hostDrawsStrandHair(search, gpuName);
  if (!wanted) return false;
  try {
    indexPromise ??= fetched(INDEX_URL).then(async (r) => {
      const bytes = new Uint8Array(await r.arrayBuffer());
      return {
        bytes,
        sha256: sha256Hex(bytes),
        index: JSON.parse(new TextDecoder().decode(bytes)) as Record<string, StrandHairAttachment>,
      };
    });
    // A motion variant is the same actor with other clips, so it wears the same hair.
    const actorFile = (assetPath.split("/").pop() ?? "").replace(".motion-bind.glb", ".glb");
    const { sha256, index } = await indexPromise;
    const attachment = index[actorFile];
    if (!attachment) return false;
    const pigment = options.pigment !== undefined ? validateHairPigment(options.pigment) : undefined;
    let advancedEnv: AdvancedEnvData | undefined;
    if (shading === "advanced" && new URLSearchParams(search).get("hairEnv") === "studio") {
      studioEnvPromise ??= loadStudioEnv(search);
      advancedEnv = await studioEnvPromise;
    }
    const params = new URLSearchParams(search);
    const bytes = await (await fetched(new URL(attachment.file, new URL(INDEX_URL, location.href)).href)).arrayBuffer();
    // A28: the opt-in advanced encounter path resolves subpixel coverage at
    // 4x by default. hairResolved=0 restores the A27 native occupancy path
    // (diagnostic comparison); hairResolvedScale=2|3|4 picks the scale.
    const resolvedSampling = shading === "advanced" && params.get("hairResolved") !== "0";
    const resolvedScale = parseCountParam(search, "hairResolvedScale", 4, 2, 4);
    attachStrandHair(actor, bytes, attachment, {
      shading,
      advancedEnv,
      selfShadow: params.get("hairSelfShadow") === "0" ? false : undefined,
      transmission: params.get("hairTransmission") === "0" ? false : undefined,
      physicalWidthOnly: params.get("hairPhysicalWidth") === "1" ? true
        : params.get("hairPhysicalWidth") === "0" ? false : undefined,
      resolvedSampling,
      resolvedScale,
      actorId: options.actorId,
      glbKey: actorFile,
      pigment,
      sourceAttachmentSha256: sha256,
      sourceAttachmentPath: INDEX_URL,
    });
    return true;
  } catch (error) {
    console.warn("[strand-hair] keeping card hair", assetPath, error);
    if (shading === "advanced") {
      // A26: an advanced request that falls back must be visibly failed in evidence.
      (actor.userData as Record<string, unknown>)["strandHairAdvancedFailed"] = String(
        (error as Error)?.message ?? error,
      );
    }
    return false;
  }
}
