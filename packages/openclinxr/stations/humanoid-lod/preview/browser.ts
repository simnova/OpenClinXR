import {
  AgXToneMapping, AnimationMixer, Color, DataTexture, DirectionalLight, EquirectangularReflectionMapping,
  FloatType, Group, Mesh, MeshStandardMaterial, PCFShadowMap, PerspectiveCamera, Raycaster, RGBAFormat,
  Scene, SkinnedMesh, Texture, Vector3, WebGLRenderer,
} from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { VRButton } from "three/addons/webxr/VRButton.js";
import { createSkinShadeGLTFLoader } from "@openclinxr/xr-scene/skin-shade-loader";
import { installStablePortraitPcf } from "../../../../../tools/openclinxr/evidence/makehuman-meshopt-study/realism-light/stable-pcf.js";
import { installOcularTreatment } from "../../../../../tools/openclinxr/evidence/makehuman-meshopt-study/station-parity/two-view/ocular/treatment.js";
import { makeTaraIdleTongueRestClone } from "../../../../../tools/openclinxr/evidence/makehuman-meshopt-study/mouth-live/authored-chin.js";
import { applyRegionalUpgrade, loadHumanoidLodCatalog, resolveHumanoidLodSelection } from "../src/index.js";
import type { HumanoidLodTier } from "../src/index.js";
import { createImmersiveControls } from "./immersive-controls.js";
import { measureViewer, moveWithThumbstick, placeStandingSpawn, walkingBand, walkingThresholds, type WalkingBand } from "./walking.js";

type Actor = "w2" | "tara";
type Mode = "auto" | "face" | "full";
type Asset = Awaited<ReturnType<typeof loadActor>>;
type Patch = Awaited<ReturnType<typeof applyRegionalUpgrade>>;
const viewport = document.querySelector("#viewport")!;
const state = document.querySelector("#state")!;
const requestStatus = document.querySelector("#requests")!;
const scene = new Scene();
scene.background = new Color("#555b60");
const rig = new Group();
const camera = new PerspectiveCamera(65, 1, .008, 50);
rig.add(camera);
scene.add(rig);
const renderer = new WebGLRenderer({ antialias: true });
renderer.toneMapping = AgXToneMapping;
renderer.toneMappingExposure = .8;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFShadowMap;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType("local-floor");
const xrDisplay = { framebufferScale: .8, foveation: .5 };
renderer.xr.setFramebufferScaleFactor(xrDisplay.framebufferScale);
renderer.xr.setFoveation(xrDisplay.foveation);
viewport.append(renderer.domElement);
document.querySelector("#xr")!.append(VRButton.createButton(renderer));
installStablePortraitPcf();

const lightRig = [
  { az: -40, el: 30, energy: 2.5 }, { az: 60, el: 10, energy: .5 }, { az: 160, el: 20, energy: 4 },
].map(({ az, el, energy }, index) => {
  const light = new DirectionalLight(0xffffff, energy);
  light.castShadow = index === 0;
  light.shadow.mapSize.set(1024, 1024);
  Object.assign(light.shadow.camera, { left: -.35, right: .35, top: .35, bottom: -.35, near: 1.3, far: 2.8 });
  light.shadow.camera.updateProjectionMatrix();
  light.shadow.bias = -.00005;
  light.shadow.normalBias = .00015;
  light.shadow.radius = 2;
  scene.add(light, light.target);
  const a = az * Math.PI / 180;
  const e = el * Math.PI / 180;
  return { light, offset: new Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).multiplyScalar(2) };
});
const pixels = new Float32Array(64 * 32 * 4);
for (let i = 0; i < pixels.length; i += 4) pixels.set([.15, .15, .15, 1], i);
const environment = new DataTexture(pixels, 64, 32, RGBAFormat, FloatType);
environment.mapping = EquirectangularReflectionMapping;
environment.needsUpdate = true;
scene.environment = environment;

