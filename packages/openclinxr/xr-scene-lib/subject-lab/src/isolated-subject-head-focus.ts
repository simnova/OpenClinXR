/** Head focus-box derivation (split from isolated-subject-focus.ts). */

import type { Object3D } from "three";
import { Box3, Mesh, Vector3 } from "three";
import { deriveHeadBoxFromPoints, isFittedHairMeshName } from "./head-box-from-geometry.js";

/** Opt-in head framing independent of hair: body head box, extended down by belowHeads head heights. */
export type HeadBodyFrame = { belowHeads: number; padHeads?: number };

/**
 * #358: derive the head focus box from the ASSET at runtime — the topmost band
 * of the body's own bounds, cut at the neck via the silhouette width profile
 * (`deriveHeadBoxFromPoints`, the same pure function the file-side inspection
 * uses). Works on every rail: MPFB, Anny (eye bones, zero eye geometry), and
 * the hm08 library bodies. Refuses (throws) when no head is derivable — never
 * falls back silently. Fitted hair is NOT body (#394): hair meshes are excluded
 * from the silhouette profile (they mask the neck constriction) but their
 * bounds union into the box, so a head crop still contains the hair.
 */
export function deriveHeadFocusBounds(root: Object3D, bodyFrame?: HeadBodyFrame): {
  kind: "head_box";
  box: Box3;
  neckPositionMeters: number;
  dominantAxis: "x" | "y" | "z";
  matchedVertexCount: number;
  derivation: string;
} {
  const points: Array<{ x: number; y: number; z: number }> = [];
  const silhouettePoints: Array<{ x: number; y: number; z: number }> = [];
  const containPoints: Array<{ x: number; y: number; z: number }> = [];
  const point = new Vector3();
  root.updateMatrixWorld(true);
  // Strand ribbons are shader-displaced from a guide texture: their raw
  // geometry positions are not real-space points (measured: tens of metres
  // out, which put the derived head box at y 18-36 m and the neck cut
  // failed). Exclude the strand subtree entirely; the body-derived box
  // still frames the strands, which sit on the head.
  const strandMeshes = new Set<Object3D>();
  root.traverse((object) => {
    if (object.name === "strand_hair") object.traverse((descendant) => strandMeshes.add(descendant));
  });
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    if (strandMeshes.has(object)) return;
    const position = object.geometry.getAttribute("position");
    if (!position) return;
    // GLTFLoader overrides mesh.name with the NODE name and keeps the glTF MESH
    // name on geometry.name — check both layers (same shape as the #354 eye path).
    const isHair = isFittedHairMeshName(object.name)
      || (typeof object.userData?.["name"] === "string" && isFittedHairMeshName(object.userData["name"]))
      || isFittedHairMeshName(object.geometry.name);
    for (let i = 0; i < position.count; i += 1) {
      point.fromBufferAttribute(position, i).applyMatrix4(object.matrixWorld);
      const p = { x: point.x, y: point.y, z: point.z };
      points.push(p);
      if (isHair) containPoints.push(p);
      else silhouettePoints.push(p);
    }
  });
  // hair-groom-2 cards-opt2 P1: bodyFrame frames from body vertices only (hair excluded from the
  // box), extended below by belowHeads x the body head height, so new hair cannot move the crop.
  const derived = bodyFrame
    ? deriveHeadBoxFromPoints(silhouettePoints, { silhouettePoints })
    : deriveHeadBoxFromPoints(points, { silhouettePoints, containPoints });
  if (derived && bodyFrame) {
    const axis = derived.dominantAxis;
    const h = derived.box.max[axis] - derived.box.min[axis];
    const pad = (bodyFrame.padHeads ?? 0.1) * h;
    for (const a of ["x", "y", "z"] as const) {
      derived.box.min[a] -= a === axis ? bodyFrame.belowHeads * h : pad;
      derived.box.max[a] += pad;
    }
  }
  if (!derived) {
    throw new Error(
      "focus=head unresolvable: no head-like region derivable from the body bounds "
      + "(body too small or no neck constriction) — refusing rather than falling back (#358)",
    );
  }
  return {
    kind: "head_box",
    box: new Box3(
      new Vector3(derived.box.min.x, derived.box.min.y, derived.box.min.z),
      new Vector3(derived.box.max.x, derived.box.max.y, derived.box.max.z),
    ),
    neckPositionMeters: derived.neckPosition,
    dominantAxis: derived.dominantAxis,
    matchedVertexCount: derived.vertexCount,
    derivation: bodyFrame
      ? `body-only head box (hair excluded) extended ${bodyFrame.belowHeads} head heights below, padded ${bodyFrame.padHeads ?? 0.1}; never the eye mesh, never literal coordinates (D1)`
      : "topmost band of the body bounds cut at the neck (silhouette width profile); never the eye mesh, never literal coordinates (D1)",
  };
}
