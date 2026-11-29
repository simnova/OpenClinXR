import {
  AgXToneMapping, AnimationMixer, Color, DataTexture, DirectionalLight, EquirectangularReflectionMapping,
  FloatType, LoopOnce, Mesh, MeshBasicMaterial, MeshStandardMaterial, type Object3D, PCFShadowMap, PerspectiveCamera, Raycaster, REVISION,
  RGBAFormat, Scene, SkinnedMesh, SRGBColorSpace, Vector3, WebGLRenderer,
} from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { createSkinShadeGLTFLoader } from "@openclinxr/xr-scene/skin-shade-loader";
import { installStablePortraitPcf } from "../../../../../tools/openclinxr/evidence/makehuman-meshopt-study/realism-light/stable-pcf.js";
import { installOcularTreatment } from "../../../../../tools/openclinxr/evidence/makehuman-meshopt-study/station-parity/two-view/ocular/treatment.js";
import { makeTaraIdleTongueRestClone } from "../../../../../tools/openclinxr/evidence/makehuman-meshopt-study/mouth-live/authored-chin.js";
import { applyRegionalUpgrade, loadHumanoidLodCatalog, resolveHumanoidLodSelection } from "../src/index.js";

const size = 1024;
const fov = 72;
const radii = { "3in": 0.0762, "1ft": 0.3048, "3ft": 0.9144, "10ft": 3.048 };
const azimuth = { front: 0, oblique: 55 };
const skinMaterial = { w2: "Human.body W2 portable", tara: "mpfb_skin_peds_anxious_parent" };
const mouthNames = ["viseme_aa", "viseme_O"];
const blinkNames = ["eye-left-closure", "eye-right-closure"];
const morphNames = [...mouthNames, ...blinkNames];
const thresholds = { meanRgbMax: 0.6, above8PctMax: 1 };

type Actor = keyof typeof skinMaterial;
type Radius = keyof typeof radii;
type View = keyof typeof azimuth;
type Light = "studio" | "mirrored";
type Arm = "full" | "room" | "approach" | "regional" | "rollback";
type Box = { x0: number; y0: number; x1: number; y1: number };
type File = { bytes: number; sha256: string };

function compare(a: Uint8Array, b: Uint8Array, box: Box, mask?: Uint8Array, group?: number) {
  let foreground = 0, intersection = 0, diffMask = 0, changed = 0, above8 = 0, clippedRgb = 0, sum = 0;
  for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
    const i = (size * y + x) * 4;
    if (mask && (mask[i + 3]! < 128 || ((Number(mask[i]! >= 128) * 4) +
      (Number(mask[i + 1]! >= 128) * 2) + Number(mask[i + 2]! >= 128)) !== group)) continue;
    const hasA = a[i + 3]! >= 128, hasB = b[i + 3]! >= 128;
    if (hasA && hasB) intersection++;
    if (hasA !== hasB) diffMask++;
    if (!hasA && !hasB) continue;
    foreground++;
    if (hasB && Math.min(b[i]!, b[i + 1]!, b[i + 2]!) >= 250) clippedRgb++;
    const r = Math.abs(a[i]! - b[i]!);
    const g = Math.abs(a[i + 1]! - b[i + 1]!);
    const blue = Math.abs(a[i + 2]! - b[i + 2]!);
    const max = Math.max(r, g, blue);
    sum += r + g + blue;
    if (max) changed++;
    if (max > 8) above8++;
  }
  return { foreground, changed, diffMask, clippedRgb,
    above8Pct: foreground ? above8 * 100 / foreground : null,
    meanRgb: foreground ? sum / (foreground * 3) : null,
    silhouetteIoU: foreground ? intersection / foreground : null };
}

function exact(a: Uint8Array, b: Uint8Array) {
  let changedRgba = 0;
  for (let i = 0; i < a.length; i++) changedRgba += Number(a[i] !== b[i]);
  return changedRgba;
}

