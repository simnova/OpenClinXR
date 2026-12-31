/**
 * Isolated-subject lab material variants (extracted from isolated-subject-lab.ts).
 *
 * Skin-realism portrait + variant evaluator: fitted-hair removal, skin
 * map/scalar overrides, and generic material overrides applied post-GLB-load.
 * Never writes a GLB. An override that matches nothing REFUSES (fail closed).
 */

import {
  Color,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  type Object3D,
  SRGBColorSpace,
  TextureLoader,
} from "three";
import { isFittedHairMeshName } from "@xr-scene-lib/subject-lab";
import {
  applyEyeShader,
  eyeShaderInstalled,
  resolveEyeShaderOptions,
  type EyeShaderOptions,
} from "@xr-scene-lib/eye-optics";
import {
  applySkinShade,
  resolveSkinShadeOptions,
  skinShadeCurvature,
  skinShadeInstalled,
  type SkinShadeOptions,
} from "./skin-shader/skin-shade.js";
export {
  applySkinOverride,
  collectMaterialInventory,
  SKIN_F0,
  SKIN_IOR,
  type MaterialInventoryEntry,
  type SkinOverride,
  type SkinOverrideApplied,
} from "@xr-scene-lib/subject-lab";

/** Skin-realism portrait: remove fitted hair meshes (/hair/i over mesh, node, geometry names) so the head frames without hair. */
export function removeFittedHair(root: Object3D): string[] {
  const removed: string[] = [];
  const targets: Object3D[] = [];
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const nodeName = typeof (o.userData?.["name"]) === "string" ? String(o.userData["name"]) : "";
    const geoName = o.geometry?.name ?? "";
    if (isFittedHairMeshName(o.name) || (nodeName && isFittedHairMeshName(nodeName)) || (geoName && isFittedHairMeshName(geoName))) {
      targets.push(o);
      removed.push(o.name || nodeName || geoName);
    }
  });
  for (const t of targets) t.parent?.remove(t);
  return removed;
}

/**
 * Variant evaluator generic material override (data-driven, deterministic).
 * `match` is a regex source tested against the material name OR the mesh name.
 * `color` multiplies the base colour (material.color). `hide` sets
 * visible=false on matching meshes. `physical` swaps a MeshStandardMaterial
 * for a MeshPhysicalMaterial copying its maps and scalars, then sets the
 * clearcoat/ior params. An override that matches nothing REFUSES.
 */
export type MaterialPhysicalOverride = {
  clearcoat?: number;
  clearcoatRoughness?: number;
  ior?: number;
};

export type MaterialOverride = {
  match: string;
  baseColorUrl?: string;
  color?: string;
  roughness?: number;
  metalness?: number;
  envMapIntensity?: number;
  /**
   * Portrait skin-shade flag (tsk_2f1eca863f8134f6): true installs the
   * onBeforeCompile skin shader at default strength; an object sets the
   * T-zone sweep strength. Absent/false installs nothing (CW1: the default
   * program is byte-identical to origin/main). A flag WITHOUT
   * skinShadeCurvatureUrl REFUSES: the shader samples the baked curvature
   * map (aisha-curvature-1024.png), so an unbound sampler is a failure.
   */
  skinShade?: boolean | SkinShadeOptions;
  /** Baked curvature map for the skin-shade flag (data texture, like aoMap). */
  skinShadeCurvatureUrl?: string;
  /**
   * Portrait eye-shade flag (tsk_4ca1eb82092e11bd): true installs the
   * onBeforeCompile iris-parallax shader at defaults (pupil scale 1, limbus
   * 0.4); an object sets pupil/limbus. Absent/false installs nothing (CW1:
   * the default program is byte-identical to origin/main). Targets the
   * realism eye globe material (mat_makeclothes_library_eyes_ob_patient_aisha);
   * the clear cornea shell is never touched (catch-light stays on the shell).
   */
  eyeShade?: boolean | EyeShaderOptions;
  emissive?: string;
  emissiveIntensity?: number;
  hide?: boolean;
  physical?: MaterialPhysicalOverride;
};

