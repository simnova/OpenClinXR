/** Renderer wiring: LOD switching with hysteresis, physics flags, dispose. */

import type { WebGLRenderer } from "three";
import {
  AmbientLight,
  Color,
  type Data3DTexture,
  type DataTexture,
  DataUtils,
  HalfFloatType,
  Object3D,
  PerspectiveCamera,
  Scene,
  UnsignedByteType,
  type Vector2,
  type Vector4,
} from "three";
import { describe, expect, it } from "vitest";
import { distanceForProjectedPx } from "../lod/select-lod-tier.js";
import {
  analyticCapsuleVisibility,
  analyticSkullVisibility,
  BODY_OCCLUSION_FLOOR,
  directionalAmbientTerm,
  hemisphereRadianceForDirection,
  lobeCentreDirection,
  createStrandHair,
  encodeHairOcclusionGrid,
  HAIR_OCCLUSION_TEXEL_TYPE,
  HAIR_TRANSMITTANCE_CAP,
  hairlineDensity,
  isScalpBoundShortHair,
  maxRestGuideArcM,
  ROOT_AO_FLOOR,
  rootCoverage,
  sha1HexSync,
  SCALP_BOUND_MAX_GUIDE_ARC_M,
} from "./strand-hair.js";
import { resolveFibreMaterialFromPigment } from "./fibre-material.js";
import { parseStrandHair } from "./strand-hair-file.js";
import { deriveStrandHairLodProjection } from "./strand-hair-lod.js";

function tinyFile(skull = true, midPhysics = false, childWidthPad?: number[]): ArrayBuffer {
  const G = 4;
  const P = 4;
  const childCount = 6;
  const size = 64 + G * P * 16 + childCount * 24 + 2 * 24 + (skull ? 96 : 0);
  const buffer = new ArrayBuffer(size);
  const view = new DataView(buffer);
  for (let i = 0; i < 4; i++) view.setUint8(i, [0x43, 0x58, 0x52, 0x48][i] as number);
  view.setUint32(4, 1, true);
  view.setUint32(8, G, true);
  view.setUint32(12, P, true);
  view.setUint32(16, childCount, true);
  view.setUint32(20, 2, true);
  view.setFloat32(24, 0.001, true);
  view.setFloat32(28, 0.3, true);
  view.setFloat32(32, 0.35, true);
  view.setFloat32(36, 0.0, true);
  let offset = 64;
  for (let g = 0; g < G; g++) {
    for (let i = 0; i < P; i++) {
      view.setFloat32(offset, 0.05 * g, true);
      view.setFloat32(offset + 4, 0.05 - 0.05 * i, true);
      view.setFloat32(offset + 8, 0.01 * g, true);
      view.setFloat32(offset + 12, i / (P - 1), true);
      offset += 16;
    }
  }
  for (let c = 0; c < childCount; c++) {
    const b = offset + c * 24;
    view.setUint16(b, c % G, true);
    view.setUint16(b + 2, (c + 1) % G, true);
    view.setUint16(b + 4, (c + 2) % G, true);
    view.setUint16(b + 6, childWidthPad?.[c] ?? 0, true);
    view.setFloat32(b + 8, 0.5, true);
    view.setFloat32(b + 12, 0.3, true);
    view.setUint32(b + 16, c + 1, true);
    view.setFloat32(b + 20, 1, true);
  }
  offset += childCount * 24;
  const lods = [
    { source: 0, strands: childCount, segments: 3, width: 1, max: 1, dyn: 4 },
    { source: 0, strands: 2, segments: 1, width: 3, max: Infinity, dyn: midPhysics ? 2 : 1 },
  ];
  lods.forEach((l, li) => {
    const b = offset + li * 24;
    view.setUint32(b, l.source, true);
    view.setUint32(b + 4, l.strands, true);
    view.setUint32(b + 8, l.segments, true);
    view.setFloat32(b + 12, l.width, true);
    view.setFloat32(b + 16, l.max, true);
    view.setFloat32(b + 20, l.dyn, true);
  });
  offset += 48;
  if (skull) {
    for (let i = 0; i < 4; i++) view.setUint8(offset + i, [0x53, 0x4b, 0x55, 0x4c][i] as number);
    view.setFloat32(offset + 16, 0.09, true);
    view.setFloat32(offset + 20, 0.11, true);
    view.setFloat32(offset + 24, 0.09, true);
    view.setFloat32(offset + 92, 0.5, true);
  }
  return buffer;
}

/** Tiny groom with every guide scaled about its root to the target polyline arc, and per-LOD physics flags. */
function groomWithArcAndPhysics(arcM: number, physics: boolean[]) {
  const data = parseStrandHair(tinyFile());
  const factor = arcM / 0.15;
  for (let g = 0; g < data.guideCount; g++) {
    const rootBase = g * data.pointsPerGuide * 4;
    const root = [data.guides[rootBase] as number, data.guides[rootBase + 1] as number, data.guides[rootBase + 2] as number];
    for (let i = 1; i < data.pointsPerGuide; i++) {
      const b = rootBase + i * 4;
      for (let axis = 0; axis < 3; axis++) {
        data.guides[b + axis] = (root[axis] as number) + ((data.guides[b + axis] as number) - (root[axis] as number)) * factor;
      }
    }
  }
  data.lods.forEach((lod, i) => {
    lod.physics = physics[i] ?? false;
    lod.gravity = lod.physics;
  });
  return data;
}