const start = performance.now();
const catalogs = new Map<Actor, Awaited<ReturnType<typeof loadHumanoidLodCatalog>>>();
const actorCache = new Map<HumanoidLodTier, Asset>();
const transfers: { path: string; bytes: number }[] = [];
let desiredActor: Actor = "w2";
let activeActorId: Actor | undefined;
let active: Asset | undefined;
let activePatch: Patch | undefined;
let distance = 3.048;
let yaw = 0;
let mode: Mode = "auto";
let task: AbortController | undefined;
let frames = 0;
let lastXRChoice = "";
let xrSpawned = false;
let xrBand: WalkingBand = "room";
let xrPose: ReturnType<typeof measureViewer> | undefined;
let previousXRTime: number | undefined;
const frameWaiters: (() => void)[] = [];
const nextRenderFrame = () => new Promise<void>(resolve => frameWaiters.push(resolve));
let shaderError: string | undefined;
let status = "";
renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
  shaderError = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)].join("\n");
};

function statusText(text: string) { status = text; state.textContent = text; }
const immersiveControls = createImmersiveControls(scene, rig, error => statusText("Could not exit VR. " + String(error)));
function transfer(path: string, bytes: number) {
  transfers.push({ path, bytes });
  requestStatus.textContent = transfers.map(row => row.path.split("/").filter(Boolean).slice(-2).join("/") + " · " +
    (row.bytes / 1e6).toFixed(2) + " MB").join("  |  ");
}

function focus(asset: GLTF, id: Actor) {
  const body: Mesh[] = [];
  const eyes: Vector3[] = [];
  const skin = id === "w2" ? "Human.body W2 portable" : "mpfb_skin_peds_anxious_parent";
  asset.scene.updateMatrixWorld(true);
  asset.scene.traverse(node => {
    const name = node.name.toLowerCase().replace(/[._ -]/g, "");
    if (name === "eyel" || name === "eyer") eyes.push(node.getWorldPosition(new Vector3()));
    if (!(node instanceof Mesh)) return;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    if (materials.some(material => material.name === skin)) body.push(node);
  });
  const target = eyes.length === 2 ? eyes[0]!.clone().lerp(eyes[1]!, .5) : new Vector3(0, 1.45, .1);
  if (id === "w2") target.set(0, 1.452, target.z);
  else target.y -= .035;
  return new Raycaster(target.clone().add(new Vector3(0, 0, 1)), new Vector3(0, 0, -1), 0, 2)
    .intersectObjects(body, false)[0]?.point ?? target;
}

async function loadActor(id: Actor, tier: HumanoidLodTier, selected: { url: URL; bytes: number }, signal: AbortSignal) {
  const response = await fetch(selected.url, { signal });
  if (!response.ok) throw new Error("Could not load " + selected.url.pathname);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== selected.bytes) throw new Error("Incomplete tier transfer");
  transfer(selected.url.pathname, bytes.byteLength);
  signal.throwIfAborted();
  const gltf = await createSkinShadeGLTFLoader().parseAsync(bytes, selected.url.href);
  const ocular = id === "w2" ? installOcularTreatment(gltf.scene, { eye: "source-ior", lash: "indirect-diffuse" }) : null;
  gltf.scene.traverse(node => {
    if (node instanceof DirectionalLight || "isLight" in node) node.visible = false;
    if (!(node instanceof Mesh)) return;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    node.frustumCulled = false;
    node.receiveShadow = materials.some(material => material instanceof MeshStandardMaterial && material.opacity > 0);
    node.castShadow = node.receiveShadow && materials.some(material => material.opacity > 0 &&
      (!material.transparent || material.alphaTest > 0) && !/cornea|eyelash/i.test(material.name));
  });
  const clipName = id === "w2" ? "W2 authored speech and blink" : "ClinicalIdleConversation";
  const original = gltf.animations.find(candidate => candidate.name === clipName);
  if (!original) throw new Error("Actor is missing " + clipName);
  const clip = id === "tara" ? makeTaraIdleTongueRestClone(gltf.scene, original).clone : original;
  const mixer = new AnimationMixer(gltf.scene);
  mixer.clipAction(clip).play();
  mixer.setTime(0);
  const item = { id, tier, gltf, ocular, mixer, clip, target: focus(gltf, id) };
  if (signal.aborted) { disposeActor(item); signal.throwIfAborted(); }
  return item;
}

