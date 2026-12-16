/**
 * The licence notice that travels WITH the shipped bytes, in glTF `asset.copyright`.
 *
 * CC0 owes no notice. CC-BY does, and a credits page does not reach someone who fetches the public
 * `.glb` URL directly. Copyleft is refused at bake time, so no copyleft label is ever emitted.
 * The notice is author + licence + a pointer to the per-body enumeration on the attribution page.
 * It is DERIVED from the component table: every `cc-by` entry whose mesh is present contributes its
 * credit, and a body with no CC-BY component gets no notice.
 */

import { SUBCOMPONENT_CLEARANCE, type SubcomponentClearance } from "./selected-scene-asset-lineage.js";

/** Where the human-readable enumeration lives. A published mesh points at this and it must resolve. */
export const NOTICES_BASE_URL = "https://developers.simnova.com/OpenClinXR/attribution.html";

/**
 * The components of `meshNames` that carry an attribution obligation, in table order.
 *
 * Table order, not mesh order, so two bodies containing the same kit produce byte-identical notices
 * regardless of how the exporter happened to sequence their meshes.
 */
export function attributableComponents(
  meshNames: readonly string[],
  table: readonly SubcomponentClearance[] = SUBCOMPONENT_CLEARANCE,
): readonly SubcomponentClearance[] {
  return table.filter(
    (entry) => entry.rights === "cc-by" && meshNames.some((name) => name.includes(entry.meshMatch)),
  );
}

/**
 * The `asset.copyright` string for a body, or `undefined` when it owes no attribution.
 *
 * `undefined` rather than a placeholder is deliberate: a CC0-only body has no obligation, and
 * stamping it with a notice anyway would assert a restriction that does not exist. The eight bodies
 * that carry no CC-BY component are the control this module is tested against.
 *
 * The word "Contains" is load-bearing and a later tidy-up must not remove it. `CC-BY-4.0 WojackOWL`
 * as a whole-file label would over-claim the CC0 base mesh, the CC0 hair and the first-party
 * geometry welded into the same file; `Contains …` scopes the claim to the part it is true of.
 */
export function deriveCopyrightNotice(input: {
  meshNames: readonly string[];
  bodyId: string;
  table?: readonly SubcomponentClearance[];
  noticesBaseUrl?: string;
}): string | undefined {
  const owed = attributableComponents(input.meshNames, input.table ?? SUBCOMPONENT_CLEARANCE);
  if (owed.length === 0) return undefined;

  // De-duplicated: a kit whose shirt and pants are separate meshes owes ONE credit, not two.
  const credits = [...new Set(owed.map((entry) => entry.attribution ?? entry.component))];
  const url = `${input.noticesBaseUrl ?? NOTICES_BASE_URL}#${input.bodyId}`;
  return `Contains ${credits.join("; ")}. Notices: ${url}`;
}

/** The body id used as the notice's URL fragment: the shipped file's basename without `.glb`. */
export function bodyIdFromAssetPath(assetPath: string): string {
  return (assetPath.split("/").pop() ?? assetPath).replace(/\.glb$/u, "");
}
