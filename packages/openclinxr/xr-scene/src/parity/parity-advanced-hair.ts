/**
 * A22 S2: opt-in capture-only advanced three.js hair mode over the frozen
 * canonical children (parity-canonical.ts). The shipped strand mesh is
 * hidden; this module draws camera-facing ribbons at PHYSICAL fibre width
 * (no minimum-width clamp, no 3x coverage boost, no discard, no root-depth
 * offset) with a Marschner/Chiang-style fibre model: longitudinal Gaussian
 * R / TT / TRT lobes, azimuthal Fresnel (IOR 1.55), absorption-tinted
 * transmission, HDRI env sampling along the reflected / transmitted /
 * internally-reflected directions, a key directional from the HDRI bright
 * region, and per-point self-shadow transmittance from the directional
 * deep-opacity grid (parity-canonical.ts). Rendered linear HDR into the
 * parity SSAA 4x target; the common display transform is the pipeline's
 * AgX screen pass (no independent exposure).
 *
 * This is a measurement harness, not a production shader: production
 * strand-hair.ts is untouched and this path runs only from a parity spec
 * carrying `advancedHair`.
 */

import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  DoubleSide,
  GLSL3,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  RepeatWrapping,
  ShaderMaterial,
  type Object3D,
  type Scene,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import {
  computeOpticalDepth,
  parseCanonicalHair,
  transmittanceFromOd,
} from "./parity-canonical.js";
import {
  brightestFromLuminance,
  hdrLuminanceHalfRgba,
  keyLightFromLuminance,
} from "./parity-hdri-scan.js";

export type AdvancedHairSpec = {
  /** URL of the canonical CXRC binary (served beside the app, temp file). */
  canonicalUrl: string;
  /** Self-shadow ablation control (default true). */
  selfShadow?: boolean;
  /** Transmission (TT+TRT) ablation control (default true). */
  transmission?: boolean;
  /** Flat yellow hair-ID over a black body (hair-only coverage mask). */
  flatHair?: boolean;
  /** Hair colour (sRGB hex); defaults to the strand-hair.json attachment colour. */
  color?: string;
  /** Equirect HDRI URL; defaults to rigOverride.hdri.url. */
  hdriUrl?: string;
  /** Longitudinal roughness (Chiang beta_u, rad) for the R lobe. */
  roughnessLongitudinal?: number;
  /** Azimuthal roughness (beta_v, rad). */
  roughnessAzimuthal?: number;
  /** A23 synthetic-fixture control: build ribbons in reverse child order (draw-order stability probe). */
  reverseOrder?: boolean;
};

export type AdvancedHairReadback = {
  canonicalUrl: string;
  childCount: number;
  pointsPerChild: number;
  segments: number;
  bodyProjectionApplied: boolean;
  radiusMinM: number;
  radiusMaxM: number;
  selfShadow: boolean;
  transmission: boolean;
  flatHair: boolean;
  ior: number;
  roughnessLongitudinal: number;
  roughnessAzimuthal: number;
  opticalDepth: {
    cellM: number; qext: number; odMin: number; odMax: number; odMean: number;
    transmittanceMin: number; transmittanceMax: number;
  };
  directionalSamples: { keyLight: 1; envTapsPerPixel: 4 };
  keyIntensity: number;
  keySolidAngleSr: number;
  vertexCount: number;
  indexCount: number;
  displayTransform: "AgX (parity SSAA screen pass, exposure from spec)";
  /** A23: active render-target size actually used for pixel-space ribbon widths (5120x4000 in the SSAA pass). */
  drawSizePx: [number, number];
  /** A23: opaque geometric occupancy (no projected-width alpha, depth-tested + depth-writing). */
  occupancy: "opaque-depth-tested";
  keyBrightestCol: number;
  keyBrightestRowTop: number;
  keyBrightestDir: [number, number, number];
};