function lodMeshesOf(hair: ReturnType<typeof createStrandHair>) {
  return hair.object.children.filter((m) => (
    m as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry) as unknown as Array<{
    material: {
      uniforms: Record<string, { value: never }>;
      vertexShader: string;
      fragmentShader: string;
    };
    customDepthMaterial: {
      onBeforeCompile: (shader: {
        uniforms: Record<string, unknown>;
        vertexShader: string;
        fragmentShader: string;
      }) => void;
    };
    customDistanceMaterial: {
      onBeforeCompile: (shader: {
        uniforms: Record<string, unknown>;
        vertexShader: string;
        fragmentShader: string;
      }) => void;
    };
  }>;
}

function stubRenderer() {
  return {
    getDrawingBufferSize: (target: Vector2) => target.set(800, 600),
    getCurrentViewport: (target: Vector4) => target.set(0, 0, 800, 600),
  } as unknown as WebGLRenderer;
}

describe("createStrandHair", () => {
  it("builds one instanced mesh per LOD with shadows and culling", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, { color: new Color("#3b2a1e") });
    const lodMeshes = hair.object.children.filter((m) => (
      m as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry);
    expect(lodMeshes.length).toBe(2);
    for (const mesh of lodMeshes) {
      const m = mesh as unknown as {
        castShadow: boolean;
        receiveShadow: boolean;
        frustumCulled: boolean;
        customDepthMaterial: unknown;
        geometry: { boundingSphere: unknown; instanceCount: number };
      };
      expect(m.castShadow).toBe(true);
      expect(m.receiveShadow).toBe(false);
      expect(m.frustumCulled).toBe(true);
      expect(m.customDepthMaterial).toBeDefined();
      expect(m.geometry.boundingSphere).toBeDefined();
      expect(m.geometry.instanceCount).toBeGreaterThan(0);
    }
    hair.dispose();
    expect(hair.object.children.length).toBe(0);
  });

  it("holds one ribbon template per LOD: (segments+1)*2 verts, segments*6 idx", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, { color: "#3b2a1e" });
    const lodMeshes = hair.object.children.filter((m) => (
      m as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry);
    expect(lodMeshes.length).toBe(data.lods.length);
    lodMeshes.forEach((mesh, i) => {
      const lod = data.lods[i] as { strands: number; segments: number };
      const g = (mesh as unknown as {
        geometry: { getAttribute: (n: string) => { count: number }; index: { count: number } | null; instanceCount: number };
      }).geometry;
      expect(g.getAttribute("position").count).toBe((lod.segments + 1) * 2);
      expect(g.index?.count).toBe(lod.segments * 6);
      expect(g.instanceCount).toBe(lod.strands);
    });
    hair.dispose();
  });

  it("converts fractional ribbon area to stable opaque hashed coverage", () => {
    const hair = createStrandHair(parseStrandHair(tinyFile()), { color: "#3b2a1e" });
    const mesh = hair.object.children.find((child) => (
      child as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry);
    const strandMesh = mesh as unknown as {
      material: { alphaToCoverage: boolean; vertexShader: string; fragmentShader: string };
      customDepthMaterial: {
        onBeforeCompile: (shader: { uniforms: Record<string, unknown>; vertexShader: string; fragmentShader: string }) => void;
      };
    };
    const material = strandMesh.material;
    expect(material.alphaToCoverage).toBe(true);
    expect(material.vertexShader).toContain("out float vCoverageThreshold");
    expect(material.vertexShader).toContain("in float aWidthScale;");
    expect(material.vertexShader).toContain("uWidthRoot * aWidthScale * mix(1.0, uWidthTip, t)");
    expect(material.fragmentShader).toContain("vCoverageThreshold >= vCoverage");
    expect(material.fragmentShader).toContain("vec4(rgb, 1.0)");
    const depthShader = {
      uniforms: {},
      vertexShader: "#include <begin_vertex>\n#include <project_vertex>",
      fragmentShader: "#include <alphatest_fragment>",
    };
    strandMesh.customDepthMaterial.onBeforeCompile(depthShader);
    expect(depthShader.fragmentShader).toContain("vStrandCoverageThreshold >= vStrandCoverage");
    expect(depthShader.vertexShader).toContain("in float aWidthScale;");
    expect(depthShader.vertexShader).toContain("uWidthRoot * aWidthScale * mix(1.0, uWidthTip, t)");
    hair.dispose();
  });

  it("carries per-child width scale as a prefix-aligned instance attribute", () => {
    const pads = [16384, 0, 65535, 32768, 8192, 24576];
    const data = parseStrandHair(tinyFile(true, false, pads));
    expect(Array.from(data.childWidthScale)).toEqual([0.5, 1, 65535 / 32768, 1, 0.25, 0.75]);
    const hair = createStrandHair(data, { color: "#3b2a1e" });
    const lodMeshes = hair.object.children.filter((m) => (
      m as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry);
    const expected = [[0.5, 1, 65535 / 32768, 1, 0.25, 0.75], [0.5, 1]] as const;
    lodMeshes.forEach((mesh, i) => {
      const attr = (mesh as unknown as {
        geometry: { getAttribute: (n: string) => { array: ArrayLike<number>; count: number } };
      }).geometry.getAttribute("aWidthScale");
      expect(Array.from(attr.array)).toEqual([...(expected[i] as readonly number[])]);
      expect(attr.count).toBe((expected[i] as readonly number[]).length);
    });
    hair.dispose();
  });

  it("adds a shadow-receiving scalp with the skull chunk, none without", () => {
    const data = parseStrandHair(tinyFile());
    const headTriangles = new Float32Array([0, 0.5, 0.1, 0.1, 0.5, 0, 0, 0.6, 0, 0, -0.5, 0.1, 0.1, -0.5, 0, 0, -0.6, 0]);
    const hair = createStrandHair(data, { color: "#3b2a1e", headTriangles });
    const scalps = hair.object.children.filter((m) => !(
      m as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry);
    expect(scalps.length).toBe(1);
    const s = scalps[0] as unknown as {
      castShadow: boolean; receiveShadow: boolean;
      geometry: { getAttribute: (n: string) => { count: number; getX: (i: number) => number } | null };
      material: {
        alphaToCoverage: boolean; roughness: number; transparent: boolean; depthWrite: boolean;
        onBeforeCompile: (shader: { uniforms: Record<string, unknown>; vertexShader: string; fragmentShader: string }) => void;
      };
    };
    expect(s.castShadow).toBe(false);
    expect(s.receiveShadow).toBe(true);
    // A29: the resolved target is non-MSAA, so alpha-to-coverage cannot
    // reject zero-coverage scalp fragments there (A28 face-corruption bug).
    // Explicit fractional-alpha blending + zero-alpha discard replaces it.
    expect(s.material.alphaToCoverage).toBe(false);
    expect(s.material.transparent).toBe(true);
    expect(s.material.depthWrite).toBe(false);
    const scalpShader = {
      uniforms: {},
      vertexShader: "#include <beginnormal_vertex>\n#include <begin_vertex>\n#include <project_vertex>",
      fragmentShader: "#include <alphamap_fragment>",
    };
    s.material.onBeforeCompile(scalpShader);
    expect(scalpShader.fragmentShader).toContain("if (diffuseColor.a <= 0.0) discard;");
    expect(s.material.roughness).toBe(0.9);
    // The triangle under the chin is dropped.
    expect(s.geometry.getAttribute("position")?.count).toBe(3);
    hair.dispose();

    const bare = createStrandHair(data, { color: "#3b2a1e" });
    expect(bare.object.children.filter((m) => !(
      m as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry).length).toBe(0);
    bare.dispose();

    const noSkull = createStrandHair(parseStrandHair(tinyFile(false)), { color: "#3b2a1e", headTriangles });
    expect(noSkull.object.children.filter((m) => !(
      m as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry).length).toBe(0);
    noSkull.dispose();
  });

  it("picks projected LODs with ten percent hysteresis", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, { color: "#3b2a1e" });
    const head = new Object3D();
    head.add(hair.object);
    const camera = new PerspectiveCamera();
    const renderer = stubRenderer();
    const visible = () => hair.object.children.findIndex((m) => (m as { visible: boolean }).visible);
    const projection = deriveStrandHairLodProjection(data);
    const boundaryDistance = distanceForProjectedPx(
      projection.boundingRadius,
      projection.switchDiameterPx[0] as number,
      camera.fov * Math.PI / 180,
      600,
    );
    camera.position.set(0, 0, boundaryDistance * 0.8);
    camera.updateMatrixWorld();
    hair.update(camera, renderer, 1 / 60, 0);
    expect(visible()).toBe(0);
    camera.position.set(0, 0, boundaryDistance * 1.05);
    camera.updateMatrixWorld();
    hair.update(camera, renderer, 1 / 60, 1 / 60);
    expect(visible()).toBe(0);
    camera.position.set(0, 0, boundaryDistance * 1.2);
    camera.updateMatrixWorld();
    hair.update(camera, renderer, 1 / 60, 2 / 60);
    expect(visible()).toBe(1);
    camera.position.set(0, 0, boundaryDistance * 0.95);
    camera.updateMatrixWorld();
    hair.update(camera, renderer, 1 / 60, 3 / 60);
    expect(visible()).toBe(1);
    camera.position.set(0, 0, boundaryDistance * 0.8);
    camera.updateMatrixWorld();
    hair.update(camera, renderer, 1 / 60, 4 / 60);
    expect(visible()).toBe(0);
    hair.dispose();
  });

  it("draws the closest level near the camera in a headset, as on desktop", () => {
    const hair = createStrandHair(parseStrandHair(tinyFile()), { color: "#3b2a1e" });
    const renderer = { ...stubRenderer(), xr: { isPresenting: true } } as unknown as WebGLRenderer;
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    hair.update(camera, renderer, 1 / 60, 0);
    hair.update(camera, renderer, 1 / 60, 1 / 60);
    expect(hair.object.children.findIndex((m) => m.visible)).toBe(0);
    hair.dispose();
  });

  it("publishes a simulated tier switch immediately, then follows its cadence", () => {
    const hair = createStrandHair(parseStrandHair(tinyFile(true, true)), { color: "#3b2a1e" });
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const renderer = stubRenderer();
    hair.setLod(1);
    const mesh = hair.object.children[1] as unknown as {
      material: { uniforms: Record<string, { value: DataTexture }> };
    };
    const texture = mesh.material.uniforms["uGuideTex"]?.value as DataTexture;
    const initial = texture.version;
    hair.update(camera, renderer, 1 / 60, 1 / 60);
    expect(texture.version).toBe(initial + 1);
    for (let frame = 2; frame <= 5; frame++) {
      hair.update(camera, renderer, 1 / 60, frame / 60);
      expect(texture.version).toBe(initial + 1);
    }
    hair.update(camera, renderer, 1 / 60, 6 / 60);
    expect(texture.version).toBe(initial + 2);
    hair.dispose();
  });

  it("publishes L1 on the desktop cadence while presenting", () => {
    const hair = createStrandHair(parseStrandHair(tinyFile(true, true)), { color: "#3b2a1e" });
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const renderer = { ...stubRenderer(), xr: { isPresenting: true } } as unknown as WebGLRenderer;
    hair.setLod(1);
    const mesh = hair.object.children[1] as unknown as {
      material: { uniforms: Record<string, { value: DataTexture }> };
    };
    const texture = mesh.material.uniforms["uGuideTex"]?.value as DataTexture;
    const initial = texture.version;
    hair.update(camera, renderer, 1 / 60, 1 / 60);
    expect(texture.version).toBe(initial + 1);
    for (let frame = 2; frame <= 5; frame++) {
      hair.update(camera, renderer, 1 / 60, frame / 60);
      expect(texture.version).toBe(initial + 1);
    }
    hair.update(camera, renderer, 1 / 60, 6 / 60);
    expect(texture.version).toBe(initial + 2);
    hair.dispose();
  });

  it("steps every update under deterministicCapture at L1, and follows cadence without it", () => {
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const renderer = stubRenderer();
    const guideVersion = (hair: ReturnType<typeof createStrandHair>): number => {
      const mesh = hair.object.children[1] as unknown as {
        material: { uniforms: Record<string, { value: DataTexture }> };
      };
      return (mesh.material.uniforms["uGuideTex"]?.value as DataTexture).version;
    };

    const stock = createStrandHair(parseStrandHair(tinyFile(true, true)), { color: "#3b2a1e" });
    stock.setLod(1);
    const stockStart = guideVersion(stock);
    stock.update(camera, renderer, 1 / 60, 1 / 60);
    expect(guideVersion(stock)).toBe(stockStart + 1);
    for (let frame = 2; frame <= 5; frame++) {
      stock.update(camera, renderer, 1 / 60, frame / 60);
      expect(guideVersion(stock)).toBe(stockStart + 1);
    }
    stock.update(camera, renderer, 1 / 60, 6 / 60);
    expect(guideVersion(stock)).toBe(stockStart + 2);
    stock.dispose();

    const pinned = createStrandHair(parseStrandHair(tinyFile(true, true)), {
      color: "#3b2a1e",
      deterministicCapture: true,
    });
    pinned.setLod(1);
    const pinnedStart = guideVersion(pinned);
    for (let frame = 1; frame <= 3; frame++) {
      pinned.update(camera, renderer, 1 / 60, frame / 60);
      expect(guideVersion(pinned)).toBe(pinnedStart + frame);
    }
    pinned.dispose();
  });

  it("thins full-length strands towards the face, never at the back", () => {
    const at = (height: number, z: number): number => hairlineDensity({
      guides: new Float32Array([0, height, z * Math.sqrt(1 - height * height), 0]), pointsPerGuide: 1,
      childG0: [0], childG1: [0], childG2: [0], childW0: [1], childW1: [0],
      skull: { centre: [0, 0, 0], radii: [1, 1, 1], hairline: new Array(16).fill(0.4) },
    } as never, 0);
    expect(at(0.41, 1)).toBeCloseTo(0.1);
    expect(at(0.5, 1)).toBeCloseTo(0.5);
    expect(at(0.7, 1)).toBe(1);
    expect(at(0.41, -1)).toBe(1);
  });

  it("measures growth from the roots, so bare skin stays unshaded", () => {
    const roots = Array.from({ length: 64 }, (_, i) => [(i % 8) * 0.001, Math.floor(i / 8) * 0.001, 0, 0]).flat();
    const coverage = rootCoverage({
      guides: new Float32Array(roots), pointsPerGuide: 1, childCount: 64,
      childG0: [...Array(64).keys()], childG1: new Array(64).fill(0), childG2: new Array(64).fill(0),
      childW0: new Array(64).fill(1), childW1: new Array(64).fill(0),
    } as never, [0.0035, 0.0035, 0, 0.0035, -0.0025, 0, 0.0035, -0.01, 0]);
    expect(coverage[0]).toBe(1);
    expect(coverage[1]).toBeGreaterThan(0);
    expect(coverage[1]).toBeLessThan(1);
    expect(coverage[2]).toBe(0);
  });

  it("honours manual LOD selection", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, { color: "#3b2a1e" });
    const head = new Object3D();
    head.add(hair.object);
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const renderer = stubRenderer();
    hair.setLod(1);
    hair.update(camera, renderer, 1 / 60, 0);
    expect((hair.object.children[1] as { visible: boolean }).visible).toBe(true);
    hair.setLod("auto");
    hair.update(camera, renderer, 1 / 60, 1 / 60);
    expect((hair.object.children[0] as { visible: boolean }).visible).toBe(true);
    expect(() => hair.setLod(7)).toThrow();
    hair.dispose();
  });

  it("keeps the rest pose untouched when physics is off", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, { color: "#3b2a1e", physics: false });
    const head = new Object3D();
    head.add(hair.object);
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const renderer = stubRenderer();
    head.position.set(1, 0, 0);
    hair.update(camera, renderer, 1 / 60, 0);
    hair.update(camera, renderer, 1 / 60, 1 / 60);
    const mesh = hair.object.children[0] as unknown as {
      material: { uniforms: Record<string, { value: { image: { data: Float32Array } } }> };
    };
    const tex = mesh.material.uniforms["uGuideTex"]?.value.image.data as Float32Array | undefined;
    expect(tex).toBeDefined();
    const rest = data.guides;
    for (let i = 0; i < rest.length; i += 4) {
      expect((tex as Float32Array)[i]).toBeCloseTo(rest[i] as number, 7);
    }
    hair.dispose();
  });
});

