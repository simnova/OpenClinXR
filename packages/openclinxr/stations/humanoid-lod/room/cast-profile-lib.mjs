// Pure helpers for cast-profile.mjs. No filesystem or argv access here, so
// tests can import these functions without running the CLI.

export const MAX_TEXTURE_CAP = 16384;
export const FACE_REGION_NAME = "face";
export const CAST_PROFILE_USAGE = "Usage: node cast-profile.mjs <glb> <out.json> "
  + "[--selective-texture-cap <px>] [--selective-room-texture-cap <px>] "
  + "[--selective-approach-texture-cap <px>] [--face-region]";

// "face" as a word (or "facial"), so an unrelated name containing the letters
// f-a-c-e inside a larger word does not classify as a face material.
const facePattern = /(^|[^a-z])face([^a-z]|$)|facial/i;

/** Classify a material name. Over-protection is the safe direction: a garment
 *  texture kept at source resolution only costs bytes, never fidelity. */
export function classifyMaterialName(name) {
  const n = typeof name === "string" ? name : "";
  const isSkin = /skin/i.test(n);
  const isFace = facePattern.test(n);
  const isEye = /eye/i.test(n);
  const isEyebrow = /eyebrow/i.test(n);
  const isEyelash = /eyelash/i.test(n);
  const isTeeth = /teeth|tooth/i.test(n);
  const isTongue = /tongue/i.test(n);
  const isHair = /hair/i.test(n) && !isEyebrow && !isEyelash;
  return {
    name: n,
    isSkin,
    isFace,
    isEye,
    isEyebrow,
    isEyelash,
    isTeeth,
    isTongue,
    isHair,
    // Skin and facial-detail textures are never texture-reduced.
    protectTexture: isSkin || isFace || isEye || isEyebrow || isEyelash || isTeeth || isTongue,
    // Wholly-inside-the-face-region materials (Tara profile fullMaterialNames).
    isFullFaceDetail: isEye || isEyebrow || isEyelash || isTeeth || isTongue,
  };
}

/** Material names referenced by mesh primitives, in first-use order. */
export function collectUsedMaterialNames(doc) {
  const used = new Set((doc?.meshes ?? []).flatMap((mesh) =>
    (mesh.primitives ?? []).map((primitive) => doc.materials?.[primitive.material]?.name).filter(Boolean)));
  return [...used];
}

function textureSourceImages(doc, textureIndex) {
  const texture = doc?.textures?.[textureIndex];
  if (!texture) return [];
  return [texture.source, ...Object.values(texture.extensions ?? {}).map((x) => x?.source)]
    .filter(Number.isInteger);
}

/** Sorted image indices referenced by one material object, including
 *  extension textures such as the skin-shade detail normal. */
export function materialImageIndices(doc, material) {
  const images = new Set();
  function walk(value) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      if (key.endsWith("Texture") && Number.isInteger(item?.index)) {
        for (const id of textureSourceImages(doc, item.index)) images.add(id);
      } else walk(item);
    }
  }
  walk(material);
  return [...images].sort((a, b) => a - b);
}

/** Every image used by a protected (skin/face/eye/brow/lash/teeth/tongue)
 *  material. An image shared with a garment material stays protected:
 *  reducing it would reduce the skin detail too. */
export function protectedTextureImageIndices(doc) {
  const keep = new Set();
  for (const material of doc?.materials ?? []) {
    if (!classifyMaterialName(material?.name).protectTexture) continue;
    for (const id of materialImageIndices(doc, material)) keep.add(id);
  }
  return [...keep].filter((id) => Number.isInteger(id) && doc.images?.[id]).sort((a, b) => a - b);
}

function checkedTextureCap(cap) {
  if (cap === undefined || cap === null || cap === 0) return null;
  if (!Number.isInteger(cap) || cap < 1 || cap > MAX_TEXTURE_CAP) {
    throw new Error(`Invalid selective texture cap ${cap}: expected an integer 1..${MAX_TEXTURE_CAP} px `
      + "(0 or omit for no cap)");
  }
  return cap;
}

/** Normalize a selective cap (single px value for both tiers, or per-tier
 *  { room, approach }) to per-tier caps, where null means no cap. */
