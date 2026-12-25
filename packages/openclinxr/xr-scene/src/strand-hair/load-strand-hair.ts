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
import { buildAdvancedEnvData } from "./advanced-env.js";
import { attachStrandHair, type StrandHairAttachment } from "./attach-strand-hair.js";
import { sha256Hex, validateHairPigment } from "./fibre-material.js";
import { parseTransportMode } from "./hair-multiple-scattering.js";
import { requestedHairShading } from "./hair-shading-request.js";
import type { AdvancedEnvData, StrandHairShading } from "./strand-hair.js";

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

type CasePigmentScenarioLike = {
  actors?: Array<{ actorId: string; phenotype?: { hair_pigment?: unknown } | null } | null> | null;
};

/** Raw case pigment for one actor (validation happens in the strand loader). */
export function caseHairPigmentForActor(scenario: CasePigmentScenarioLike | undefined | null, actorId: string): unknown {
  const actor = scenario?.actors?.find((a) => a?.actorId === actorId);
  return actor?.phenotype?.hair_pigment;
}

type LoadStrandHairOptions = {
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

function parseCountParam(search: string, name: string, fallback: number, min: number, max: number): number {
  const raw = new URLSearchParams(search).get(name);
  if (raw === null) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`strand hair: ${name}=${raw} out of range ${min}..${max} — refusing`);
  }
  return n;
}

/**
 * F4: the built bundle's hair index is a single-entry file beside the person
 * (its one entry is keyed by that person's GLB file name). Take exactly that
 * entry; anything else (empty, several) is refused — never a shipped groom.
 */
export function bundleHairAttachmentFromIndex(indexBytes: Uint8Array): StrandHairAttachment {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(indexBytes)) as unknown;
  } catch {
    throw new Error("bundle hair index: not valid JSON — refusing");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("bundle hair index: expected one entry — refusing");
  }
  const entries = Object.values(parsed as Record<string, unknown>);
  if (entries.length !== 1 || entries[0] === null || typeof entries[0] !== "object") {
    throw new Error(`bundle hair index: expected exactly one entry, found ${entries.length} — refusing`);
  }
  return entries[0] as StrandHairAttachment;
}

export type LoadBundleStrandHairOptions = {
  actorId?: string;
  pigment?: unknown;
  shading?: StrandHairShading;
  /** Bundle slot serving the single-entry hair index JSON. */
  indexUrl: string;
  /** Bundle slot serving the .cxrhair groom bytes (hash-checked by the server). */
  groomUrl: string;
};

/**
 * F4: attach a built bundle's strand hair from its own index + groom slots.
 * Unlike the shipped path this never consults `/generated-humanoids/strand-hair.json`.
 * `?hair=cards` still opts out; a bundle that carries hair asks for it on any host.
 */
export async function loadBundleStrandHair(
  actor: Object3D,
  options: LoadBundleStrandHairOptions,
): Promise<boolean> {
  if (typeof document === "undefined") return false;
  const search = location.search;
  if (new URLSearchParams(search).get("hair") === "cards") return false;
  const shading: StrandHairShading = options.shading ?? requestedHairShading(search);
  try {
    const indexResponse = await fetched(options.indexUrl);
    const indexBytes = new Uint8Array(await indexResponse.arrayBuffer());
    const attachment = bundleHairAttachmentFromIndex(indexBytes);
    const pigment = options.pigment !== undefined ? validateHairPigment(options.pigment) : undefined;
    const groomResponse = await fetched(options.groomUrl);
    const groomBytes = await groomResponse.arrayBuffer();
    const params = new URLSearchParams(search);
    attachStrandHair(actor, groomBytes, attachment, {
      shading,
      selfShadow: params.get("hairSelfShadow") === "0" ? false : undefined,
      transmission: params.get("hairTransmission") === "0" ? false : undefined,
      actorId: options.actorId,
      pigment,
      sourceAttachmentSha256: sha256Hex(indexBytes),
      sourceAttachmentPath: new URL(options.indexUrl, location.href).pathname,
    });
    return true;
  } catch (error) {
    console.warn("[strand-hair] bundle hair failed", options.groomUrl, error);
    (actor.userData as Record<string, unknown>)["bundleStrandHairFailed"] = String(
      (error as Error)?.message ?? error,
    );
    return false;
  }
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
      // A31: ?hairTransport=forward|geometric|secondary-only|combined
      // (default combined in advanced; absent param = undefined default).
      transportMode: params.get("hairTransport") !== null
        ? parseTransportMode(params.get("hairTransport"))
        : undefined,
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
