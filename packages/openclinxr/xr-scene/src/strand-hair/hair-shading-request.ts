import type { StrandHairShading } from "./strand-hair.js";

/** Only the exact opt-in selects advanced shading; absent/invalid retains legacy. */
export function requestedHairShading(search: string): StrandHairShading {
  return new URLSearchParams(search).get("hairShading") === "advanced" ? "advanced" : "legacy";
}