export function normalizeSelectiveTextureCap(value) {
  if (value === undefined || value === null) return { room: null, approach: null };
  if (typeof value === "number") {
    const cap = checkedTextureCap(value);
    return { room: cap, approach: cap };
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    return { room: checkedTextureCap(value.room), approach: checkedTextureCap(value.approach) };
  }
  throw new Error(`Invalid selective texture cap ${value}: expected a pixel number or { room, approach }`);
}

export function stemFromSourcePath(source) {
  const base = String(source ?? "").split(/[\\/]/).pop() ?? "";
  return base.replace(/\.glb$/i, "") || "cast";
}

function primitiveBounds(doc, materialNameSet) {
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (const mesh of doc?.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const name = doc.materials?.[primitive.material]?.name;
      if (!name || !materialNameSet.has(name)) continue;
      const accessor = doc.accessors?.[primitive.attributes?.POSITION];
      if (!Array.isArray(accessor?.min) || !Array.isArray(accessor?.max)) continue;
      for (let c = 0; c < 3; c++) {
        min[c] = Math.min(min[c], accessor.min[c]);
        max[c] = Math.max(max[c], accessor.max[c]);
      }
      found = true;
    }
  }
  return found ? { min, max } : null;
}

function padBounds({ min, max }) {
  const paddedMin = [];
  const paddedMax = [];
  for (let c = 0; c < 3; c++) {
    const pad = Math.max(0.06, (max[c] - min[c]) * 0.25);
    paddedMin.push(min[c] - pad);
    paddedMax.push(max[c] + pad);
  }
  return { min: paddedMin, max: paddedMax };
}

// Head slab of a whole-body skin bounds: the top quarter of the height,
// centred horizontally. Only used when no eye/teeth/tongue/brow/lash
// primitive bounds are available to derive the face box from.
function headSlabBounds({ min, max }) {
  const span = max.map((value, c) => value - min[c]);
  const centre = min.map((value, c) => value + span[c] / 2);
  return {
    min: [centre[0] - span[0] * 0.3, max[1] - span[1] * 0.25, centre[2] - span[2] * 0.3],
    max: [centre[0] + span[0] * 0.3, max[1], centre[2] + span[2] * 0.3],
  };
}

const floor4 = (value) => Math.floor(value * 10000) / 10000;
const ceil4 = (value) => Math.ceil(value * 10000) / 10000;

/** The `face` region for room/build.mjs and the station build.mjs, derived
 *  from the GLB head/face materials. Returns null when no matching material
 *  exists (or no usable bounds), so callers emit no region instead of failing. */
export function buildFaceRegion(doc) {
  const used = collectUsedMaterialNames(doc);
  const materialNames = used.filter((name) => {
    const kind = classifyMaterialName(name);
    return kind.isSkin || kind.isFace;
  });
  const fullMaterialNames = used.filter((name) => classifyMaterialName(name).isFullFaceDetail);
  if (!materialNames.length && !fullMaterialNames.length) return null;

  const skinBounds = materialNames.length ? primitiveBounds(doc, new Set(materialNames)) : null;
  const fullBounds = fullMaterialNames.length ? primitiveBounds(doc, new Set(fullMaterialNames)) : null;
  let box = fullBounds ? padBounds(fullBounds) : skinBounds ? headSlabBounds(skinBounds) : null;
  if (!box) return null;
  if (skinBounds) {
    box = {
      min: box.min.map((value, c) => Math.max(value, skinBounds.min[c])),
      max: box.max.map((value, c) => Math.min(value, skinBounds.max[c])),
    };
  }
  const min = box.min.map(floor4);
  const max = box.max.map(ceil4);
  if (!min.every((value, c) => value < max[c])) return null;
  const region = {
    name: FACE_REGION_NAME,
    min,
    max,
    feather: min.map((value, c) => floor4((max[c] - value) * 0.15)),
  };
  if (materialNames.length) region.materialNames = materialNames;
  if (fullMaterialNames.length) region.fullMaterialNames = fullMaterialNames;
  return region;
}

/** Build the cast tier profile. With no selective cap this is the shipped
 *  default: textureMax 0 in both tiers (full source resolution for the
 *  server-side OpenCloudXR Mac render) and no regions. A selective cap
 *  lowers only the tier textureMax; protected images are always kept. */
