/** Subject skin override + material inventory (split from isolated-subject-material-variants.ts). */

import {
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  type Object3D,
  SRGBColorSpace,
  TextureLoader,
} from "three";

/**
 * Skin index of refraction: ~1.4 for the stratum corneum / epidermis
 * (Tuchin, Tissue Optics 3rd ed., Table 1.3: n = 1.36-1.43; GPU Gems 3
 * ch. 14, d'Eon & Luebke, models the skin air-tissue interface at 1.4).
 * three.js MeshStandardMaterial hardcodes dielectric F0 0.04 (IOR 1.5);
 * at n = 1.4, F0 = ((n-1)/(n+1))^2 = 0.0278.
 */
export const SKIN_IOR = 1.4;
/** Fresnel F0 at SKIN_IOR: ((SKIN_IOR-1)/(SKIN_IOR+1))^2 = 0.0278. */
export const SKIN_F0 = ((SKIN_IOR - 1) / (SKIN_IOR + 1)) ** 2;

/**
 * Variant evaluator skin override (data-driven, deterministic).
 * Applied after GLB load to every material whose name matches `materialNameMatch`
 * (regex source, case-insensitive, default "mpfb_skin"). Never writes a GLB.
 */
export type SkinOverride = {
  baseColorUrl?: string;
  normalUrl?: string;
  normalScale?: number;
  roughness?: number;
  roughnessMapUrl?: string;
  aoMapUrl?: string;
  aoMapIntensity?: number;
  materialNameMatch?: string;
  /**
   * Explicit IOR for the G1 control only (card tsk_d4667a3e507da70):
   * physical swap at 1.5 vs the untouched MeshStandard render. Absent,
   * the skin renders at SKIN_IOR (1.4). Must be finite when present.
   */
  ior?: number;
};

export type SkinOverrideApplied = {
  pattern: string;
  matchedMaterials: string[];
  baseColor: { url: string; size: [number, number] } | null;
  normal: { url: string; size: [number, number]; scale: number } | null;
  roughness: number | null;
  roughnessMap: { url: string; size: [number, number] } | null;
  ao: { url: string; size: [number, number]; intensity: number } | null;
  /** Index of refraction the matched skin material(s) render at. */
  ior: number;
};

