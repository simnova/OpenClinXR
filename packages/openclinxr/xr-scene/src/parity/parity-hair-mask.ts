/**
 * Aisha-parity in-place material tweaks + flat-ID mask materials.
 *
 * Brow/lash darkening, scalp-hair rim polygonOffset, and P1a-table mask
 * materials mutate Standard materials in place (no Physical swap). Split
 * from parity-materials.ts (file-size zone budget): the Physical-swap
 * levers stay there; this file imports its slot iterator + rounder.
 */

import {
  GLSL3,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  type Object3D,
  type Scene,
  ShaderMaterial,
} from "three";
import { eachMaterialSlot, round4 } from "./parity-materials.js";
import {
  PARITY_MASK_TABLE,
  type ParityMaskCategory,
  parityMaskCategory,
} from "./parity-types.js";

const BROWLASH_RE =
  /openclinxr_fitted_eyebrow_mindfront_eyebrows_05_mpfb_ob_patient_aisha_v1_mat|openclinxr_fitted_eyelash_mindfront_eyelashes_01_mpfb_ob_patient_aisha_v1_mat/;

export type BrowLashReadback = {
  mesh: string;
  material: string;
  from: string;
  params: {
    colorScale: number;
    color: [number, number, number];
    envMapIntensity: number;
    roughness: number;
  };
};

/**
 * Lever browLash (P2b step 2): darken the fitted brow/lash albedo and cut
 * its IBL response to compensate the three.js AgX-toe lift vs Blender
 * Cycles AgX (strand-core L* 24.6 vs 6.8 at identical GLB albedo). Mutates
 * the two Standard materials in place (no Physical swap: roughness 0.9,
 * metalness 0, DoubleSide already match the GLB); refuses on bad params or
 * no match.
 */
export function applyBrowLash(
  root: Object3D,
  params: { colorScale: number; envMapIntensity: number; roughness: number },
  scene?: Pick<Scene, "environment" | "environmentRotation">,
): BrowLashReadback[] {
  const { colorScale, envMapIntensity, roughness } = params;
  for (const [name, v] of [
    ["colorScale", colorScale],
    ["envMapIntensity", envMapIntensity],
    ["roughness", roughness],
  ] as const) {
    if (!Number.isFinite(v) || v < 0 || v > 1) {
      throw new Error(`parity browLash refuses ${name}=${v} (need finite 0..1) — refusing`);
    }
  }
  const out: BrowLashReadback[] = [];
  eachMaterialSlot(
    root,
    (name) => BROWLASH_RE.test(name),
    (mesh, _index, m) => {
      if (m instanceof MeshPhysicalMaterial) {
        throw new Error(`parity browLash refuses Physical brow/lash material on ${mesh.name} — refusing`);
      }
      m.color.multiplyScalar(colorScale);
      if (scene?.environment) {
        m.envMap = scene.environment;
        m.envMapRotation.copy(scene.environmentRotation);
      }
      m.envMapIntensity = envMapIntensity;
      m.roughness = roughness;
      m.needsUpdate = true;
      out.push({
        mesh: mesh.name,
        material: m.name,
        from: m.type,
        params: {
          colorScale,
          color: [round4(m.color.r), round4(m.color.g), round4(m.color.b)],
          envMapIntensity,
          roughness,
        },
      });
    },
  );
  if (out.length === 0) throw new Error("parity browLash matched no eyebrow/eyelash material — refusing");
  return out;
}

const SCALP_HAIR_RE =
  /^openclinxr_fitted_hair_toigo_blunt_bob_with_bangs_mpfb_ob_patient_aisha_v1_mat$/;

export type HairRimReadback = {
  mesh: string;
  material: string;
  from: string;
  params: {
    factor: number;
    units: number;
  };
};

/**
 * Lever hairRim (P2b step 4F): polygonOffset on the SCALP hair material only
 * (brows/lashes untouched) to resolve the rim z-fight where the fitted cap
 * sits ~sub-mm off the forehead/cheek (dotted dark fringe, runtime only).
 * Refuses on bad params or no match.
 */
export function applyHairRim(
  root: Object3D,
  params: { factor: number; units: number },
): HairRimReadback[] {
  const { factor, units } = params;
  for (const [name, v] of [
    ["factor", factor],
    ["units", units],
  ] as const) {
    if (!Number.isFinite(v) || v > 0 || v < -8) {
      throw new Error(`parity hairRim refuses ${name}=${v} (need finite -8..0) — refusing`);
    }
  }
  const out: HairRimReadback[] = [];
  eachMaterialSlot(
    root,
    (name) => SCALP_HAIR_RE.test(name),
    (mesh, _index, m) => {
      m.polygonOffset = true;
      m.polygonOffsetFactor = factor;
      m.polygonOffsetUnits = units;
      m.needsUpdate = true;
      out.push({
        mesh: mesh.name,
        material: m.name,
        from: m.type,
        params: { factor, units },
      });
    },
  );
  if (out.length === 0) throw new Error("parity hairRim matched no scalp hair material — refusing");
  return out;
}