export type MaterialOverrideReadback = {
  mesh: string;
  material: string;
  type: string;
  color: string;
  roughness: number | null;
  metalness: number | null;
  envMapIntensity: number | null;
  emissive: string;
  emissiveIntensity: number | null;
  hidden: boolean;
  skinShade: boolean;
  skinShadeCurvature: boolean;
  eyeShade: boolean;
  clearcoat: number | null;
  clearcoatRoughness: number | null;
  ior: number | null;
  hasBaseColorMap: boolean;
};

export type MaterialOverrideApplied = {
  match: string;
  matched: string[];
  readback: MaterialOverrideReadback[];
};

function readbackMaterial(mesh: Mesh, m: MeshStandardMaterial | MeshPhysicalMaterial): MaterialOverrideReadback {
  const phys = m as MeshPhysicalMaterial;
  const map = (m as unknown as { map?: unknown }).map;
  return {
    mesh: mesh.name,
    material: m.name,
    type: m.type,
    color: `#${m.color.getHexString()}`,
    roughness: typeof m.roughness === "number" ? m.roughness : null,
    metalness: typeof m.metalness === "number" ? m.metalness : null,
    envMapIntensity: typeof m.envMapIntensity === "number" ? m.envMapIntensity : null,
    emissive: `#${m.emissive.getHexString()}`,
    emissiveIntensity: typeof m.emissiveIntensity === "number" ? m.emissiveIntensity : null,
    hidden: mesh.visible !== true,
    skinShade: skinShadeInstalled(m),
    skinShadeCurvature: skinShadeCurvature(m) != null,
    eyeShade: eyeShaderInstalled(m),
    clearcoat: typeof phys.clearcoat === "number" ? phys.clearcoat : null,
    clearcoatRoughness: typeof phys.clearcoatRoughness === "number" ? phys.clearcoatRoughness : null,
    ior: typeof phys.ior === "number" ? phys.ior : null,
    hasBaseColorMap: map != null,
  };
}

function parseHexColor(hex: string, field: string): Color {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) {
    throw new Error(`material override ${field} must be "#rrggbb", got ${JSON.stringify(hex)}`);
  }
  return new Color(hex);
}