function bounds(camera: PerspectiveCamera, origin: Vector3, min: number[], max: number[]): Box {
  const x: number[] = [], y: number[] = [];
  for (const i of [min[0]!, max[0]!]) for (const j of [min[1]!, max[1]!]) for (const k of [min[2]!, max[2]!]) {
    const p = new Vector3(i, j, k).add(origin);
    if (p.clone().applyMatrix4(camera.matrixWorldInverse).z >= -camera.near) continue;
    p.project(camera);
    x.push((p.x + 1) * size / 2);
    y.push((p.y + 1) * size / 2);
  }
  const clamp = (p: number) => Math.max(0, Math.min(size, p));
  return { x0: clamp(Math.floor(Math.min(...x))), y0: clamp(Math.floor(Math.min(...y))),
    x1: clamp(Math.ceil(Math.max(...x))), y1: clamp(Math.ceil(Math.max(...y))) };
}

function normalized(name: string) {
  return name.toLowerCase().replace(/[._ -]/g, "");
}

function objectFrom(root: Object3D, names: string[]) {
  let result: Object3D | undefined;
  root.traverse(node => { if (names.includes(normalized(node.name))) result = node; });
  if (!result) throw new Error("Missing GLB landmark " + names.join(","));
  return result;
}

function materialSlot(mesh: Mesh, pattern: string) {
  const slots = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return slots.some(material => material.name === pattern);
}

function animate(gltf: GLTF, actor: Actor) {
  const clipName = actor === "w2" ? "W2 authored speech and blink" : "ClinicalIdleConversation";
  const clip = gltf.animations.find(value => value.name === clipName);
  if (!clip) throw new Error("Missing authored animation " + clipName);
  const correction = actor === "tara" ? makeTaraIdleTongueRestClone(gltf.scene, clip) : null;
  const mixer = new AnimationMixer(gltf.scene);
  mixer.clipAction(correction?.clone ?? clip).setLoop(LoopOnce, 1).play();
  const faceSlots: Mesh[] = [], lashSlots: Mesh[] = [], visibleSlots: Mesh[] = [];
  gltf.scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    if (materialSlot(node, skinMaterial[actor])) faceSlots.push(node);
    if (/lash/i.test(node.name) || (Array.isArray(node.material) ? node.material : [node.material]).some(m => /lash/i.test(m.name))) {
      lashSlots.push(node);
    }
    if (node.morphTargetDictionary && (Array.isArray(node.material) ? node.material : [node.material])
      .some(material => material.opacity > 0)) visibleSlots.push(node);
  });
  function read(slots: Mesh[]) {
    return Object.fromEntries(morphNames.map(name => [name, Math.max(0, ...slots.map(node =>
      node.morphTargetInfluences?.[node.morphTargetDictionary?.[name] ?? -1] ?? 0))]));
  }
  const cases = actor === "w2" ? { neutral: 0, aa: 18/24, oo: 28/24, blink: 14/24 } :
    { neutral: 0, aa: 0.78, oo: 1.19, blink: 0.75 };
  function set(pose: keyof typeof cases) {
    mixer.setTime(cases[pose]);
    if (actor === "tara") {
      const cue = pose === "aa" ? mouthNames[0] : pose === "oo" ? mouthNames[1] : undefined;
      for (const mesh of visibleSlots) for (const name of morphNames) {
        const target = mesh.morphTargetDictionary?.[name];
        if (target === undefined || !mesh.morphTargetInfluences) continue;
        mesh.morphTargetInfluences[target] = name === cue ? 0.82 : blinkNames.includes(name) && pose === "blink" ? 1 : 0;
      }
    }
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse(node => { if (node instanceof SkinnedMesh) node.skeleton.update(); });
    const face = read(faceSlots), lashes = read(lashSlots);
    if (pose === "aa" && !(face.viseme_aa! > .75) || pose === "oo" && !(face.viseme_O! > .75) ||
      pose === "blink" && blinkNames.some(name => !(face[name]! > .95 && lashes[name]! > .95))) {
      throw new Error("Vacuous face/lash motion " + actor + "/" + pose + " " + JSON.stringify({face, lashes}));
    }
    return { face, lashes };
  }
  return { set, stop: () => mixer.stopAllAction(), cases, receipt: {
    name: clipName, duration: clip.duration, tracks: clip.tracks.length,
    tongueCorrection: correction?.edit ?? null,
    fixture: actor === "w2" ? "authored face/lash clip" : "authored idle with controlled face/lash morph probes",
  } };
}