const VERTEX = /* glsl */ `
uniform vec2 uDrawSize;
in vec3 aTangent;
in float aRadius;
in float aT;
in float aSide;
in float aShadowT;
in float aBodyOcc;
in float aTint;
out vec3 vWorldPos;
out vec3 vTangentW;
out vec3 vViewDirW;
out float vT;
out float vShadowT;
out float vBodyOcc;
out float vTint;
void main() {
  vec3 p = position;
  vec3 tw = normalize(aTangent);
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  vec4 clipC = projectionMatrix * mvPosition;
  vec4 clipA = projectionMatrix * (modelViewMatrix * vec4(p - tw * 0.002, 1.0));
  vec4 clipB = projectionMatrix * (modelViewMatrix * vec4(p + tw * 0.002, 1.0));
  vec2 sA = clipA.xy / max(clipA.w, 1e-4) * uDrawSize;
  vec2 sB = clipB.xy / max(clipB.w, 1e-4) * uDrawSize;
  vec2 dir = sB - sA;
  float dl = length(dir);
  dir = dl > 1e-6 ? dir / dl : vec2(0.0, 1.0);
  vec2 perp = vec2(-dir.y, dir.x);
  float focalPx = projectionMatrix[1][1] * 0.5 * uDrawSize.y;
  float denom = max(-mvPosition.z, 1e-4);
  float pxWidth = (2.0 * aRadius) * focalPx / denom;
  // A23: pxWidth sizes the ribbon GEOMETRY only. It must not also become the
  // blending alpha (A22 double-applied coverage: true-width ribbons blended
  // at ~native-px width as alpha). Occupancy is opaque + depth-tested.
  clipC.xy += perp * (aSide * (pxWidth / uDrawSize)) * clipC.w;
  vWorldPos = p;
  vTangentW = tw;
  vViewDirW = normalize(cameraPosition - p);
  vT = aT;
  vShadowT = aShadowT;
  vBodyOcc = aBodyOcc;
  vTint = aTint;
  gl_Position = clipC;
}
`;