describe("analyticSkullVisibility", () => {
  const centre: [number, number, number] = [0, 0, 0];
  const radii: [number, number, number] = [0.09, 0.11, 0.08];

  it("shadows a point whose light ray crosses the skull and lights a ray that misses", () => {
    expect(analyticSkullVisibility([0, 0, 0.085], [0, 0, -1], centre, radii)).toBe(0);
    expect(analyticSkullVisibility([0.1, 0, 0], [1, 0, 0], centre, radii)).toBe(1);
  });

  it("has a continuous millimetre-scale penumbra around a tangent ray", () => {
    const shadow = analyticSkullVisibility([0.085, 0, 0.09], [0, 0, -1], centre, radii);
    const edge = analyticSkullVisibility([0.09, 0, 0.09], [0, 0, -1], centre, radii);
    const lit = analyticSkullVisibility([0.095, 0, 0.09], [0, 0, -1], centre, radii);
    expect(shadow).toBeLessThan(edge);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
    expect(edge).toBeLessThan(lit);
  });
});

describe("tip lighting constants (t1 ablation gate)", () => {
  // Main measured nurse tip_ratio 2.87: forcing the occlusion grid to its scalp mean
  // (0.02) alone brought it to 1.33, so transmittance must not saturate at sparse tips.
  it("caps distance-grown transmittance and keeps body/sky terms in the shader", () => {
    expect(HAIR_TRANSMITTANCE_CAP).toBe(0.38);
    expect(ROOT_AO_FLOOR).toBe(0.7);
    expect(BODY_OCCLUSION_FLOOR).toBe(0.5);
    const hair = createStrandHair(parseStrandHair(tinyFile()), { color: "#3b2a1e" });
    const mesh = hair.object.children.find((child) => (
      child as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry);
    const fragment = (mesh as unknown as { material: { fragmentShader: string } }).material.fragmentShader;
    expect(fragment).toContain("hairTransmittanceCap()");
    expect(fragment).toContain("pow(d2, 0.75)");
    expect(fragment).toContain("hairBodyOcclusion(vHeadPos)");
    expect(fragment).toContain("vHeadPos");
    hair.dispose();
  });
});

/** What the GPU samples from one grid texel (no filtering): bytes are unorm, half floats decode exactly. */
function sampleOcclusionTexel(texel: number, type: number): number {
  if (type === UnsignedByteType) return texel / 255;
  if (type === HalfFloatType) return DataUtils.fromHalfFloat(texel);
  throw new Error(`unexpected occlusion texel type ${type}`);
}

describe("occlusion grid precision (r3 Q1)", () => {
  it("keeps a deep transmittance of 1e-4 non-zero and 1.0 exact through encode and sample", () => {
    // RGBA8 linear quantisation rounded every transmittance below 1/510 to 0:
    // deep strands lost their direct/multi lift and read as dark 2.5 m speckles.
    const baked = new Float32Array([1e-4, 1e-3, 0.5, 1.0]);
    const encoded = encodeHairOcclusionGrid(baked);
    const sampled = Array.from(encoded, (texel) => sampleOcclusionTexel(texel, HAIR_OCCLUSION_TEXEL_TYPE));
    expect(sampled[0]).toBeGreaterThan(0);
    expect(Math.abs((sampled[0] as number) - 1e-4) / 1e-4).toBeLessThan(0.01);
    expect(Math.abs((sampled[1] as number) - 1e-3) / 1e-3).toBeLessThan(0.01);
    expect(sampled[2]).toBe(0.5);
    expect(sampled[3]).toBe(1);
  });

  it("uploads the occlusion textures through that encoder and texel type", () => {
    const hair = createStrandHair(parseStrandHair(tinyFile()), { color: "#3b2a1e" });
    const mesh = hair.object.children.find((child) => (
      child as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry);
    const uniforms = (mesh as unknown as { material: { uniforms: Record<string, { value: unknown }> } }).material.uniforms;
    for (const name of ["uOccPlus", "uOccMinus"]) {
      const tex = uniforms[name]?.value as Data3DTexture;
      expect(tex.type).toBe(HAIR_OCCLUSION_TEXEL_TYPE);
      expect(tex.image.data).toBeInstanceOf(Uint16Array);
      // Alpha is baked as 1 and must sample as exactly 1.
      expect(sampleOcclusionTexel((tex.image.data as Uint16Array)[3] as number, tex.type)).toBe(1);
    }
    hair.dispose();
  });
});

describe("scalp-bound short-hair body projection (A11)", () => {
  it("classifies only an entirely static groom at or under the 50 mm arc bound", () => {
    expect(SCALP_BOUND_MAX_GUIDE_ARC_M).toBe(0.05);
    const fake = (arc: number, physics: boolean[]) => ({
      guides: new Float32Array([0, 0, 0, 0, arc, 0, 0, 0]),
      guideCount: 1,
      pointsPerGuide: 2,
      lods: physics.map((p) => ({ physics: p })),
    }) as never;
    expect(maxRestGuideArcM(fake(0.04, [false]))).toBeCloseTo(0.04, 7);
    expect(isScalpBoundShortHair(fake(0.04, [false, false]))).toBe(true);
    expect(isScalpBoundShortHair(fake(0.05, [false]))).toBe(true);
    expect(isScalpBoundShortHair(fake(0.051, [false]))).toBe(false);
    expect(isScalpBoundShortHair(fake(0.04, [true, false]))).toBe(false);
    expect(isScalpBoundShortHair(fake(0.04, [false, true]))).toBe(false);
  });

  it("disables body projection for an entirely static short groom, roots included", () => {
    const data = groomWithArcAndPhysics(0.04, [false, false]);
    expect(maxRestGuideArcM(data)).toBeCloseTo(0.04, 5);
    expect(isScalpBoundShortHair(data)).toBe(true);
    const hair = createStrandHair(data, { color: "#3b2a1e" });
    const meshes = lodMeshesOf(hair);
    for (const mesh of meshes) {
      expect((mesh.material.uniforms["uBodyProjection"] as { value: number }).value).toBe(0);
      expect(mesh.material.vertexShader).toContain("uniform float uBodyProjection;");
      expect(mesh.material.vertexShader).toContain("if (uBodyProjection < 0.5) return p;");
      expect(mesh.material.vertexShader).toContain("hairProjectBody(hairGuideAt(aGuide.x, t))");
      expect(mesh.material.vertexShader).toContain("return hairProjectBody(p);");
    }
    hair.dispose();
  });

  it("preserves body projection for an entirely static long groom", () => {
    const data = groomWithArcAndPhysics(0.12, [false, false]);
    expect(isScalpBoundShortHair(data)).toBe(false);
    const hair = createStrandHair(data, { color: "#3b2a1e" });
    for (const mesh of lodMeshesOf(hair)) {
      expect((mesh.material.uniforms["uBodyProjection"] as { value: number }).value).toBe(1);
    }
    hair.dispose();
  });

  it("preserves body projection for mixed physics LODs even when short", () => {
    const data = groomWithArcAndPhysics(0.04, [true, false]);
    const hair = createStrandHair(data, { color: "#3b2a1e" });
    for (const mesh of lodMeshesOf(hair)) {
      expect((mesh.material.uniforms["uBodyProjection"] as { value: number }).value).toBe(1);
    }
    hair.dispose();
  });

  it("never exempts a dynamic groom through runtime physics options or its static far LOD", () => {
    const data = groomWithArcAndPhysics(0.04, [true, true]);
    const hair = createStrandHair(data, { color: "#3b2a1e", physics: false });
    hair.setLod(1);
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const head = new Object3D();
    head.add(hair.object);
    hair.update(camera, stubRenderer(), 1 / 60, 0);
    for (const mesh of lodMeshesOf(hair)) {
      expect((mesh.material.uniforms["uBodyProjection"] as { value: number }).value).toBe(1);
    }
    hair.dispose();
  });

  it("honours the 50 mm boundary through construction", () => {
    const below = createStrandHair(groomWithArcAndPhysics(0.049, [false, false]), { color: "#3b2a1e" });
    expect((lodMeshesOf(below)[0]?.material.uniforms["uBodyProjection"] as { value: number }).value).toBe(0);
    below.dispose();
    const above = createStrandHair(groomWithArcAndPhysics(0.051, [false, false]), { color: "#3b2a1e" });
    expect((lodMeshesOf(above)[0]?.material.uniforms["uBodyProjection"] as { value: number }).value).toBe(1);
    above.dispose();
  });

  it("shares the projection uniform across beauty, depth and distance, and keeps capsule occlusion inputs populated", () => {
    const packed = new Float32Array([
      0, -0.15, -0.05, 0, -0.06, -0.05, 0.084,
      0.1, -0.2, 0, -0.1, -0.2, 0, 0.07,
    ]);
    const hair = createStrandHair(groomWithArcAndPhysics(0.04, [false, false]), {
      color: "#3b2a1e",
      bodyCapsules: () => packed,
    });
    const meshes = lodMeshesOf(hair);
    const sharedUniform = meshes[0]?.material.uniforms["uBodyProjection"];
    expect(sharedUniform).toBeDefined();
    for (const mesh of meshes) {
      expect(mesh.material.uniforms["uBodyProjection"]).toBe(sharedUniform);
      expect(mesh.material.fragmentShader).toContain("uniform int uBodyCapsuleCount;");
      expect(mesh.material.fragmentShader).toContain("hairBodyOcclusion(vHeadPos)");
      for (const depthMaterial of [mesh.customDepthMaterial, mesh.customDistanceMaterial]) {
        const shader = {
          uniforms: {} as Record<string, unknown>,
          vertexShader: "#include <begin_vertex>\n#include <project_vertex>",
          fragmentShader: "#include <alphatest_fragment>",
        };
        depthMaterial.onBeforeCompile(shader);
        expect(shader.uniforms["uBodyProjection"]).toBe(sharedUniform);
        expect(shader.uniforms["uBodyCapsuleCount"]).toBe(mesh.material.uniforms["uBodyCapsuleCount"]);
        expect(shader.uniforms["uBodyCapsuleA"]).toBe(mesh.material.uniforms["uBodyCapsuleA"]);
        expect(shader.uniforms["uBodyCapsuleB"]).toBe(mesh.material.uniforms["uBodyCapsuleB"]);
        expect(shader.vertexShader).toContain("uniform float uBodyProjection;");
        expect(shader.vertexShader).toContain("if (uBodyProjection < 0.5) return p;");
      }
    }
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const head = new Object3D();
    head.add(hair.object);
    hair.update(camera, stubRenderer(), 1 / 60, 0);
    const uniforms = meshes[0]?.material.uniforms as unknown as Record<string, { value: unknown }>;
    expect(uniforms["uBodyCapsuleCount"]?.value).toBe(2);
    const capsuleA = (uniforms["uBodyCapsuleA"]?.value as Vector4[]).map((v) => v.toArray());
    const capsuleB = (uniforms["uBodyCapsuleB"]?.value as Array<{ toArray: () => number[] }>).map((v) => v.toArray());
    capsuleA[0]?.forEach((v, i) => { expect(v).toBeCloseTo([0, -0.15, -0.05, 0.084][i] as number, 6); });
    capsuleA[1]?.forEach((v, i) => { expect(v).toBeCloseTo([0.1, -0.2, 0, 0.07][i] as number, 6); });
    capsuleB[0]?.forEach((v, i) => { expect(v).toBeCloseTo([0, -0.06, -0.05][i] as number, 6); });
    hair.dispose();
  });
});

describe("skin binding integration (A12)", () => {
  function fakeBinding(marker = 0.005) {
    let calls = 0;
    const binding = {
      stats: {
        boundGuideCount: 1, uniqueSkinVertexCount: 3, surfaceTriangleCount: 3,
        meshCount: 1, initializationMs: 0, boundGuides: [0],
      },
      apply: (guideData: Float32Array, rest: Float32Array): boolean => {
        calls++;
        (guideData as Float32Array)[0] = (rest[0] as number) + marker;
        return true;
      },
    };
    return { binding, calls: () => calls };
  }

  function guideTexData(hair: ReturnType<typeof createStrandHair>): Float32Array {
    const mesh = hair.object.children.find((child) => (
      child as { geometry?: { isInstancedBufferGeometry?: boolean } }).geometry?.isInstancedBufferGeometry);
    const uniforms = (mesh as unknown as { material: { uniforms: Record<string, { value: unknown }> } }).material.uniforms;
    return (uniforms["uGuideTex"]?.value as { image: { data: Float32Array } }).image.data;
  }

  function updateHair(hair: ReturnType<typeof createStrandHair>) {
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const head = new Object3D();
    head.add(hair.object);
    hair.update(camera, stubRenderer(), 1 / 60, 0);
    return head;
  }

  it("creates and applies the binding for a scalp-bound groom, exposing its stats", () => {
    const { binding, calls } = fakeBinding();
    let factoryGroom: unknown = null;
    const data = groomWithArcAndPhysics(0.04, [false, false]);
    const hair = createStrandHair(data, {
      color: "#3b2a1e",
      createSkinBinding: (groomObject) => {
        factoryGroom = groomObject;
        return binding as never;
      },
    });
    expect(factoryGroom).toBe(hair.object);
    updateHair(hair);
    expect(calls()).toBeGreaterThan(0);
    const tex = guideTexData(hair);
    expect(tex[0]).toBeCloseTo((data.guides[0] as number) + 0.005, 7);
    const stats = (hair.object.userData as { skinBindingStats?: { boundGuideCount: number } }).skinBindingStats;
    expect(stats?.boundGuideCount).toBe(1);
    hair.dispose();
  });

  it("never creates or applies a binding for a dynamic groom", () => {
    const { binding, calls } = fakeBinding();
    let factoryCalls = 0;
    const data = groomWithArcAndPhysics(0.04, [true, false]);
    const hair = createStrandHair(data, {
      color: "#3b2a1e",
      physics: false,
      createSkinBinding: () => {
        factoryCalls++;
        return binding as never;
      },
    });
    updateHair(hair);
    expect(factoryCalls).toBe(0);
    expect(calls()).toBe(0);
    expect(guideTexData(hair)[0]).toBeCloseTo(data.guides[0] as number, 7);
    expect((hair.object.userData as { skinBindingStats?: unknown }).skinBindingStats).toBeUndefined();
    hair.dispose();
  });

  it("keeps the binding displacement across LOD switching", () => {
    const { binding } = fakeBinding();
    const data = groomWithArcAndPhysics(0.04, [false, false]);
    const hair = createStrandHair(data, {
      color: "#3b2a1e",
      createSkinBinding: () => binding as never,
    });
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const head = new Object3D();
    head.add(hair.object);
    hair.setLod(1);
    hair.update(camera, stubRenderer(), 1 / 60, 0);
    expect(guideTexData(hair)[0]).toBeCloseTo((data.guides[0] as number) + 0.005, 7);
    hair.setLod(0);
    hair.update(camera, stubRenderer(), 1 / 60, 1 / 60);
    expect(guideTexData(hair)[0]).toBeCloseTo((data.guides[0] as number) + 0.005, 7);
    hair.dispose();
  });

  it("leaves the rest texture untouched for a scalp-bound groom without a skin provider", () => {
    const data = groomWithArcAndPhysics(0.04, [false, false]);
    const hair = createStrandHair(data, { color: "#3b2a1e" });
    updateHair(hair);
    updateHair(hair);
    const tex = guideTexData(hair);
    for (let i = 0; i < data.guides.length; i += 4) {
      expect(tex[i]).toBeCloseTo(data.guides[i] as number, 7);
    }
    hair.dispose();
  });
});

describe("createStrandHair advanced shading (A26 S1/S2)", () => {
  const pigmentRecord = () => resolveFibreMaterialFromPigment({
    actorId: "nurse_maria_alvarez_v1",
    glbKey: "mpfb-clinical-nurse-adult.glb",
    pigment: {
      model: "principled-melanin-v1", melanin: 0.35, melanin_redness: 0.6,
      selection_seed: "a26-test-strand-2026-12-18",
      selection_note: "test choice (demonstration only)",
    },
  });

  function advancedHair(extra: Record<string, unknown> = {}) {
    return createStrandHair(parseStrandHair(tinyFile()), {
      color: "#927a5e",
      shading: "advanced",
      fibreMaterial: pigmentRecord(),
      ...extra,
    } as never);
  }

  it("records requested/active shader, material hash, pigment and guide diagnostics", () => {
    const hair = advancedHair();
    const d = hair.diagnostics();
    expect(d.requestedShading).toBe("advanced");
    expect(d.activeShading).toBe("advanced");
    expect(d.materialHash).toBe(pigmentRecord().materialHash);
    expect(d.pigment?.melanin).toBe(0.35);
    expect(d.lightingSource).toBe("scene-lights");
    expect(d.childCount).toBe(6);
    expect(d.lodForcedFullDetail).toBe(true);
    expect(d.opticalDepthGrid.odMean).toBeGreaterThanOrEqual(0);
    expect((hair.object.userData as { strandHairDiagnostics?: unknown }).strandHairDiagnostics).toBeDefined();
    hair.dispose();
  });

  it("forces full-detail LOD0 in advanced mode (setLod and distance cannot drop strands)", () => {
    const hair = advancedHair();
    hair.setLod(1);
    expect(hair.object.children.findIndex((m) => (m as { visible: boolean }).visible)).toBe(0);
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 50);
    camera.updateMatrixWorld();
    const head = new Object3D();
    head.add(hair.object);
    hair.update(camera, stubRenderer(), 1 / 60, 0);
    expect(hair.object.children.findIndex((m) => (m as { visible: boolean }).visible)).toBe(0);
    expect(hair.diagnostics().drawnChildCount).toBe(6);
    hair.dispose();
    expect(hair.object.children.length).toBe(0);
  });

  it("advanced shaders reuse live guide addressing and the shared Chiang GLSL, without legacy lobes", () => {
    const hair = advancedHair();
    const meshes = lodMeshesOf(hair);
    for (const mesh of meshes) {
      expect(mesh.material.vertexShader).toContain("hairStrandPoint");
      expect(mesh.material.vertexShader).toContain("out vec3 vTangentW");
      const f = mesh.material.fragmentShader;
      expect(f).toContain("fibreK(");
      expect(f).toContain("exp(-uSigmaA * pathLen)");
      expect(f).toContain("fibreAttenuation");
      expect(f).not.toContain("hairKk");
      expect(f).not.toContain("uAlbedo");
      expect((mesh.material.uniforms["uSigmaA"] as { value: { x: number } }).value.x).toBeCloseTo(
        pigmentRecord().absorptionSigmaA[0] as number, 12);
    }
    hair.dispose();
  });

  it("refuses advanced mode without a validated fibre record", () => {
    expect(() => createStrandHair(parseStrandHair(tinyFile()), {
      color: "#927a5e", shading: "advanced",
    } as never)).toThrow(/fibreMaterial/);
  });

  it("records HDRI matched mode and ablation uniforms", () => {
    const fakeTex = () => new (class {})() as never;
    const hair = advancedHair({
      selfShadow: false,
      transmission: false,
      advancedEnv: {
        dirTex: fakeTex(), weightTex: fakeTex(), envTex: fakeTex(),
        envCount: 1024, lobeCount: 128, totalLuminanceIntegral: 42, seed: 0,
      },
    });
    const d = hair.diagnostics();
    expect(d.lightingSource).toBe("hdri-env");
    expect(d.envSamples).toBe(1024);
    expect(d.lobeSamples).toBe(128);
    expect(d.selfShadow).toBe(false);
    expect(d.transmission).toBe(false);
    const mesh = lodMeshesOf(hair)[0] as never as { material: { uniforms: Record<string, { value: unknown }> } };
    expect(mesh.material.uniforms["uEnvModeAdv"]?.value).toBe(1);
    expect(mesh.material.uniforms["uSelfShadowOn"]?.value).toBe(0);
    expect(mesh.material.uniforms["uTransmissionOn"]?.value).toBe(0);
    expect(mesh.material.uniforms["uSkullOn"]?.value).toBe(0);
    hair.dispose();
  });

  it("legacy path reports legacy diagnostics unchanged", () => {
    const hair = createStrandHair(parseStrandHair(tinyFile()), { color: "#3b2a1e" });
    const d = hair.diagnostics();
    expect(d.activeShading).toBe("legacy");
    expect(d.materialHash).toBeNull();
    expect(d.lightingSource).toBe("legacy-lights");
    hair.dispose();
  });
});

describe("A27 directional ambient visibility (numeric mirror of the GLSL)", () => {
  const advancedHair = (extra: Record<string, unknown> = {}) => createStrandHair(parseStrandHair(tinyFile()), {
    color: "#927a5e",
    shading: "advanced",
    fibreMaterial: resolveFibreMaterialFromPigment({
      actorId: "nurse_maria_alvarez_v1", glbKey: "mpfb-clinical-nurse-adult.glb",
      pigment: {
        model: "principled-melanin-v1", melanin: 0.35, melanin_redness: 0.6,
        selection_seed: "a27-test-strand-2026-12-18", selection_note: "test choice (demonstration only)",
      },
    }),
    ...extra,
  } as never);
  const sky: [number, number, number] = [0.9, 0.88, 0.84];
  const ground: [number, number, number] = [0.7, 0.7, 0.7];
  const intensity = 2.5;
  const aps: Array<[number, number, number]> = [[0.05, 0.05, 0.05], [0.2, 0.1, 0.01], [0.05, 0.02, 0.001]];
  const dirs: Array<[number, number, number]> = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

  it("uniform field with no occluders returns (sum Ap) * L exactly", () => {
    const L = hemisphereRadianceForDirection({ sky, ground, intensity, wiWorld: [0, 0, 1] });
    // sky==ground gives a direction-independent field.
    const uni = hemisphereRadianceForDirection({
      sky: [0.8, 0.8, 0.8], ground: [0.8, 0.8, 0.8], intensity, wiWorld: [0, 1, 0],
    });
    const out = directionalAmbientTerm({
      attenuations: aps, axisDirs: dirs,
      radianceAt: () => uni, visibilityAt: () => [1, 1, 1],
    });
    const sumAp = aps.map((ap) => ap[0] as number).reduce((a, b) => a + b, 0);
    expect(out[0]).toBeCloseTo(sumAp * (uni[0] as number), 12);
    expect(L[1]).toBeGreaterThan(0);
  });

  it("a blocked upward direction no longer extinguishes the whole field", () => {
    const radianceAt = (wi: readonly [number, number, number]) =>
      hemisphereRadianceForDirection({ sky, ground, intensity, wiWorld: [wi[0] as number, wi[1] as number, wi[2] as number] });
    // Synthetic nape-point visibility: straight up is fully blocked by
    // skull+hair, every other axis direction is open. The A26 model
    // multiplied the whole ambient term by vis(up) = 0.
    const visibilityAt = (wi: readonly [number, number, number]) =>
      (Math.abs((wi[1] as number) - 1) < 1e-9 ? [0, 0, 0] : [1, 1, 1]) as [number, number, number];
    const full = directionalAmbientTerm({ attenuations: aps, axisDirs: dirs, radianceAt, visibilityAt: () => [1, 1, 1] });
    const blockedUp = directionalAmbientTerm({ attenuations: aps, axisDirs: dirs, radianceAt, visibilityAt });
    expect(blockedUp[0]).toBeGreaterThan(0);
    // Exactly the upward axis share (1/6 of sumAp * L(up)) is removed.
    const sumAp0 = aps.map((ap) => ap[0] as number).reduce((a, b) => a + b, 0);
    const upShare = sumAp0 * (radianceAt([0, 1, 0])[0] as number) / 6;
    expect(full[0] as number - (blockedUp[0] as number)).toBeCloseTo(upShare, 12);
  });

  it("skull visibility along the reflection direction survives at a rotated nape point", () => {
    // Point on the skull at the nape (head-local, centre origin, unit radii):
    // a straight-up ray passes through the ellipsoid, a backward-outward ray
    // (the reflection direction for a rear camera) does not.
    const point: [number, number, number] = [0, -0.9, -0.44];
    const up = analyticSkullVisibility(point, [0, 1, 0], [0, 0, 0], [1, 1, 1]);
    const back = analyticSkullVisibility(point, [0, 0.35, -1], [0, 0, 0], [1, 1, 1]);
    expect(up).toBeLessThan(0.05);
    expect(back).toBeGreaterThan(0.95);
  });

  it("lobe centre directions follow the Chiang azimuthal peaks", () => {
    const w = lobeCentreDirection({
      tangent: [1, 0, 0], normal: [0, 1, 0], binormal: [0, 0, 1],
      sinI: 0, psiDiff: Math.PI / 2,
    });
    expect(Math.hypot(...w)).toBeCloseTo(1, 12);
    expect(w[2]).toBeCloseTo(1, 12);
  });

  it("advanced fragment integrates per-lobe visibility and drops advSkullSky / single-up ambient", () => {
    const hair = advancedHair();
    const f = (lodMeshesOf(hair)[0] as never as { material: { fragmentShader: string } }).material.fragmentShader;
    expect(f).toContain("advHemiRadiance(axes[a])");
    expect(f).toContain("advVisibility(axes[a], 3.0)");
    expect(f).toContain("sumApAmb * avgLV");
    expect(f).not.toContain("advSkullSky");
    expect(f).not.toContain("LhUp");
    expect(f).not.toContain("uWorldToHead * vec3(0.0, 1.0, 0.0)"); // no single-up visibility ray
    hair.dispose();
  });

  it("physical width: matched mode is the default with env, native defaults to occupancy", () => {
    const fakeTex = () => new (class {})() as never;
    const native = advancedHair();
    expect(native.diagnostics().physicalWidthOnly).toBe(false);
    const meshN = lodMeshesOf(native)[0] as never as { material: { uniforms: Record<string, { value: unknown }>; vertexShader: string } };
    expect(meshN.material.uniforms["uPhysicalWidthOnly"]?.value).toBe(0);
    expect(meshN.material.vertexShader).toContain("uPhysicalWidthOnly");
    expect(meshN.material.vertexShader).not.toContain("mvPosition.z + 0.004");
    native.dispose();
    const matched = advancedHair({
      advancedEnv: {
        dirTex: fakeTex(), weightTex: fakeTex(), envTex: fakeTex(),
        envCount: 4, lobeCount: 0, totalLuminanceIntegral: 1, seed: 0,
      },
    });
    expect(matched.diagnostics().physicalWidthOnly).toBe(true);
    expect(matched.diagnostics().densityRevision).toBe(0);
    matched.dispose();
  });

  it("A28 resolved sampling forces physical width and records diagnostics without env", () => {
    const hair = advancedHair({ resolvedSampling: true });
    const d = hair.diagnostics();
    expect(d.resolvedSampling).toBe(true);
    expect(d.resolvedScale).toBe(4);
    expect(d.physicalWidthOnly).toBe(true);
    expect(d.resolvedFrame).toBeNull();
    const mesh = lodMeshesOf(hair)[0] as never as { material: { uniforms: Record<string, { value: unknown }> } };
    expect(mesh.material.uniforms["uPhysicalWidthOnly"]?.value).toBe(1);
    hair.dispose();
  });

  it("A28 resolved sampling refuses an unsupported scale", () => {
    expect(() => advancedHair({ resolvedSampling: true, resolvedScale: 5 })).toThrow(/resolvedScale/);
  });

  it("A28 cluster visibility requires env cluster dirs and sets the uniform", () => {
    const fakeTex = () => new (class {})() as never;
    const env = {
      dirTex: fakeTex(), weightTex: fakeTex(), envTex: fakeTex(),
      envCount: 4, lobeCount: 0, totalLuminanceIntegral: 1, seed: 0,
      clusterDirs: [[0, 1, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0]] as [number, number, number][],
    };
    const on = advancedHair({ advancedEnv: env, clusterVisibility: true });
    expect(on.diagnostics().clusterVisibility).toBe(true);
    const meshOn = lodMeshesOf(on)[0] as never as { material: { uniforms: Record<string, { value: unknown }> } };
    expect(meshOn.material.uniforms["uClusterOdOn"]?.value).toBe(1);
    on.dispose();
    const off = advancedHair({ advancedEnv: env });
    expect(off.diagnostics().clusterVisibility).toBe(false);
    off.dispose();
    const noDirs = advancedHair({ clusterVisibility: true });
    expect(noDirs.diagnostics().clusterVisibility).toBe(false);
    noDirs.dispose();
  });

  it("A28 non-resolved native advanced keeps A27 occupancy diagnostics", () => {
    const hair = advancedHair();
    expect(hair.diagnostics().resolvedSampling).toBe(false);
    hair.dispose();
  });
});

describe("A29 frozen snapshot install + density provenance", () => {
  const pigmentRecord = () => resolveFibreMaterialFromPigment({
    actorId: "nurse_maria_alvarez_v1",
    glbKey: "mpfb-clinical-nurse-adult.glb",
    pigment: {
      model: "principled-melanin-v1", melanin: 0.35, melanin_redness: 0.6,
      selection_seed: "a29-test-2026-12-18", selection_note: "test choice",
    },
  });

  it("sha1HexSync matches known FIPS vectors", () => {
    const enc = new TextEncoder();
    expect(sha1HexSync(enc.encode(""))).toBe("da39a3ee5e6b4b0d3255bfef95601890afd80709");
    expect(sha1HexSync(enc.encode("abc"))).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
    expect(sha1HexSync(enc.encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")))
      .toBe("84983e441c3bd26ebaae4aa1f95129e5e54670f1");
  });

  it("refuses a mismatched hash/length BEFORE mutating state, then installs atomically with matching density provenance", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, {
      color: "#927a5e", shading: "advanced", fibreMaterial: pigmentRecord(),
    });
    const guides = Float32Array.from(data.guides);
    guides[0] = (guides[0] as number) + 0.001;
    const sha = sha1HexSync(new Uint8Array(guides.buffer, guides.byteOffset, guides.byteLength));
    const before = hair.diagnostics();
    expect(() => hair.installFrozenGuides({ guides, expectedSha1: "0".repeat(40) })).toThrow(/sha1/);
    expect(() => hair.installFrozenGuides({ guides: new Float32Array(3) })).toThrow(/length/);
    expect(() => hair.installFrozenGuides({ guides, capsulesPacked: [0, 0, 0] })).toThrow(/capsulesPacked/);
    const afterRefusal = hair.diagnostics();
    expect(afterRefusal.guideRevision).toBe(before.guideRevision);
    expect(afterRefusal.guideSha1).toBe(before.guideSha1);
    expect(afterRefusal.frozenGuides).toBe(false);

    const result = hair.installFrozenGuides({
      guides, expectedSha1: sha,
      capsulesPacked: [0, 0, 0, 0, 0.1, 0, 0.05],
      bodyProjection: 0,
    });
    expect(result.sha1).toBe(sha);
    expect(result.densityGuideSha1).toBe(sha);
    const d = hair.diagnostics();
    expect(d.guideSha1).toBe(sha);
    expect(d.densityGuideSha1).toBe(sha);
    expect(d.guideSha1).toBe(d.densityGuideSha1);
    expect(d.frozenGuides).toBe(true);
    expect(d.frozenGuideSha1).toBe(sha);
    expect(d.densityGuideRevision).toBe(d.guideRevision);
    expect(d.densityIntegratedWeight).toBeGreaterThan(0);
    expect(d.densityGrid.cellM).toBeGreaterThan(0);

    // Subsequent updates (physics LOD0) must not replace any part of the snapshot.
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 0.3);
    camera.updateMatrixWorld();
    const head = new Object3D();
    head.add(hair.object);
    hair.update(camera, stubRenderer(), 1 / 60, 1 / 60);
    hair.update(camera, stubRenderer(), 1 / 60, 2 / 60);
    expect(hair.diagnostics().guideSha1).toBe(sha);
    expect(hair.diagnostics().densityGuideSha1).toBe(sha);

    hair.clearFrozenGuides();
    expect(hair.diagnostics().frozenGuides).toBe(false);
    expect(hair.diagnostics().frozenGuideSha1).toBeNull();
    hair.dispose();
  });

  it("A30: frozen rebake with different raw-grid dimensions recreates the density texture (no scrambled upload)", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, {
      color: "#927a5e", shading: "advanced", fibreMaterial: pigmentRecord(),
    });
    const before = hair.diagnostics();
    // Spread guides 3x: the padded raw bbox (and hence grid dims) must change.
    const guides = Float32Array.from(data.guides);
    for (let i = 0; i < guides.length; i += 4) {
      guides[i] = (guides[i] as number) * 3;
      guides[i + 1] = (guides[i + 1] as number) * 3;
      guides[i + 2] = (guides[i + 2] as number) * 3;
    }
    hair.installFrozenGuides({ guides, bodyProjection: 0 });
    const d = hair.diagnostics();
    expect(d.densityGrid.nx * d.densityGrid.ny * d.densityGrid.nz)
      .not.toBe(before.densityGrid.nx * before.densityGrid.ny * before.densityGrid.nz);
    const mat = (lodMeshesOf(hair)[0] as never as { material: { uniforms: Record<string, { value: never }> } }).material;
    const tex = mat.uniforms["uDensityRaw"]?.value as unknown as { image: { width: number; height: number; depth?: number; data: Uint16Array } };
    expect(tex).toBeTruthy();
    expect(tex.image.width).toBe(d.densityGrid.nx);
    expect(tex.image.height).toBe(d.densityGrid.ny);
    expect(tex.image.depth).toBe(d.densityGrid.nz);
    expect(tex.image.data.length).toBe(d.densityGrid.nx * d.densityGrid.ny * d.densityGrid.nz * 4);
    expect(d.densityEscapedWeight).toBe(0);
    expect(d.densityChildrenDeposited).toBeGreaterThan(0);
    // A31: the indirect transport texture is recreated/repointed with the
    // same rebake (dims follow the coarsened density grid).
    const itex = mat.uniforms["uIndirectTex"]?.value as unknown as { image: { width: number; height: number; depth?: number } };
    expect(itex).toBeTruthy();
    expect(d.indirectGrid).not.toBeNull();
    expect(itex.image.width).toBe(d.indirectGrid?.nx);
    expect(itex.image.height).toBe(d.indirectGrid?.ny);
    expect(itex.image.depth).toBe(d.indirectGrid?.nz);
    hair.dispose();
  });

  it("A31: advanced defaults to combined transport; scene-ambient boundary conserves energy", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, {
      color: "#927a5e", shading: "advanced", fibreMaterial: pigmentRecord(),
    });
    const scene = new Scene();
    scene.add(new AmbientLight(new Color(1, 1, 1), 2));
    const head = new Object3D();
    head.add(hair.object);
    scene.add(head);
    scene.updateMatrixWorld(true);
    const d0 = hair.diagnostics();
    expect(d0.transportMode).toBe("combined");
    expect(d0.transportCacheKey).not.toBeNull();
    // Frozen install rebakes with the scene boundary present.
    hair.installFrozenGuides({ guides: Float32Array.from(data.guides), bodyProjection: 0 });
    const d = hair.diagnostics();
    expect(d.transportEnergy).not.toBeNull();
    const e = d.transportEnergy as { injected: number[]; residual: number[]; absorbed: number[]; escaped: number[]; remaining: number[] };
    for (let c = 0; c < 3; c++) {
      expect(e.injected[c] as number).toBeGreaterThan(0);
      expect(Math.abs((e.residual[c] as number) / (e.injected[c] as number))).toBeLessThanOrEqual(0.01);
      expect(e.absorbed[c] as number).toBeGreaterThanOrEqual(0);
      expect(e.escaped[c] as number).toBeGreaterThanOrEqual(0);
      expect(e.remaining[c] as number).toBeGreaterThanOrEqual(0);
    }
    expect(d.indirectMeanY).toBeGreaterThan(0);
    expect(d.transportAlbedo?.every((v) => v > 0 && v <= 1)).toBe(true);
    hair.dispose();
  });

  it("A36: setTransportVariant re-solves at 5mm/shifted grids, bumps revision, repoints slots and resets", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, {
      color: "#927a5e", shading: "advanced", fibreMaterial: pigmentRecord(),
    });
    const scene = new Scene();
    scene.add(new AmbientLight(new Color(1, 1, 1), 2));
    const head = new Object3D();
    head.add(hair.object);
    scene.add(head);
    scene.updateMatrixWorld(true);
    hair.installFrozenGuides({ guides: Float32Array.from(data.guides), bodyProjection: 0 });
    const api = hair.setTransportVariant;
    expect(api).toBeTruthy();
    const d0 = hair.diagnostics();
    const r0 = d0.transportRevision;
    const g0 = d0.indirectGrid as { cellM: number; nx: number };
    expect(g0.cellM).toBeCloseTo(0.01, 12);
    // 5 mm variant: finer grid, revision bump, slot uniforms repointed.
    const r1 = api!({ cellM: 0.005 });
    expect(r1.revision).toBeGreaterThan(r0);
    expect(hair.diagnostics().transportRevision).toBe(r1.revision);
    expect(r1.grid.cellM).toBeCloseTo(0.005, 12);
    expect(r1.grid.nx).toBeGreaterThan(g0.nx);
    const mat1 = (lodMeshesOf(hair)[0] as never as { material: { uniforms: Record<string, { value: { image: { width: number } } }> } }).material;
    expect(mat1.uniforms["uIndirectTex"]?.value.image.width).toBe(r1.grid.nx);
    // Energy still balances on the variant solve.
    for (let c = 0; c < 3; c++) {
      const inj = r1.energy?.injected[c] as number;
      expect(Math.abs((r1.energy?.residual[c] as number) / inj)).toBeLessThanOrEqual(0.01);
    }
    // Shifted variant: min moves by exactly the shift; constant control binds + records.
    const r2 = api!({ originShiftM: [-0.005, 0, 0] });
    expect(r2.grid.min[0]).toBeCloseTo((d0.indirectGrid?.min[0] as number) - 0.005, 9);
    const r3 = api!({ constantFromField: true });
    expect(r3.constantIndirectRgb).not.toBeNull();
    expect(hair.diagnostics().transportConstantIndirectRgb).toEqual(r3.constantIndirectRgb);
    expect(hair.diagnostics().transportCacheKey).toContain("constant=");
    // Stale/invalid variants fail closed without bumping the revision.
    const revNow = hair.diagnostics().transportRevision;
    expect(() => api!({ cellM: 0 })).toThrow(/cellM/);
    expect(() => api!({ boundaryRadianceAxes: [[0, 0, 0]] })).toThrow(/6 axes/);
    expect(() => api!({ constantIndirectRgb: [-1, 0, 0] })).toThrow(/constantIndirectRgb/);
    expect(hair.diagnostics().transportRevision).toBe(revNow);
    // Reset restores the production grid/key shape and clears the constant.
    const r4 = api!(null);
    expect(r4.grid.cellM).toBeCloseTo(0.01, 12);
    expect(r4.constantIndirectRgb).toBeNull();
    expect(hair.diagnostics().transportConstantIndirectRgb).toBeNull();
    expect(hair.diagnostics().transportRevision).toBeGreaterThan(revNow);
    // A36 diagnostic modes exist in the fragment shader (capture-only).
    const f = (lodMeshesOf(hair)[0] as never as { material: { fragmentShader: string } }).material.fragmentShader;
    for (const needle of ["dbg == 20", "dbg == 21", "dbg == 22", "dbg == 23", "dbg == 24", "dbg == 26"]) {
      expect(f).toContain(needle);
    }
    hair.dispose();
  });

  it("A37: phase8 variant binds the packed reconstruction grid, reports 8 phases, reset restores single10", () => {
    const data = parseStrandHair(tinyFile());
    const hair = createStrandHair(data, {
      color: "#927a5e", shading: "advanced", fibreMaterial: pigmentRecord(),
    });
    const scene = new Scene();
    scene.add(new AmbientLight(new Color(1, 1, 1), 2));
    const head = new Object3D();
    head.add(hair.object);
    scene.add(head);
    scene.updateMatrixWorld(true);
    hair.installFrozenGuides({ guides: Float32Array.from(data.guides), bodyProjection: 0 });
    const api = hair.setTransportVariant;
    expect(api).toBeTruthy();
    const d0 = hair.diagnostics();
    expect(d0.transportReconstructionMode).toBe("single10");
    const fine = d0.densityGrid as { nx: number; ny: number; nz: number; min: [number, number, number] };
    const r8 = api!({ reconstructionMode: "phase8" });
    expect(r8.reconstructionMode).toBe("phase8");
    expect(r8.phases).toHaveLength(8);
    expect(r8.grid.nx).toBe(fine.nx + 1);
    expect(r8.grid.ny).toBe(fine.ny + 1);
    expect(r8.grid.nz).toBe(fine.nz + 1);
    expect(r8.grid.cellM).toBeCloseTo(0.005, 12);
    for (let a = 0; a < 3; a++) expect(r8.grid.min[a]).toBeCloseTo((fine.min[a] as number) - 0.0025, 9);
    expect(r8.cacheKey).toContain("recon=phase8");
    expect(hair.diagnostics().transportCacheKey).toContain("recon=phase8");
    expect(hair.diagnostics().transportPhases).toHaveLength(8);
    for (const ph of r8.phases) {
      expect(ph.integratedKappaRelErrVsFine).toBeLessThanOrEqual(1e-5);
      expect(ph.energyImbalanceMaxRel).toBeLessThanOrEqual(0.01);
    }
    const mat = (lodMeshesOf(hair)[0] as never as { material: { uniforms: Record<string, { value: { image: { width: number; height: number; depth?: number } } }> } }).material;
    const img = mat.uniforms["uIndirectTex"]?.value.image as { width: number; height: number; depth?: number };
    expect([img.width, img.height, img.depth]).toEqual([r8.grid.nx, r8.grid.ny, r8.grid.nz]);
    const r5 = api!({ reconstructionMode: "single5" });
    expect(r5.reconstructionMode).toBe("single5");
    expect(r5.grid.cellM).toBeCloseTo(0.005, 12);
    expect(() => api!({ reconstructionMode: "phase8", cellM: 0.005 })).toThrow(/phase8|cellM/);
    expect(() => api!({ reconstructionMode: "single10", cellM: 0.005 })).toThrow(/single10|misnamed/);
    expect(() => api!({ reconstructionMode: "phase8", phaseAnchorShiftM: [0.005, 0, 0] })).toThrow(/anchor/);
    // Anchored phase8 binds the same reconstruction lattice.
    const ra = api!({ reconstructionMode: "phase8", phaseAnchorShiftM: [-0.005, -0.005, -0.005] });
    expect(ra.grid).toEqual(r8.grid);
    expect(ra.cacheKey).toContain("anchor=-0.005000");
    // Production reset: single10, revision bumped, constant cleared.
    const rr = api!(null);
    expect(rr.reconstructionMode).toBe("single10");
    expect(rr.grid.cellM).toBeCloseTo(0.01, 12);
    expect(hair.diagnostics().transportReconstructionMode).toBe("single10");
    hair.dispose();
  });

  it("A31: forward transport mode is recorded as the A30 control", () => {
    const hair = createStrandHair(parseStrandHair(tinyFile()), {
      color: "#927a5e", shading: "advanced", fibreMaterial: pigmentRecord(), transportMode: "forward",
    });
    expect(hair.diagnostics().transportMode).toBe("forward");
    const f = (lodMeshesOf(hair)[0] as never as { material: { uniforms: Record<string, { value: number }> } }).material.uniforms;
    expect(f["uTransportMode"]?.value).toBe(0);
    hair.dispose();
  });

  it("advanced fragment raymarches through the A33 shared OD evaluator and declares body-capsule visibility", () => {
    const hair = createStrandHair(parseStrandHair(tinyFile()), {
      color: "#927a5e", shading: "advanced", fibreMaterial: pigmentRecord(),
    });
    const f = (lodMeshesOf(hair)[0] as never as { material: { fragmentShader: string } }).material.fragmentShader;
    // A33 B2 replaces the B0 160-step nearest/saturating march: shared
    // trilinear midpoint integrator bounded by the slab exit.
    expect(f).toContain("sharedOdIntegrateFrame(uDensityRaw");
    expect(f).toContain("sharedOdRayExit");
    expect(f).not.toContain("odLimit");
    expect(f).toContain("advBodyVisibility");
    expect(f).toContain("uBodyCapsuleA[6]");
    // A31 regression: transport uniforms must be declared BEFORE the shared
    // transport GLSL functions use them (a compile error blacked the runtime).
    const declAt = f.indexOf("uniform float uTransportMode;");
    const fnAt = f.indexOf("vec3 transportDirectVis");
    expect(declAt).toBeGreaterThan(-1);
    expect(fnAt).toBeGreaterThan(declAt);
    expect(f.indexOf("uniform sampler3D uIndirectTex;")).toBeLessThan(f.indexOf("vec3 sampleIndirectRadiance"));
    expect(f).toContain("transportVisibility(advOd(Lh), uExtinctionK)");
    // A34: indirect + OD are evaluated in the physical transport frame.
    expect(f).toContain("sampleIndirectRadiance(uLocalToFrame * vHeadPos)");
    expect(f).toContain("uLocalToFrame * vHeadPos");
    expect(f).toContain("normalize(uLocalToFrame * Lh)");
    expect(f).toContain("normalize(uWorldToFrame * uClusterDirs[0])");
    // A35 S1: separate frame/local OD entry points; cluster dirs (frame)
    // must use the frame entry — the A34 double conversion must not return.
    expect(f).toContain("float advRaymarchOdFrame(vec3 dirF)");
    expect(f).toContain("sharedOdIntegrateFrame(uDensityRaw, posF, dirF");
    expect(f).toContain("sharedOdIntegrateLocal(uDensityRaw, vHeadPos, Lh, uLocalToFrame");
    expect(f).toContain("gCOd0 = advRaymarchOdFrame(gCDir0);");
    expect(f).not.toContain("gCOd0 = advRaymarchOd(gCDir0);");
    expect(f).toContain("vec3 sharedOdDirLocal(vec3 dirLocal, mat3 localToFrame)");
    hair.dispose();
  });
});