async function loader(url: string, file: File) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error("Could not serve " + url);
  const input = await response.arrayBuffer();
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", input)), v => v.toString(16).padStart(2, "0")).join("");
  if (input.byteLength !== file.bytes || hash !== file.sha256) throw new Error("GLB wire fingerprint mismatch " + url);
  const gltf = await createSkinShadeGLTFLoader().parseAsync(input, new URL(url, location.href).href);
  const entry = performance.getEntriesByName(new URL(url, location.href).href).at(-1) as PerformanceResourceTiming | undefined;
  return { gltf, wire: { hash, bytes: input.byteLength, encoded: entry?.encodedBodySize ?? null, loader: "createSkinShadeGLTFLoader" } };
}

function makeStudy(actor: Actor, options: { taraThreeShadows?: boolean } = {}) {
  installStablePortraitPcf();
  const scene = new Scene();
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setClearColor(0x6c6c6c, 0);
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, false);
  renderer.toneMapping = AgXToneMapping;
  renderer.toneMappingExposure = .8;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const gl = renderer.getContext();
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const gpu = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  const rgba = new Float32Array(64 * 32 * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([.15, .15, .15, 1], i);
  const environment = new DataTexture(rgba, 64, 32, RGBAFormat, FloatType);
  environment.mapping = EquirectangularReflectionMapping;
  environment.needsUpdate = true;
  scene.environment = environment;
  const lights = [{ name: "key", az: -40, el: 30, energy: 2.5 }, { name: "fill", az: 60, el: 10, energy: .5 },
    { name: "rim", az: 160, el: 20, energy: 4 }].map(settings => {
    const light = new DirectionalLight(new Color(0xffffff), settings.energy);
    light.name = settings.name;
    // Tara's established skin-shader fixture casts one key shadow. Three
    // casting lights plus the regional maps exceed its backend sampler limit.
    light.castShadow = actor === "w2" || options.taraThreeShadows || settings.name === "key";
    light.shadow.mapSize.set(2048, 2048);
    Object.assign(light.shadow.camera, { left: -.22, right: .22, top: .22, bottom: -.22, near: 1.55, far: 2.48 });
    light.shadow.camera.updateProjectionMatrix();
    light.shadow.bias = -.00005;
    light.shadow.normalBias = .00015;
    light.shadow.radius = 2;
    scene.add(light, light.target);
    return { light, az: settings.az, el: settings.el };
  });
  const full = new Map<string, Uint8Array>();
  const room = new Map<string, Uint8Array>();
  const masks = new Map<string, Uint8Array>();
  const suspectedGroups = { jeans: 1, shirt: 2, hair: 3, skin: 4, other: 5, shoes: 6 };
  const diagnostics = new Set(["10ft/oblique/mirrored/neutral", "3ft/front/studio/blink"]);
  const anchor = new Vector3();
  let active: Awaited<ReturnType<typeof loader>>;
  let motion: ReturnType<typeof animate>;
  let upgrade: Awaited<ReturnType<typeof applyRegionalUpgrade>> | undefined;

  async function load(url: string, file: File, isFull: boolean) {
    if (upgrade) throw new Error("Dispose regional patch before actor replacement");
    if (active) {
      motion.stop();
      scene.remove(active.gltf.scene);
      active.gltf.scene.traverse(node => {
        if (!(node instanceof Mesh)) return;
        node.geometry.dispose();
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) material.dispose();
      });
    }
    active = await loader(url, file);
    const root = active.gltf.scene;
    scene.add(root);
    if (actor === "w2") installOcularTreatment(root, { eye: "source-ior", lash: "indirect-diffuse" });
    const body: Mesh[] = [];
    let triangles = 0, skinned = 0, skinHooks = 0, embeddedLightsDisabled = 0;
    root.traverse(node => {
      if ((node as DirectionalLight).isLight) {
        node.visible = false;
        embeddedLightsDisabled++;
      }
      if (!(node instanceof Mesh)) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      triangles += (node.geometry.index?.count ?? node.geometry.attributes.position!.count) / 3;
      skinned += Number(node instanceof SkinnedMesh);
      skinHooks += materials.filter(material => material.customProgramCacheKey().includes("openclinxr-skin-shade:")).length;
      node.frustumCulled = false;
      node.receiveShadow = materials.some(material => material instanceof MeshStandardMaterial && material.opacity > 0);
      node.castShadow = node.receiveShadow && materials.some(material => material.opacity > 0 &&
        (!material.transparent || material.alphaTest > 0) && !/cornea|eyelash/i.test(material.name));
      if (materialSlot(node, skinMaterial[actor])) body.push(node);
    });
    motion = animate(active.gltf, actor);
    motion.set("neutral");
    if (isFull) {
      const pair = ["eyel", "eyer"].map(name => objectFrom(root, [name]).getWorldPosition(new Vector3()));
      const neutral = pair[0]!.clone().lerp(pair[1]!, .5);
      if (actor === "w2") neutral.set(0, 1.452, neutral.z);
      else neutral.y -= .035;
      const ray = new Raycaster(neutral.clone().add(new Vector3(0, 0, 1)), new Vector3(0, 0, -1), 0, 2);
      const hit = ray.intersectObjects(body, false)[0];
      if (!hit) throw new Error("Could not locate neutral skin in " + actor);
      anchor.copy(hit.point);
    }
    return { wire: active.wire, clip: motion.receipt, triangles, skinned, skinHooks, embeddedLightsDisabled, anchor: anchor.toArray() };
  }

  async function catalog(route: string, region: string) {
    const { catalog: manifest, url } = await loadHumanoidLodCatalog(route);
    const select = (query?: Parameters<typeof resolveHumanoidLodSelection>[2]) => {
      const choice = resolveHumanoidLodSelection(manifest, url, query);
      return { tier: choice.tier, usedInspectionFallback: choice.usedInspectionFallback,
        asset: { ...choice.asset, url: choice.asset.url.pathname },
        regional: choice.regional ? { ...choice.regional, url: choice.regional.url.pathname } : null };
    };
    return { initial: select(), approach: select({ tier: "approach" }), face: select({ region }),
      unsupported: select({ region: "unknown-verification-region" }), anatomyProfile: manifest.anatomyProfile };
  }

  async function apply(url: string, expectedSha256: string) {
    if (upgrade) throw new Error("Regional upgrade already active");
    upgrade = await applyRegionalUpgrade(active.gltf, url, { expectedSha256 });
    const entry = performance.getEntriesByName(new URL(url, location.href).href).at(-1) as PerformanceResourceTiming | undefined;
    return { details: upgrade.receipt, transferBytes: entry?.encodedBodySize ?? null };
  }
  function rollback() {
    if (!upgrade) throw new Error("No region to roll back");
    upgrade.dispose();
    upgrade = undefined;
  }

  function cameraAt(radius: Radius, view: View, lightSetting: Light) {
    const rad = Math.PI * azimuth[view] / 180;
    const camera = new PerspectiveCamera(fov, 1, .005, 15);
    camera.position.copy(anchor).addScaledVector(new Vector3(Math.sin(rad), 0, Math.cos(rad)), radii[radius]);
    camera.lookAt(anchor);
    camera.updateMatrixWorld(true);
    const target = anchor.clone().add(new Vector3(0, .02, -.12));
    for (const { light, az, el } of lights) {
      const sign = light.name === "key" && lightSetting === "mirrored" ? -1 : 1;
      const a = az * Math.PI / 180 * sign, e = el * Math.PI / 180;
      light.position.copy(target).addScaledVector(new Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)), 2);
      light.target.position.copy(target);
    }
    return camera;
  }

  function draw(camera: PerspectiveCamera) {
    renderer.render(scene, camera);
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error("Frame read failed: WebGL " + error);
    return pixels;
  }

  function classify(camera: PerspectiveCamera) {
    const previous = renderer.shadowMap.enabled;
    const swaps = new Map<Mesh, Mesh["material"]>();
    const replacements = new Map<MeshStandardMaterial, MeshBasicMaterial>();
    active.gltf.scene.traverse(node => {
      if (!(node instanceof Mesh)) return;
      swaps.set(node, node.material);
      function maskingMaterial(material: MeshStandardMaterial) {
        const cached = replacements.get(material);
        if (cached) return cached;
        const name = material.name;
        const group = /_jeans_/.test(name) ? "jeans" : /_t_shirt/.test(name) ? "shirt" :
          /footwear|shoe/.test(name) ? "shoes" : /hair/.test(name) ? "hair" :
          name === skinMaterial.tara ? "skin" : "other";
        const id = suspectedGroups[group];
        const color = [Number(Boolean(id & 4)), Number(Boolean(id & 2)), Number(Boolean(id & 1))];
        const masked = new MeshBasicMaterial({ side: material.side, map: material.map ?? null, alphaMap: material.alphaMap ?? null,
          opacity: material.opacity, alphaTest: material.alphaTest, transparent: material.transparent,
          depthWrite: material.depthWrite, depthTest: material.depthTest, toneMapped: false });
        masked.customProgramCacheKey = () => "classify-humanoid-lod-" + group;
        masked.onBeforeCompile = shader => {
          shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>",
            "#include <map_fragment>" + String.fromCharCode(10) + "diffuseColor.rgb = vec3(" + color.map(value => value.toFixed(1)).join(",") + ");");
        };
        replacements.set(material, masked);
        return masked;
      }
      node.material = Array.isArray(node.material) ? node.material.map(maskingMaterial) : maskingMaterial(node.material);
    });
    renderer.shadowMap.enabled = false;
    try { return draw(camera); }
    finally {
      for (const [mesh, material] of swaps) mesh.material = material;
      for (const material of replacements.values()) material.dispose();
      renderer.shadowMap.enabled = previous;
    }
  }

  function capture(arm: Arm, radius: Radius, view: View, light: Light) {
    const camera = cameraAt(radius, view, light);
    const roi = {
      foreground: { x0: 0, y0: 0, x1: size, y1: size },
      face: bounds(camera, anchor, [-.096, -.08, -.07], [.096, .11, .009]),
      eyes: bounds(camera, anchor, [view === "front" ? -.064 : .016, .012, -.07], [.063, .054, .002]),
      cheek: bounds(camera, anchor, [.023, -.035, -.065], [.054, .014, .001]),
      lips: bounds(camera, anchor, [-.037, -.06, -.064], [.037, -.010, .002]),
      mouthInset: bounds(camera, anchor,
        [-.027, actor === "tara" ? -.034 : -.042, -.023], [.027, actor === "tara" ? -.022 : -.024, -.009]),
      neck: bounds(camera, anchor, [-.085, -.236, -.145], [.085, -.094, -.03]),
    };
    const rows = {};
    for (const pose of Object.keys(motion.cases) as (keyof typeof motion.cases)[]) {
      const key = [radius, view, light, pose].join("/");
      const cues = motion.set(pose);
      const pixels = draw(camera);
      const png = renderer.domElement.toDataURL("image/png");
      const control = arm === "full" ? draw(camera) : full.get(key);
      if (!control) throw new Error("Missing full framebuffer " + key);
      if (arm === "full") full.set(key, pixels);
      if (arm === "room") room.set(key, pixels);
      const roomFrame = room.get(key);
      const beauty = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
      if (arm === "full" && actor === "tara" && diagnostics.has(key)) masks.set(key, classify(camera));
      const mask = masks.get(key);
      const materialBreakdown = mask ? Object.fromEntries(Object.entries(suspectedGroups)
        .map(([label, value]) => [label, compare(control, pixels, roi.foreground, mask, value)])) : null;
      function metrics(reference: Uint8Array) {
        return Object.fromEntries(Object.entries(roi).map(([region, box]) => [region, compare(reference, pixels, box)]));
      }
      rows[key] = { png, cues, frameMetrics: metrics(control),
        roomMetrics: roomFrame ? metrics(roomFrame) : null,
        repeatRgbaChanges: arm === "full" ? exact(control, pixels) :
          arm === "rollback" ? exact(roomFrame!, pixels) : null,
        beauty, ...(materialBreakdown ? { materialBreakdown } : {}) };
    }
    return { roi, camera: { target: anchor.toArray(), position: camera.position.toArray(), distanceM: camera.position.distanceTo(anchor) }, rows };
  }

  return { load, catalog, apply, rollback, capture, info: { gpu, three: REVISION, fragmentTextureUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
    shadowCastingLights: lights.filter(({ light }) => light.castShadow).map(({ light }) => light.name), size, fov, radii, azimuth, thresholds } };
}

Object.assign(window, { setupHumanoidVerification: (actor: Actor, options?: Parameters<typeof makeStudy>[1]) => {
  const study = makeStudy(actor, options);
  Object.assign(window, { humanoidVerification: study });
  return study.info;
} });