/** Variant evaluator: apply generic material overrides post-load (no GLB write). Empty match REFUSES. */
export async function applyMaterialOverrides(
  root: Object3D,
  overrides: MaterialOverride[],
): Promise<MaterialOverrideApplied[]> {
  const loader = new TextureLoader();
  const applied: MaterialOverrideApplied[] = [];
  for (const ov of overrides) {
    let re: RegExp;
    try {
      re = new RegExp(ov.match, "i");
    } catch {
      throw new Error(`materialOverride.match is not a valid regex: ${ov.match}`);
    }
    const hits: Array<{ mesh: Mesh; index: number }> = [];
    const availableSlots: string[] = [];
    root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m, index) => {
        if (!m) return;
        const slot = `${o.name}|${m.name}`;
        if (!availableSlots.includes(slot)) availableSlots.push(slot);
        if (re.test(m.name) || re.test(o.name)) hits.push({ mesh: o, index });
      });
    });
    if (hits.length === 0) {
      throw new Error(`materialOverride /${ov.match}/i matched nothing — refusing rather than silently no-opping. Available mesh|material slots: ${JSON.stringify(availableSlots.sort((a, b) => Number(a > b) - Number(a < b)))}`);
    }
    let baseTex: Awaited<ReturnType<TextureLoader["loadAsync"]>> | null = null;
    if (ov.baseColorUrl) {
      baseTex = await loader.loadAsync(ov.baseColorUrl);
      baseTex.colorSpace = SRGBColorSpace;
      baseTex.flipY = false;
    }
    const color = ov.color !== undefined ? parseHexColor(ov.color, "color") : null;
    const emissive = ov.emissive !== undefined ? parseHexColor(ov.emissive, "emissive") : null;
    for (const hit of hits) {
      const mats = Array.isArray(hit.mesh.material) ? hit.mesh.material : [hit.mesh.material];
      let m = mats[hit.index] as MeshStandardMaterial | MeshPhysicalMaterial;
      if (ov.physical && m instanceof MeshStandardMaterial) {
        const src = m;
        const next = new MeshPhysicalMaterial();
        next.name = src.name;
        next.color.copy(src.color);
        next.map = src.map;
        next.normalMap = src.normalMap;
        next.normalScale.copy(src.normalScale);
        next.roughnessMap = src.roughnessMap;
        next.roughness = src.roughness;
        next.metalnessMap = src.metalnessMap;
        next.metalness = src.metalness;
        next.emissive.copy(src.emissive);
        next.emissiveIntensity = src.emissiveIntensity;
        next.envMapIntensity = src.envMapIntensity;
        if (ov.physical.clearcoat !== undefined) next.clearcoat = ov.physical.clearcoat;
        if (ov.physical.clearcoatRoughness !== undefined) next.clearcoatRoughness = ov.physical.clearcoatRoughness;
        if (ov.physical.ior !== undefined) next.ior = ov.physical.ior;
        if (Array.isArray(hit.mesh.material)) {
          (hit.mesh.material as (typeof m)[])[hit.index] = next;
        } else {
          hit.mesh.material = next;
        }
        m = next;
      } else if (ov.physical && m instanceof MeshPhysicalMaterial) {
        if (ov.physical.clearcoat !== undefined) m.clearcoat = ov.physical.clearcoat;
        if (ov.physical.clearcoatRoughness !== undefined) m.clearcoatRoughness = ov.physical.clearcoatRoughness;
        if (ov.physical.ior !== undefined) m.ior = ov.physical.ior;
      }
      if (baseTex) {
        const srcChannel = (m.map as unknown as { channel?: number } | null)?.channel ?? 0;
        (baseTex as unknown as { channel?: number }).channel = srcChannel;
        (m as MeshStandardMaterial).map = baseTex;
      }
      if (color) m.color.copy(color);
      if (ov.roughness !== undefined) m.roughness = ov.roughness;
      if (ov.metalness !== undefined) m.metalness = ov.metalness;
      if (ov.envMapIntensity !== undefined) m.envMapIntensity = ov.envMapIntensity;
      if (ov.skinShade !== undefined && ov.skinShade !== false) {
        if (typeof ov.skinShadeCurvatureUrl !== "string" || !ov.skinShadeCurvatureUrl) {
          throw new Error(
            `materialOverride /${ov.match}/i sets skinShade without skinShadeCurvatureUrl — refusing rather than binding an unbound curvature sampler`,
          );
        }
        const flagOpts: SkinShadeOptions =
          ov.skinShade === true ? {} : (ov.skinShade as SkinShadeOptions);
        // Fail-closed resolution first: garbage strengths throw before install.
        resolveSkinShadeOptions(flagOpts);
        const curvTex = await loader.loadAsync(ov.skinShadeCurvatureUrl);
        curvTex.colorSpace = NoColorSpace;
        curvTex.flipY = false;
        applySkinShade(m, { ...flagOpts, curvatureMap: curvTex });
      }
      if (ov.eyeShade !== undefined && ov.eyeShade !== false) {
        const eyeOpts: EyeShaderOptions =
          ov.eyeShade === true ? {} : (ov.eyeShade as EyeShaderOptions);
        // Fail-closed resolution first: garbage strengths throw before install.
        resolveEyeShaderOptions(eyeOpts);
        if (!eyeShaderInstalled(m)) applyEyeShader(m, eyeOpts);
      }
      if (emissive) m.emissive.copy(emissive);
      if (ov.emissiveIntensity !== undefined) m.emissiveIntensity = ov.emissiveIntensity;
      if (ov.hide === true) hit.mesh.visible = false;
      m.needsUpdate = true;
    }
    const readback: MaterialOverrideReadback[] = hits.map((hit) => {
      const mats = Array.isArray(hit.mesh.material) ? hit.mesh.material : [hit.mesh.material];
      return readbackMaterial(hit.mesh, mats[hit.index] as MeshStandardMaterial | MeshPhysicalMaterial);
    });
    applied.push({
      match: ov.match,
      matched: readback.map((r) => `${r.mesh}|${r.material}`),
      readback,
    });
  }
  return applied;
}