const FRAGMENT = /* glsl */ `
layout(location = 0) out highp vec4 pc_fragColor;
uniform vec3 uAlbedo;
uniform sampler2D uEnvTex;
uniform vec3 uLightDirW;
uniform float uKeyIntensity;
uniform float uIor;
uniform float uBetaL;
uniform float uBetaN;
uniform float uSelfShadowOn;
uniform float uTransmissionOn;
uniform float uFlatHair;
in vec3 vWorldPos;
in vec3 vTangentW;
in vec3 vViewDirW;
in float vT;
in float vShadowT;
in float vBodyOcc;
in float vTint;
vec3 envSample(vec3 dir) {
  vec2 euv = vec2(atan(dir.z, dir.x) * 0.15915494309 + 0.5,
                  0.5 - asin(clamp(dir.y, -1.0, 1.0)) * 0.31830988618);
  return texture(uEnvTex, euv).rgb;
}
float gaussLobe(float theta, float shift, float beta) {
  float d = theta - shift;
  return exp(-(d * d) / (2.0 * beta * beta)) / (sqrt(6.28318530718) * beta);
}
void main() {
  if (uFlatHair > 0.5) {
    // A23 matched coverage: white unlit fibres, alpha 1 (linear coverage
    // is the rasterized occupancy after SSAA reconstruction, not a
    // display-space yellow extraction).
    pc_fragColor = vec4(vec3(1.0, 1.0, 1.0), 1.0);
    return;
  }
  vec3 T = normalize(vTangentW);
  vec3 V = normalize(vViewDirW);
  vec3 N = normalize(cross(T, V));
  if (dot(N, V) < 0.0) N = -N;
  vec3 B = normalize(cross(T, N));
  vec3 albedo = uAlbedo * (0.88 + 0.24 * vTint);
  float selfT = mix(1.0, clamp(vShadowT, 0.0, 1.0), uSelfShadowOn);
  float ambientT = mix(1.0, sqrt(clamp(vShadowT, 0.0, 1.0)), uSelfShadowOn);
  vec3 L = normalize(uLightDirW);
  vec3 H = normalize(L + V);
  float th = acos(clamp(dot(T, H), -1.0, 1.0));
  vec3 Hp = H - T * dot(H, T);
  float hpl = length(Hp);
  vec3 Hn = hpl > 1e-6 ? Hp / hpl : N;
  float phi = acos(clamp(dot(N, Hn), -1.0, 1.0));
  float betaNt = max(uBetaN, 0.02);
  float azim = exp(-(phi * phi) / (2.0 * betaNt * betaNt));
  float sinPhi = abs(sin(phi));
  float f0 = pow((uIor - 1.0) / (uIor + 1.0), 2.0);
  float fres = f0 + (1.0 - f0) * pow(1.0 - abs(dot(N, H)), 5.0);
  // Chiang-style longitudinal shifts (rad): R at the cuticle tilt, TT forward
  // through the fibre, TRT between. eta refraction gives asin(1/eta)=0.70.
  float lobeR = gaussLobe(th, 0.0349, uBetaL);
  float lobeTT = gaussLobe(th, 1.744, uBetaL * 1.4);
  float lobeTRT = gaussLobe(th, 1.35, uBetaL * 1.7);
  vec3 Rdir = reflect(-V, N);
  vec3 Tdir = refract(-V, N, 1.0 / uIor);
  if (dot(Tdir, Tdir) < 1e-6) Tdir = -V;
  vec3 TTdir = normalize(-Tdir - T * dot(-Tdir, T));
  vec3 TRTdir = normalize(Rdir - T * dot(Rdir, T) * 2.0);
  vec3 transTint = pow(max(albedo, vec3(1e-4)), vec3(0.6));
  float ndl = clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0);
  vec3 diffuse = albedo * (envSample(N) * 0.35 + uKeyIntensity * ndl * vec3(0.35)) * ambientT * vBodyOcc;
  vec3 R = fres * lobeR * azim * envSample(normalize(Rdir)) * selfT;
  vec3 TT = uTransmissionOn * (1.0 - fres) * lobeTT * azim * envSample(TTdir) * transTint * selfT;
  vec3 TRT = uTransmissionOn * fres * lobeTRT * envSample(TRTdir) * transTint * sqrt(selfT);
  vec3 keySpec = uKeyIntensity * (fres * lobeR + uTransmissionOn * lobeTT * transTint) * azim * selfT * 0.25;
  float rootAO = mix(0.75, 1.0, smoothstep(0.0, 0.35, vT));
  vec3 rgb = (diffuse * 0.31831 + R * 0.31831 + TT * 0.31831 + TRT * 0.31831 + keySpec * 0.31831) * rootAO;
  // A23: opaque occupancy — transmission stays inside the fibre scattering
  // terms above (TT/TRT lobes), separate from geometric coverage.
  pc_fragColor = vec4(rgb, 1.0);
}
`;

/** HDRI bright-region solid angle + key intensity (radiance x solid angle), measured from texels. A23: shared RGBA-stride-4 scan. */
export function keyLightFromHdr(data: Uint16Array, width: number, height: number): { intensity: number; solidAngleSr: number; brightestLum: number; brightestCol: number; brightestRowTop: number; brightestDir: [number, number, number] } {
  const lums = hdrLuminanceHalfRgba(data, width, height);
  const bright = brightestFromLuminance(lums, width, height);
  const key = keyLightFromLuminance(lums, width, height);
  return { ...key, brightestCol: bright.col, brightestRowTop: bright.rowTop, brightestDir: bright.dir };
}

/**
 * A23: pixel-space draw size from the ACTIVE render target (the 5120x4000
 * SSAA hires target), falling back to the drawing buffer only for direct
 * canvas renders. A22 used getDrawingBufferSize() unconditionally, i.e.
 * the 1280x1000 canvas during the hires pass — wrong by the SSAA scale.
 */
export function resolveDrawSizePx(
  renderTargetSize: { width: number; height: number } | null,
  drawingBufferSize: { width: number; height: number },
): [number, number] {
  const s = renderTargetSize ?? drawingBufferSize;
  return [Math.max(1, Math.round(s.width)), Math.max(1, Math.round(s.height))];
}

