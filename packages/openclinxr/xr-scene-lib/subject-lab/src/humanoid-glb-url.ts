/** Humanoid GLB URL resolution for the isolated-subject lab (split from isolated-subject-assembly.ts). */

import { assertLoopbackAbsoluteUrl, isAbsoluteHttpUrl } from "@xr-scene-lib/hair-loading";

/**
 * Resolve a humanoid GLB reference to the URL the loader fetches. Repo-public
 * paths are root-relative; an absolute http(s) URL (the recipe stills capture
 * file server, J2-1) is used verbatim — but only from a loopback host (K2-4):
 * anything else refuses before any fetch.
 */
export function resolveHumanoidGlbUrl(bodyGlb: string): string {
  if (isAbsoluteHttpUrl(bodyGlb)) {
    assertLoopbackAbsoluteUrl(bodyGlb, "isolated subject GLB");
  }
  return bodyGlb.startsWith("/") || isAbsoluteHttpUrl(bodyGlb) ? bodyGlb : `/${bodyGlb.replace(/^\.\//, "")}`;
}