export function buildCastProfile(doc, options = {}) {
  const { stem = "cast", selectiveTextureCap = null, faceRegion = false } = options ?? {};
  const caps = normalizeSelectiveTextureCap(selectiveTextureCap);
  const names = collectUsedMaterialNames(doc);
  const decimate = names.filter((n) => !/eye(?!brow|lash)|teeth|tongue/i.test(n));
  const hair = names.filter((n) => /hair/i.test(n) && !/eyebrow|eyelash/i.test(n));
  const lash = names.filter((n) => /eyelash/i.test(n));
  const brow = names.filter((n) => /eyebrow/i.test(n));
  const by = (r) => ({ ...Object.fromEntries(hair.map((n) => [n, r])), ...Object.fromEntries(brow.map((n) => [n, 1])) });
  const keep = caps.room || caps.approach ? protectedTextureImageIndices(doc) : null;
  const room = {
    textureMax: caps.room ?? 0,
    retainRatio: 0.15,
    errorLimit: 0.01,
    decimateMaterialNames: decimate,
    ...(lash.length ? { dropMaterialNames: lash } : {}),
    retainRatioByMaterial: by(0.6),
    keepMorphTargetNames: ["mouth-open", "eye-left-closure", "eye-right-closure", "eye-left-slit", "eye-right-slit"],
  };
  if (keep && caps.room) room.textureKeepImageIndices = [...keep];
  const approach = {
    textureMax: caps.approach ?? 0,
    retainRatio: 0.2,
    errorLimit: 0.01,
    decimateMaterialNames: decimate,
    retainRatioByMaterial: by(0.8),
    compactVertices: false,
  };
  if (keep && caps.approach) approach.textureKeepImageIndices = [...keep];
  const region = faceRegion ? buildFaceRegion(doc) : null;
  return {
    regions: region ? [region] : [],
    // Hold skin and garment rows that come within 2 x errorLimit of each other in a runtime pose (cloth-cover.mjs):
    // decimating them pushed Robert Hayes's chest and Kevin's upper sleeve skin through the cloth (lod gate 2026-12-16).
    clothContact: { stem },
    tiers: { room, approach },
  };
}

function parseCapValue(raw, flag) {
  if (!/^(0|[1-9]\d*)$/.test(raw)) {
    throw new Error(`Invalid value for ${flag}: ${raw} (expected an integer pixel cap)\n${CAST_PROFILE_USAGE}`);
  }
  const cap = Number(raw);
  if (cap > MAX_TEXTURE_CAP) {
    throw new Error(`Invalid value for ${flag}: ${raw} (expected at most ${MAX_TEXTURE_CAP} px)\n${CAST_PROFILE_USAGE}`);
  }
  return cap;
}

/** Parse the cast-profile CLI arguments. The first two positional arguments
 *  are <glb> and <out.json>, as rebuild-shipped.mjs has always called it. */
export function parseCastProfileArgs(argv) {
  const positionals = [];
  let faceRegion = false;
  let both = null;
  let room = null;
  let approach = null;
  let hasBoth = false;
  let hasRoom = false;
  let hasApproach = false;
  const args = [...(argv ?? [])];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inlineValue = eq > 0 ? arg.slice(eq + 1) : undefined;
    if (flag === "--face-region" && inlineValue === undefined) {
      faceRegion = true;
    } else if (flag === "--selective-texture-cap" || flag === "--selective-room-texture-cap"
      || flag === "--selective-approach-texture-cap") {
      const raw = inlineValue ?? args[++i];
      if (raw === undefined) throw new Error(`Missing value for ${flag}\n${CAST_PROFILE_USAGE}`);
      const cap = parseCapValue(raw, flag);
      if (flag === "--selective-texture-cap") { both = cap; hasBoth = true; }
      else if (flag === "--selective-room-texture-cap") { room = cap; hasRoom = true; }
      else { approach = cap; hasApproach = true; }
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option ${arg}\n${CAST_PROFILE_USAGE}`);
    } else {
      positionals.push(arg);
    }
  }
  if (positionals.length !== 2) {
    throw new Error(`${CAST_PROFILE_USAGE}\nExpected exactly <glb> and <out.json>, `
      + `got ${positionals.length} positional argument(s).`);
  }
  const [source, out] = positionals;
  const caps = normalizeSelectiveTextureCap({
    room: hasRoom ? room : hasBoth ? both : null,
    approach: hasApproach ? approach : hasBoth ? both : null,
  });
  return {
    source,
    out,
    stem: stemFromSourcePath(source),
    faceRegion,
    selectiveTextureCap: caps.room || caps.approach ? caps : null,
  };
}