describe("A29 analytic capsule visibility (CPU mirror)", () => {
  // One vertical capsule segment at x=0.1, radius 0.05, from y=0 to y=0.2.
  const packed = [0.1, 0, 0, 0.1, 0.2, 0, 0.05];
  it("occludes a ray passing through the capsule", () => {
    expect(analyticCapsuleVisibility([0, 0.1, 0], [1, 0, 0], packed)).toBeLessThan(0.01);
  });
  it("passes a ray missing the capsule", () => {
    expect(analyticCapsuleVisibility([0, 0.1, 0], [0, 0, 1], packed)).toBe(1);
    expect(analyticCapsuleVisibility([0, 0.5, 0], [1, 0, 0], packed)).toBe(1);
  });
  it("does not occlude from the capsule surface (origin contact)", () => {
    // Point on the capsule surface, ray pointing away from the axis.
    expect(analyticCapsuleVisibility([0.05, 0.1, 0], [-1, 0, 0], packed)).toBe(1);
  });
  it("respects the finite ray extent (capsule beyond maxDist)", () => {
    expect(analyticCapsuleVisibility([0, 0.1, 0], [1, 0, 0], packed, 0.03)).toBeGreaterThan(0.99);
  });
  it("softens at the penumbra boundary", () => {
    // Ray line passes exactly one radius from the axis: clearance 0 -> ~0.5.
    const v = analyticCapsuleVisibility([0, 0.25, 0], [1, -0.0, 0], packed);
    expect(v).toBeGreaterThan(0.4);
    expect(v).toBeLessThan(0.6);
  });
});