function disposeActor(asset: Asset) {
  asset.mixer.stopAllAction();
  scene.remove(asset.gltf.scene);
  const textures = new Set<Texture>();
  const images = new Set<ImageBitmap>();
  asset.gltf.scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    node.geometry.dispose();
    if (node instanceof SkinnedMesh) node.skeleton.dispose();
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
      material.dispose();
    }
  });
  for (const texture of textures) {
    if (texture.image instanceof ImageBitmap) images.add(texture.image);
    texture.dispose();
  }
  for (const image of images) image.close();
}

function cameraPosition() {
  if (!active) return;
  for (const { light, offset } of lightRig) {
    light.target.position.copy(active.target);
    light.position.copy(active.target).add(offset);
  }
  if (renderer.xr.isPresenting) return;
  camera.position.set(0, 0, 0);
  camera.quaternion.identity();
  const a = yaw * Math.PI / 180;
  rig.position.copy(active.target).add(new Vector3(Math.sin(a), 0, Math.cos(a)).multiplyScalar(distance));
  rig.lookAt(rig.position.clone().multiplyScalar(2).sub(active.target));
}

function requested() {
  if (mode === "full") return { tier: "full" } as const;
  const band = renderer.xr.isPresenting ? xrBand : distance <= .39 ? "face" : distance <= 1.25 ? "approach" : "room";
  if (mode === "face" || band === "face") return { region: "face" } as const;
  return { tier: band } as const;
}

function label(id: Actor) { return id === "w2" ? "W2" : "Tara"; }
function visibleLabel() {
  if (!active) return "";
  const detail = activePatch ? "face detail · room body" : active.tier;
  return label(active.id) + " · " + detail;
}

async function choose() {
  task?.abort();
  const request = new AbortController();
  task = request;
  const id = desiredActor;
  try {
    const entry = catalogs.get(id) ?? await loadHumanoidLodCatalog("/" + id + "/manifest.json", { signal: request.signal });
    request.signal.throwIfAborted();
    catalogs.set(id, entry);
    const selection = resolveHumanoidLodSelection(entry.catalog, entry.url, requested());
    const description = selection.regional ? "face detail" : selection.tier;
    const showing = visibleLabel();
    statusText("Loading " + label(id) + " " + description + (showing ? " · Showing " + showing : "") + "…");
    if (activeActorId !== id) {
      // Keep the currently displayed actor warm until the replacement is ready.
      for (const asset of actorCache.values()) if (asset !== active) disposeActor(asset);
      actorCache.clear();
      activeActorId = id;
    }
    let asset = actorCache.get(selection.tier) ??
      (active?.id === id && active.tier === selection.tier ? active : undefined);
    if (!asset) {
      asset = await loadActor(id, selection.tier, selection.asset, request.signal);
    }
    request.signal.throwIfAborted();
    actorCache.set(selection.tier, asset);
    let incomingPatch: Patch | undefined;
    if (selection.regional && (active !== asset || !activePatch)) {
      incomingPatch = await applyRegionalUpgrade(asset.gltf, selection.regional.url, {
        signal: request.signal, expectedSha256: selection.regional.sha256,
        async prepare({ textures, withMaterials }) {
          for (const texture of textures) {
            await nextRenderFrame();
            request.signal.throwIfAborted();
            renderer.initTexture(texture);
          }
          shaderError = undefined;
          await withMaterials(() => renderer.compileAsync(asset.gltf.scene, camera, scene));
          if (shaderError) throw new Error(shaderError);
        },
      });
      if (request.signal.aborted) { incomingPatch.dispose(); return; }
      transfer(selection.regional.url.pathname, incomingPatch.receipt.bytes);
    }
    if (active !== asset || !selection.regional) {
      activePatch?.dispose();
      activePatch = undefined;
    }
    if (active !== asset) {
      if (active) {
        scene.remove(active.gltf.scene);
        if (active.tier === "full" || active.id !== id) {
          if (actorCache.get(active.tier) === active) actorCache.delete(active.tier);
          disposeActor(active);
        }
      }
      active = asset;
      scene.add(asset.gltf.scene);
      cameraPosition();
    }
    if (incomingPatch) activePatch = incomingPatch;
    if (selection.tier === "room" && !selection.regional) {
      const approach = actorCache.get("approach");
      if (approach) { actorCache.delete("approach"); disposeActor(approach); }
    }
    statusText(visibleLabel() + " · " + asset.clip.name);
  } catch (error) {
    if (!request.signal.aborted) statusText((showingFallback() ? showingFallback() + " · " : "") + String(error));
  }
}
function showingFallback() { return visibleLabel(); }