/** Variant evaluator: override skin maps/scalars on matching materials (post-load, no GLB write). */
export async function applySkinOverride(root: Object3D, override: SkinOverride): Promise<SkinOverrideApplied> {
  const pattern = override.materialNameMatch ?? "mpfb_skin";
  let re: RegExp;
  try {
    re = new RegExp(pattern, "i");
  } catch {
    throw new Error(`skinOverride.materialNameMatch is not a valid regex: ${pattern}`);
  }
  if (override.ior != null && !Number.isFinite(override.ior)) {
    throw new Error(`skinOverride.ior must be finite, got ${JSON.stringify(override.ior)}`);
  }
  const loader = new TextureLoader();
  const matched: MeshStandardMaterial[] = [];
  const matchedNames: string[] = [];
  const availableNames: string[] = [];
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      if (!availableNames.includes(m.name)) availableNames.push(m.name);
      if (!re.test(m.name)) continue;
      if (m instanceof MeshStandardMaterial && !matched.includes(m)) {
        matched.push(m);
        matchedNames.push(m.name);
      }
    }
  });
  if (matched.length === 0) {
    throw new Error(`skinOverride matched no material (pattern /${pattern}/i) — refusing rather than rendering the base skin. Available materials: ${JSON.stringify(availableNames.sort((a, b) => Number(a > b) - Number(a < b)))}`);
  }
  const texSize = (t: { image?: { width?: number; height?: number } } | null): [number, number] | null =>
    t?.image?.width ? [t.image.width, t.image.height ?? t.image.width] : null;
  let baseColor: SkinOverrideApplied["baseColor"] = null;
  let normal: SkinOverrideApplied["normal"] = null;
  let roughnessMap: SkinOverrideApplied["roughnessMap"] = null;
  let ao: SkinOverrideApplied["ao"] = null;
  if (override.baseColorUrl) {
    const tex = await loader.loadAsync(override.baseColorUrl);
    tex.colorSpace = SRGBColorSpace;
    tex.flipY = false;
    baseColor = { url: override.baseColorUrl, size: texSize(tex) ?? [0, 0] };
    for (const m of matched) {
      const srcChannel = (m.map as unknown as { channel?: number } | null)?.channel ?? 0;
      (tex as unknown as { channel?: number }).channel = srcChannel;
      m.map = tex;
      m.needsUpdate = true;
    }
  }
  if (override.normalUrl) {
    const tex = await loader.loadAsync(override.normalUrl);
    tex.colorSpace = NoColorSpace;
    tex.flipY = false;
    const scale = override.normalScale ?? 1;
    normal = { url: override.normalUrl, size: texSize(tex) ?? [0, 0], scale };
    for (const m of matched) {
      const srcChannel = (m.map as unknown as { channel?: number } | null)?.channel ?? 0;
      (tex as unknown as { channel?: number }).channel = srcChannel;
      m.normalMap = tex;
      m.normalScale.set(scale, scale);
      m.needsUpdate = true;
    }
  }
  if (override.roughnessMapUrl) {
    const tex = await loader.loadAsync(override.roughnessMapUrl);
    tex.colorSpace = NoColorSpace;
    tex.flipY = false;
    roughnessMap = { url: override.roughnessMapUrl, size: texSize(tex) ?? [0, 0] };
    for (const m of matched) {
      const srcChannel = (m.map as unknown as { channel?: number } | null)?.channel ?? 0;
      (tex as unknown as { channel?: number }).channel = srcChannel;
      m.roughnessMap = tex;
      m.needsUpdate = true;
    }
  }
  let roughness: number | null = null;
  if (override.roughness != null && Number.isFinite(override.roughness)) {
    roughness = override.roughness;
    for (const m of matched) m.roughness = override.roughness;
  }
  if (override.aoMapUrl) {
    const tex = await loader.loadAsync(override.aoMapUrl);
    tex.colorSpace = NoColorSpace;
    tex.flipY = false;
    const intensity = override.aoMapIntensity ?? 1;
    ao = { url: override.aoMapUrl, size: texSize(tex) ?? [0, 0], intensity };
    for (const m of matched) {
      // aoMap shares the base-colour UV set here (same channel as map).
      const srcChannel = (m.map as unknown as { channel?: number } | null)?.channel ?? 0;
      (tex as unknown as { channel?: number }).channel = srcChannel;
      m.aoMap = tex;
      m.aoMapIntensity = intensity;
      m.needsUpdate = true;
    }
  }
  // Skin renders at SKIN_IOR: swap each matched MeshStandardMaterial for a
  // MeshPhysicalMaterial carrying ALL of its state (three r184:
  // Material.copy covers side/transparent/opacity/alphaTest/depth/blend/
  // polygonOffset/vertexColors/userData; MeshStandardMaterial.copy the
  // maps/scalars/envMap/flatShading/fog). Standard.copy resets defines to
  // {STANDARD}, so restore the constructor's {STANDARD, PHYSICAL} after
  // (MeshPhysicalMaterial.js ctor + copy()). Fresh-physical defaults are
  // effect-free (clearcoat/sheen/transmission 0; specularIntensity 1 keeps
  // F0 0.04 at ior 1.5). NOTE: next.copy(src) would be wrong here:
  // Physical.copy reads physical-only fields off the standard source.
  const ior = override.ior ?? SKIN_IOR;
  const swapped = new Map<MeshStandardMaterial, MeshPhysicalMaterial>();
  const standardCopy = MeshStandardMaterial.prototype.copy as unknown as (
    this: MeshPhysicalMaterial,
    source: MeshStandardMaterial,
  ) => void;
  for (const src of matched) {
    const next = new MeshPhysicalMaterial();
    standardCopy.call(next, src);
    next.defines = { STANDARD: "", PHYSICAL: "" };
    next.ior = ior;
    swapped.set(src, next);
  }
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    if (Array.isArray(o.material)) {
      o.material = o.material.map((m) => {
        const next = m instanceof MeshStandardMaterial ? swapped.get(m) : undefined;
        if (next) next.needsUpdate = true;
        return next ?? m;
      });
    } else if (o.material instanceof MeshStandardMaterial) {
      const next = swapped.get(o.material);
      if (next) {
        next.needsUpdate = true;
        o.material = next;
      }
    }
  });
  return { pattern, matchedMaterials: matchedNames, baseColor, normal, roughness, roughnessMap, ao, ior };
}

/** One material slot in the loaded scene (mesh x material). */
export type MaterialInventoryEntry = {
  mesh: string;
  material: string;
  type: string;
  color: string;
  roughness: number | null;
  metalness: number | null;
  hasBaseColorMap: boolean;
  baseColorMapSize: [number, number] | null;
  vertexCount: number;
};

/** Every material slot in the scene: mesh/material names, type, scalars, map presence/size, mesh vertex count. */
export function collectMaterialInventory(root: Object3D): MaterialInventoryEntry[] {
  const out: MaterialInventoryEntry[] = [];
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const vertexCount = o.geometry?.getAttribute("position")?.count ?? 0;
    for (const m of mats) {
      if (!m) continue;
      const std = m as MeshStandardMaterial;
      const map = (std as unknown as { map?: { image?: { width?: number; height?: number } } }).map;
      out.push({
        mesh: o.name,
        material: m.name,
        type: m.type,
        color: `#${std.color?.getHexString() ?? "000000"}`,
        roughness: typeof std.roughness === "number" ? std.roughness : null,
        metalness: typeof std.metalness === "number" ? std.metalness : null,
        hasBaseColorMap: map != null,
        baseColorMapSize: map?.image?.width ? [map.image.width, map.image.height ?? map.image.width] : null,
        vertexCount,
      });
    }
  });
  return out;
}
