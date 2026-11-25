// Item 18z76: runtime pupil probe page. Stock three 0.184 GLTFLoader (the eye material carries no
// OPENCLINXR_skin_shade, so the skin plugin does not touch it). window.run(actor, rig) renders the eyes
// close up, then a mask pass that classes each eye pixel by its own texel (pupil / iris / sclera) and returns
// mean rendered sRGB per class and screen half, plus the lit PNG.
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const W = 1600, H = 700;
const canvas = document.createElement("canvas");
canvas.width = W; canvas.height = H;
document.body.append(canvas);
const renderer = new T.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H, false);

function rig(scene, name, head) {
  // studio-capture: model-vetting-studio candidate-capture.ts (the glb-grade path).
  // portrait: isolated-subject-rig-variants.ts studio override, vitruvian-compare.ts values.
  renderer.toneMapping = T.NoToneMapping;
  renderer.toneMappingExposure = 1;
  scene.environment = null;
  if (name.startsWith("studio-capture")) {
    scene.add(new T.AmbientLight("#dceee6", 1.5));
    const k = new T.DirectionalLight("#ffffff", 2.4); k.position.set(3, 5, 4); scene.add(k);
    const f = new T.DirectionalLight("#b6d8ca", 1.2); f.position.set(-4, 3, -2); scene.add(f);
    return;
  }
  const st = { keyAzimuthDeg: 35, keyElevationDeg: 35, keyIntensity: 2, fillIntensity: 0.5,
    hemisphereIntensity: 0.55, rimIntensity: 0.5, exposure: 1, environmentIntensity: 0.3 };
  const R = 2, rad = (d) => (d * Math.PI) / 180;
  const place = (az, el) => new T.Vector3(head.x + Math.sin(rad(az)) * Math.cos(rad(el)) * R,
    head.y + Math.sin(rad(el)) * R, head.z + Math.cos(rad(az)) * Math.cos(rad(el)) * R);
  scene.add(new T.HemisphereLight("#ffffff", "#8a8a8a", st.hemisphereIntensity));
  const key = new T.DirectionalLight("#fff1e0", st.keyIntensity); key.position.copy(place(st.keyAzimuthDeg, st.keyElevationDeg)); scene.add(key);
  const fill = new T.DirectionalLight("#dfe8ff", st.fillIntensity); fill.position.copy(place(-st.keyAzimuthDeg, 10)); scene.add(fill);
  const rim = new T.DirectionalLight("#ffffff", st.rimIntensity); rim.position.copy(place(180, 40)); scene.add(rim);
  if (!name.includes("notone")) renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = st.exposure;
  if (!name.includes("noenv")) {
    const pmrem = new T.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    scene.environmentIntensity = name.includes("env1") ? 1 : st.environmentIntensity;
  }
}

const MASK_VS = `#include <common>
#include <skinning_pars_vertex>
uniform mat3 uvT; varying vec2 vUv;
void main() { vUv = (uvT * vec3(uv, 1.0)).xy;
#include <skinbase_vertex>
#include <begin_vertex>
#include <skinning_vertex>
#include <project_vertex>
}`;
const MASK_FS = `uniform sampler2D map; varying vec2 vUv;
void main() { vec3 c = texture2D(map, vUv).rgb; float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // linear thresholds: pupil < 0.0037 (sRGB 12), sclera > 0.30 (sRGB 150)
  gl_FragColor = l < 0.0037 ? vec4(1.0, 0.0, 0.0, 1.0) : l > 0.30 ? vec4(0.0, 0.0, 1.0, 1.0) : vec4(0.0, 1.0, 0.0, 1.0); }`;

function grab() {
  const gl = renderer.getContext();
  const px = new Uint8Array(W * H * 4);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px;
}

window.run = async (actor, rigName, eyeRough) => {
  const gltf = await new GLTFLoader().loadAsync(`/glb/${actor}.glb`);
  const scene = new T.Scene();
  scene.background = new T.Color("#18211d");
  scene.add(gltf.scene);
  scene.updateMatrixWorld(true);
  let eye = null;
  gltf.scene.traverse((o) => { if (o.isMesh && /eyes/i.test(o.material.name) && /makeclothes/i.test(o.material.name)) eye = o; });
  const box = new T.Box3().setFromObject(eye, true);
  const c = box.getCenter(new T.Vector3()), s = box.getSize(new T.Vector3());
  rig(scene, rigName, c);
  const m = eye.material;
  const info = { name: m.name, type: m.type, roughness: m.roughness, metalness: m.metalness,
    envMapIntensity: m.envMapIntensity, specularIntensity: m.specularIntensity ?? null, ior: m.ior ?? null,
    colorSpace: m.map?.colorSpace, eyeBox: [s.x, s.y, s.z].map((v) => +v.toFixed(4)) };
  if (eyeRough != null) m.roughness = eyeRough;
  const cam = new T.PerspectiveCamera(12, W / H, 0.01, 10);
  const d = (s.x * 1.5) / 2 / Math.tan(T.MathUtils.degToRad(12 * W / H) / 2);
  cam.position.set(c.x, c.y, c.z + Math.max(d, 0.15));
  cam.lookAt(c);
  renderer.render(scene, cam);
  const lit = grab();
  const png = canvas.toDataURL("image/png");
  // mask pass: eye by texel class, everything else black (lids and lashes still occlude)
  const black = new T.MeshBasicMaterial({ color: 0 });
  const mask = new T.ShaderMaterial({ vertexShader: MASK_VS, fragmentShader: MASK_FS,
    uniforms: { map: { value: m.map }, uvT: { value: (m.map.updateMatrix(), m.map.matrix) } } });
  scene.background = new T.Color(0);
  renderer.toneMapping = T.NoToneMapping;
  gltf.scene.traverse((o) => { if (o.isMesh) o.material = o === eye ? mask : black; });
  renderer.render(scene, cam);
  const mk = grab();
  const maskPng = canvas.toDataURL("image/png");
  const stats = {};
  for (let i = 0; i < W * H; i++) {
    const r = mk[4 * i], g = mk[4 * i + 1], b = mk[4 * i + 2];
    const cls = r > 200 && g < 50 && b < 50 ? "pupil" : g > 200 && r < 50 && b < 50 ? "iris" : b > 200 && r < 50 && g < 50 ? "sclera" : null;
    if (!cls) continue;
    // screen right half = the actor's right eye (camera looks at the face)
    const key = `${(i % W) < W / 2 ? "L" : "R"}-${cls}`;
    const e = (stats[key] ??= { n: 0, r: 0, g: 0, b: 0, ls: [] });
    e.n++; e.r += lit[4 * i]; e.g += lit[4 * i + 1]; e.b += lit[4 * i + 2];
    e.ls.push(0.2126 * lit[4 * i] + 0.7152 * lit[4 * i + 1] + 0.0722 * lit[4 * i + 2]);
  }
  for (const e of Object.values(stats)) {
    e.ls.sort((a, b) => a - b);
    const q = (p) => +e.ls[Math.floor(p * (e.ls.length - 1))].toFixed(1);
    Object.assign(e, { r: +(e.r / e.n).toFixed(1), g: +(e.g / e.n).toFixed(1), b: +(e.b / e.n).toFixed(1), p10: q(0.1), p50: q(0.5), p90: q(0.9) });
    delete e.ls;
  }
  return { info, stats, png, maskPng };
};
window.ready = true;