function press(group: string, button: HTMLButtonElement) {
  document.querySelectorAll(group + " button").forEach(item => item.setAttribute("aria-pressed", String(item === button)));
}
document.querySelectorAll<HTMLButtonElement>("[data-actor]").forEach(button => button.onclick = () => {
  desiredActor = button.dataset["actor"] as Actor;
  press("#actors", button);
  void choose();
});
document.querySelectorAll<HTMLButtonElement>("[data-distance]").forEach(button => button.onclick = () => {
  distance = Number(button.dataset["distance"]);
  press("#range", button);
  cameraPosition();
  void choose();
});
document.querySelectorAll<HTMLButtonElement>("[data-detail]").forEach(button => button.onclick = () => {
  mode = button.dataset["detail"] as Mode;
  press("#detail", button);
  void choose();
});
document.querySelectorAll<HTMLButtonElement>("[data-yaw]").forEach(button => button.onclick = () => {
  yaw = Number(button.dataset["yaw"]);
  press("#angle", button);
  cameraPosition();
});
function resize() {
  if (renderer.xr.isPresenting) return;
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewport);
renderer.xr.addEventListener("sessionstart", () => {
  xrSpawned = false;
  xrPose = undefined;
  xrBand = "room";
  lastXRChoice = "";
  previousXRTime = undefined;
  const session = renderer.xr.getSession();
  if (session) immersiveControls.begin(session);
  mode = "auto";
  press("#detail", document.querySelector<HTMLButtonElement>('[data-detail="auto"]')!);
});
renderer.xr.addEventListener("sessionend", () => {
  lastXRChoice = "";
  xrPose = undefined;
  immersiveControls.stop();
  distance = 3.048;
  mode = "auto";
  press("#range", document.querySelector<HTMLButtonElement>('[data-distance="3.048"]')!);
  press("#detail", document.querySelector<HTMLButtonElement>('[data-detail="auto"]')!);
  cameraPosition();
  resize();
  void choose();
});
renderer.setAnimationLoop((time, frame) => {
  for (const ready of frameWaiters.splice(0)) ready();
  if (active) {
    active.mixer.setTime((performance.now() - start) / 1000 % active.clip.duration);
    const space = renderer.xr.getReferenceSpace();
    const pose = frame && space ? frame.getViewerPose(space) : null;
    if (pose && frame && space) {
      if (!xrSpawned) {
        placeStandingSpawn(rig, pose, active.target, yaw * Math.PI / 180);
        xrSpawned = true;
      }
      const leftStick = [...(renderer.xr.getSession()?.inputSources ?? [])]
        .find(source => source.handedness === "left" && source.gamepad);
      const seconds = previousXRTime === undefined ? 0 : (time - previousXRTime) / 1000;
      previousXRTime = time;
      moveWithThumbstick(rig, pose, active.target, leftStick, seconds);
      immersiveControls.update(frame, space, pose);
      if (renderer.xr.isPresenting) {
        xrPose = measureViewer(rig, pose, active.target);
        xrBand = walkingBand(xrBand, xrPose);
        const key = JSON.stringify(requested());
        if (key !== lastXRChoice) {
          lastXRChoice = key;
          void choose();
        }
      }
    }
  }
  renderer.render(scene, camera);
  frames++;
});
Object.assign(window, { previewReceipt: () => ({ status, frames, active: active?.tier, face: Boolean(activePatch),
  actor: active?.id, time: active?.mixer.time, triangles: renderer.info.render.triangles, transfers, shaderError,
  secure: isSecureContext, xrAPI: Boolean(navigator.xr), immersive: renderer.xr.isPresenting,
  xrSpawned, xrBand, xrPose, walkingThresholds, xrDisplay, controls: immersiveControls.receipt() }) });
void choose();
