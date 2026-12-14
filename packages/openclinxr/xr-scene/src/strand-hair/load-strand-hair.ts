/** Top hair detail level: strands on computers, card hair on standalone headsets and everywhere strands fail. */

import type { Object3D } from "three";
import { attachStrandHair, type StrandHairAttachment } from "./attach-strand-hair.js";

const INDEX_URL = "/generated-humanoids/strand-hair.json";

/** `?hair=strand` and `?hair=cards` override the host check. */
export function hostDrawsStrandHair(search: string, userAgent: string, gpu: () => string): boolean {
  const asked = new URLSearchParams(search).get("hair");
  if (asked === "strand") return true;
  if (asked === "cards" || /OculusBrowser|Quest|Android|iPhone|iPad|Mobile/i.test(userAgent)) return false;
  const name = gpu();
  return name !== "" && !/swiftshader|llvmpipe|software|basic render/i.test(name);
}

function gpuName(): string {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return "";
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return name;
}

let wanted: boolean | undefined;
let index: Promise<Record<string, StrandHairAttachment>> | undefined;

async function fetched(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`strand hair: ${url} answered ${response.status}`);
  return response;
}

/** Give a loaded actor its strands when this host can draw them; any failure leaves the card hair showing. */
export async function loadStrandHair(actor: Object3D, assetPath: string): Promise<boolean> {
  if (typeof document === "undefined") return false;
  wanted ??= hostDrawsStrandHair(location.search, navigator.userAgent, gpuName);
  if (!wanted) return false;
  try {
    index ??= fetched(INDEX_URL).then((r) => r.json() as Promise<Record<string, StrandHairAttachment>>);
    // A motion variant is the same actor with other clips, so it wears the same hair.
    const actorFile = (assetPath.split("/").pop() ?? "").replace(".motion-bind.glb", ".glb");
    const attachment = (await index)[actorFile];
    if (!attachment) return false;
    const bytes = await (await fetched(new URL(attachment.file, new URL(INDEX_URL, location.href)).href)).arrayBuffer();
    attachStrandHair(actor, bytes, attachment);
    return true;
  } catch (error) {
    console.warn("[strand-hair] keeping card hair", assetPath, error);
    return false;
  }
}