export type MaskReadback = {
  slots: number;
  categories: Partial<Record<ParityMaskCategory, number>>;
  /** r5a2: strand-hair LOD meshes given the flat hair ID, and tinted scalp meshes hidden under mask mode. */
  strandHair?: { lodMeshes: number; scalpMeshesHidden: number };
};

/**
 * r5a2 flat-ID fragment for strand ribbons: the shipped strand vertex shader
 * (guide reconstruction, >=1 px ribbons, per-strand coverage threshold) is
 * kept verbatim, so mask pixels are exactly the ribbon pixels the beauty
 * pass draws; only the shading is replaced by the single hair ID colour.
 */
export const PARITY_STRAND_MASK_FRAGMENT = /* glsl */ `
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
in float vCoverage;
in float vCoverageThreshold;
void main() {
  if (vCoverageThreshold >= vCoverage) discard;
  pc_fragColor = vec4(1.0, 1.0, 0.0, 1.0);
}
`;

/**
 * Mask mode: flat MeshBasicMaterial ID colours with the P1a table
 * (toneMapped=false, no AA, no tone mapping). Hidden-category slots keep
 * their meshes visible with black, exactly as P1a kept the original material
 * under a black world (occluded under clothing, mask other=0).
 */
export function applyMaskMaterials(root: Object3D): MaskReadback {
  // Keyed by category + original side: the flat swap must keep the GLB
  // material's sidedness (Robert's DoubleSide gown front panel is wound
  // inward; a FrontSide flat material culls it and the mask reads the body
  // behind the garment instead of the garment).
  const cache = new Map<string, MeshBasicMaterial>();
  const counts: Partial<Record<ParityMaskCategory, number>> = {};
  let slots = 0;
  let strandLodMeshes = 0;
  let strandScalpHidden = 0;
  const unmapped: string[] = [];
  const strandMaskFor = (m: unknown): ShaderMaterial => {
    const shaderMat = m as ShaderMaterial;
    if (!(shaderMat instanceof ShaderMaterial) || !shaderMat.vertexShader?.includes("hairStrandPoint")) {
      throw new Error("mask mode: strand_hair mesh without the shipped strand vertex shader — refusing");
    }
    const flat = new ShaderMaterial({
      uniforms: shaderMat.uniforms,
      vertexShader: shaderMat.vertexShader,
      fragmentShader: PARITY_STRAND_MASK_FRAGMENT,
      glslVersion: GLSL3,
      side: shaderMat.side,
      alphaToCoverage: true,
    });
    flat.name = "parity_mask_strand_hair";
    flat.customProgramCacheKey = () => "parity-strand-mask-v1";
    return flat;
  };
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    // r5a2: meshes under the shipped strand_hair group. The tinted scalp mesh
    // is hidden (Cycles has no scalp mesh; counting it would make the runtime
    // hair mask a filled canopy instead of the strand ribbons). LOD ribbon
    // meshes keep their vertex reconstruction under the flat hair ID.
    let ancestor: Object3D | null = o.parent;
    let inStrandHair = false;
    while (ancestor) {
      if (ancestor.name === "strand_hair") { inStrandHair = true; break; }
      ancestor = ancestor.parent;
    }
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m, index) => {
      if (!m) return;
      if (inStrandHair) {
        if (o.name === "strand_hair_scalp") {
          o.visible = false;
          strandScalpHidden += 1;
          return;
        }
        const flat = strandMaskFor(m);
        if (Array.isArray(o.material)) {
          (o.material as unknown[])[index] = flat;
        } else {
          o.material = flat;
        }
        slots += 1;
        strandLodMeshes += 1;
        counts["hair"] = (counts["hair"] ?? 0) + 1;
        return;
      }
      // r5a2: the 1-triangle declared-layers stub mesh carries no material
      // (Robert's gown stub); the Blender mask convention maps material-less
      // slots to hidden black.
      const cat =
        parityMaskCategory(m.name) ??
        (m.name === "" && o.name.startsWith("openclinxr_declared_upper_layers_") ? "hidden" : null);
      if (!cat) {
        unmapped.push(`${o.name}|${m.name}`);
        return;
      }
      const cacheKey = `${cat}|${m.side}`;
      let flat = cache.get(cacheKey);
      if (!flat) {
        const c = PARITY_MASK_TABLE[cat];
        flat = new MeshBasicMaterial();
        flat.color.setRGB(c[0], c[1], c[2]);
        flat.toneMapped = false;
        flat.side = m.side;
        flat.name = `parity_mask_${cat}`;
        cache.set(cacheKey, flat);
      }
      if (Array.isArray(o.material)) {
        (o.material as unknown[])[index] = flat;
      } else {
        o.material = flat;
      }
      slots += 1;
      counts[cat] = (counts[cat] ?? 0) + 1;
    });
  });
  for (const cached of cache.values()) cached.needsUpdate = true;
  if (unmapped.length > 0) {
    throw new Error(`mask mode: unmapped materials (P1a table is closed): ${JSON.stringify(unmapped)}`);
  }
  return {
    slots,
    categories: counts,
    ...(strandLodMeshes > 0 || strandScalpHidden > 0
      ? { strandHair: { lodMeshes: strandLodMeshes, scalpMeshesHidden: strandScalpHidden } }
      : {}),
  };
}