/** A23 material factory (exported for the regression test): opaque, depth-tested, depth-writing. */
export function createAdvancedHairMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    glslVersion: GLSL3,
    transparent: false,
    depthWrite: true,
    depthTest: true,
    side: DoubleSide,
  });
}

export const ADVANCED_HAIR_VERTEX_SRC = VERTEX;
export const ADVANCED_HAIR_FRAGMENT_SRC = FRAGMENT;

export async function installAdvancedHair(args: {
  scene: Scene;
  root: Object3D;
  strandObject: Object3D | null;
  bodyGlb: string;
  spec: AdvancedHairSpec;
  hdriUrl: string | null;
  brightestDir: [number, number, number];
  renderer: WebGLRenderer;
}): Promise<{ readback: AdvancedHairReadback; object: Object3D }> {
  const { scene, root, strandObject, spec } = args;
  const hdriUrl = spec.hdriUrl ?? args.hdriUrl;
  if (!hdriUrl) throw new Error("advancedHair requires an HDRI url (rigOverride.hdri.url) — refusing");

  const canRes = await fetch(spec.canonicalUrl);
  if (!canRes.ok) throw new Error(`advancedHair: ${spec.canonicalUrl} answered ${canRes.status} — refusing`);
  const hair = parseCanonicalHair(await canRes.arrayBuffer());

  // attachment colour (same index the shipped loader resolves)
  let colorHex = spec.color ?? "";
  if (!colorHex) {
    const idxRes = await fetch("/generated-humanoids/strand-hair.json");
    if (!idxRes.ok) throw new Error("advancedHair: strand-hair.json fetch failed — refusing");
    const index = (await idxRes.json()) as Record<string, { color?: string }>;
    const actorFile = (args.bodyGlb.split("/").pop() ?? "").replace(".motion-bind.glb", ".glb");
    colorHex = index[actorFile]?.color ?? "";
    if (!colorHex) throw new Error(`advancedHair: no attachment colour for ${actorFile} — refusing`);
  }

  const hdrTexture = await new HDRLoader().loadAsync(hdriUrl);
  hdrTexture.flipY = false;
  hdrTexture.minFilter = LinearFilter;
  hdrTexture.magFilter = LinearFilter;
  hdrTexture.wrapS = RepeatWrapping;
  hdrTexture.wrapT = ClampToEdgeWrapping;
  hdrTexture.needsUpdate = true;
  const hdrData = (hdrTexture.image as { data?: Uint16Array; width: number; height: number });
  const key = hdrData.data ? keyLightFromHdr(hdrData.data, hdrData.width, hdrData.height) : { intensity: 1, solidAngleSr: 0, brightestLum: 0, brightestCol: -1, brightestRowTop: -1, brightestDir: args.brightestDir };

  const odResult = computeOpticalDepth(hair, args.brightestDir);
  const shadowT = transmittanceFromOd(odResult.od, 1);
  let tMin = Infinity, tMax = -Infinity;
  for (const v of shadowT) { tMin = Math.min(tMin, v); tMax = Math.max(tMax, v); }

  const { childCount, pointsPerChild } = hair;
  const nPts = childCount * pointsPerChild;
  const vertCount = childCount * (pointsPerChild - 1) * 4;
  const positions = new Float32Array(vertCount * 3);
  const tangents = new Float32Array(vertCount * 3);
  const radiusAttr = new Float32Array(vertCount);
  const tAttr = new Float32Array(vertCount);
  const sideAttr = new Float32Array(vertCount);
  const shadowAttr = new Float32Array(vertCount);
  const occAttr = new Float32Array(vertCount);
  const tintAttr = new Float32Array(vertCount);
  const indices = new Uint32Array(childCount * (pointsPerChild - 1) * 6);
  const rec = hair.records;
  const pt = (c: number, j: number, out: [number, number, number]): void => {
    const b = (c * pointsPerChild + j) * 5;
    out[0] = rec[b] as number; out[1] = rec[b + 1] as number; out[2] = rec[b + 2] as number;
  };
  const pa: [number, number, number] = [0, 0, 0], pb: [number, number, number] = [0, 3 - 3, 0];
  let v = 0; let ii = 0;
  const childOrder = Array.from({ length: childCount }, (_, i) => (spec.reverseOrder === true ? childCount - 1 - i : i));
  for (const c of childOrder) {
    const tint = (((c + 1) * 2654435761) >>> 0) / 4294967296;
    for (let j = 0; j < pointsPerChild - 1; j++) {
      const base = v;
      for (let k = 0; k < 2; k++) {
        const jj = j + k;
        pt(c, jj, pa);
        pt(c, Math.max(jj - 1, 0), pb);
        const nb: [number, number, number] = [0, 0, 0]; pt(c, Math.min(jj + 1, pointsPerChild - 1), nb);
        let tx = nb[0] - pb[0], ty = nb[1] - pb[1], tz = nb[2] - pb[2];
        const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
        const rb = (c * pointsPerChild + jj) * 5;
        for (let sIdx = 0; sIdx < 2; sIdx++) {
          positions[v * 3] = pa[0]; positions[v * 3 + 1] = pa[1]; positions[v * 3 + 2] = pa[2];
          tangents[v * 3] = tx; tangents[v * 3 + 1] = ty; tangents[v * 3 + 2] = tz;
          radiusAttr[v] = rec[rb + 3] as number;
          tAttr[v] = pointsPerChild > 1 ? jj / (pointsPerChild - 1) : 0;
          sideAttr[v] = sIdx === 0 ? -1 : 1;
          shadowAttr[v] = shadowT[c * pointsPerChild + jj] as number;
          occAttr[v] = rec[rb + 4] as number;
          tintAttr[v] = tint;
          v += 1;
        }
      }
      indices[ii++] = base; indices[ii++] = base + 1; indices[ii++] = base + 2;
      indices[ii++] = base + 1; indices[ii++] = base + 3; indices[ii++] = base + 2;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aTangent", new BufferAttribute(tangents, 3));
  geometry.setAttribute("aRadius", new BufferAttribute(radiusAttr, 1));
  geometry.setAttribute("aT", new BufferAttribute(tAttr, 1));
  geometry.setAttribute("aSide", new BufferAttribute(sideAttr, 1));
  geometry.setAttribute("aShadowT", new BufferAttribute(shadowAttr, 1));
  geometry.setAttribute("aBodyOcc", new BufferAttribute(occAttr, 1));
  geometry.setAttribute("aTint", new BufferAttribute(tintAttr, 1));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();

  const material = createAdvancedHairMaterial();
  material.name = "parity_advanced_hair";
  const albedo = new Color(colorHex);
  material.uniforms["uDrawSize"] = { value: new Vector2(2, 2) };
  material.uniforms["uAlbedo"] = { value: albedo };
  material.uniforms["uEnvTex"] = { value: hdrTexture };
  material.uniforms["uLightDirW"] = { value: new Vector3(...args.brightestDir).normalize() };
  material.uniforms["uKeyIntensity"] = { value: key.intensity };
  material.uniforms["uIor"] = { value: 1.55 };
  material.uniforms["uBetaL"] = { value: spec.roughnessLongitudinal ?? 0.18 };
  material.uniforms["uBetaN"] = { value: spec.roughnessAzimuthal ?? 0.3 };
  material.uniforms["uSelfShadowOn"] = { value: spec.selfShadow === false ? 0 : 1 };
  material.uniforms["uTransmissionOn"] = { value: spec.transmission === false ? 0 : 1 };
  material.uniforms["uFlatHair"] = { value: spec.flatHair === true ? 1 : 0 };

  const mesh = new Mesh(geometry, material);
  mesh.name = "parity_advanced_hair_mesh";
  mesh.frustumCulled = false;
  const drawSize = material.uniforms["uDrawSize"]?.value as Vector2;
  const drawSizePx: [number, number] = [2, 2];
  mesh.onBeforeRender = (renderer) => {
    // A23: active render-target dimensions (SSAA hires 5120x4000), not the
    // 1280x1000 canvas drawing buffer.
    const rt = renderer.getRenderTarget();
    const db = renderer.getDrawingBufferSize(new Vector2());
    const [w, h] = resolveDrawSizePx(
      rt ? { width: rt.width, height: rt.height } : null,
      { width: db.x, height: db.y },
    );
    drawSize.set(w, h);
    drawSizePx[0] = w; drawSizePx[1] = h;
  };
  const group = new Group();
  group.name = "parity_advanced_hair";
  group.add(mesh);
  scene.add(group);

  // Hide shipped strands + scalp tint (matched Cycles has no scalp mesh).
  if (strandObject) {
    strandObject.traverse((o) => { if ((o as Mesh).isMesh) o.visible = false; });
  }
  if (spec.flatHair === true) {
    // A23 matched coverage: white unlit fibres over a black OPAQUE body
    // (body depth retained so strands behind the body are occluded exactly
    // as in Cycles); brows, lashes, card hair and scalp tint are EXCLUDED
    // (hidden, not blackened occluders).
    const black = new MeshBasicMaterial({ color: 0x000000, toneMapped: false });
    black.name = "parity_advanced_mask_body";
    scene.background = new Color(0x000000);
    const excluded = (m: { name?: string } | undefined): boolean =>
      !!m?.name && (/eyebrow|eyelash/i.test(m.name) || /fitted_hair_toigo/i.test(m.name));
    const excludedMesh = (o: Object3D): boolean => {
      const meshObj = o as Mesh;
      const mats = Array.isArray(meshObj.material) ? meshObj.material : [meshObj.material];
      return mats.some((m) => excluded(m as { name?: string })) || /eyebrow|eyelash/i.test(o.name);
    };
    root.traverse((o) => {
      if (!(o as Mesh).isMesh) return;
      // Skip the hidden shipped strand group: recompiling its material would
      // destroy the guide-texture uniforms the capture driver reads back.
      let anc: Object3D | null = o.parent;
      let inStrand = false;
      while (anc) { if (anc.name === "strand_hair") { inStrand = true; break; } anc = anc.parent; }
      if (inStrand) return;
      if (excludedMesh(o)) { o.visible = false; return; }
      (o as Mesh).material = black;
    });
  }

  let rMin = Infinity, rMax = -Infinity;
  for (let i = 3; i < rec.length; i += 5) { const r = rec[i] as number; rMin = Math.min(rMin, r); rMax = Math.max(rMax, r); }
  const readback: AdvancedHairReadback = {
    canonicalUrl: spec.canonicalUrl,
    childCount, pointsPerChild, segments: hair.segments,
    bodyProjectionApplied: hair.bodyProjectionApplied,
    radiusMinM: rMin, radiusMaxM: rMax,
    selfShadow: spec.selfShadow !== false,
    transmission: spec.transmission !== false,
    flatHair: spec.flatHair === true,
    ior: 1.55,
    roughnessLongitudinal: spec.roughnessLongitudinal ?? 0.18,
    roughnessAzimuthal: spec.roughnessAzimuthal ?? 0.3,
    opticalDepth: {
      cellM: odResult.settings.effectiveCellM, qext: odResult.settings.qext,
      odMin: odResult.odMin, odMax: odResult.odMax, odMean: odResult.odMean,
      transmittanceMin: tMin, transmittanceMax: tMax,
    },
    directionalSamples: { keyLight: 1, envTapsPerPixel: 4 },
    keyIntensity: key.intensity, keySolidAngleSr: key.solidAngleSr,
    vertexCount: vertCount, indexCount: indices.length,
    displayTransform: "AgX (parity SSAA screen pass, exposure from spec)",
    drawSizePx,
    occupancy: "opaque-depth-tested",
    keyBrightestCol: key.brightestCol,
    keyBrightestRowTop: key.brightestRowTop,
    keyBrightestDir: [key.brightestDir[0] as number, key.brightestDir[1] as number, key.brightestDir[2] as number],
  };
  group.userData["advancedHairReadback"] = readback;
  void nPts;
  return { readback, object: group };
}
