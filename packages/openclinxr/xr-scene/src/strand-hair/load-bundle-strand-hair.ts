/**
 * Built-bundle strand hair (internal module, not a package entrypoint):
 * the bundle's own single-entry index + groom slots. Never consults the
 * shipped `/generated-humanoids/strand-hair.json` index.
 */
import type { Object3D } from "three";
import { attachStrandHair, type StrandHairAttachment } from "./attach-strand-hair.js";
import { sha256Hex, validateHairPigment } from "./fibre-material.js";
import { requestedHairShading } from "./hair-shading-request.js";
import type { StrandHairShading } from "./strand-hair.js";

async function fetched(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`strand hair: ${url} answered ${response.status}`);
  return response;
}

/**
 * The built bundle's hair index is a single-entry file beside the person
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
 * Attach a built bundle's strand hair from its own index + groom slots.
 * A failure stamps `bundleStrandHairFailed` on the actor so the caller can
 * stop the start with the refused screen instead of leaving a bald patient.
 * `?hair=cards` still opts out (no failure stamp).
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
