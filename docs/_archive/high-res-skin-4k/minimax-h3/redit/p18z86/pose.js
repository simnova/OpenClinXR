// Item 18z86: skinned face frames in stock three 0.184. window.run(actor, frame) poses the GLB, then renders the
// head front and three-quarter under the 18z76 portrait lights. frame: rest | walk@<s> (first clip whose name
// has "walk") | <morph>=<w>[+<morph>=<w>] on every mesh that carries the morph. Returns the PNG and the clip list.
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const W = 1600, H = 800;
const canvas = document.createElement("canvas");
canvas.width = W; canvas.height = H;
document.body.append(canvas);
const renderer = new T.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H, false);
renderer.setScissorTest(true);
renderer.toneMapping = T.ACESFilmicToneMapping;

window.run = async (actor, frameArg) => {
  // "body:<frame>" frames the whole actor instead of the head
  const body = frameArg.startsWith("body:");
  const frame = body ? frameArg.slice(5) : frameArg;
  const gltf = await new GLTFLoader().loadAsync(`/glb/${actor}.glb`);
  const scene = new T.Scene();
  scene.background = new T.Color("#18211d");
  scene.add(gltf.scene);
  const clips = gltf.animations.map((a) => `${a.name}:${a.duration.toFixed(2)}`);
  let used = null;
  if (frame.startsWith("walk@")) {
    const clip = gltf.animations.find((a) => /walk/i.test(a.name));
    const mixer = new T.AnimationMixer(gltf.scene);
    mixer.clipAction(clip).play();
    mixer.setTime(parseFloat(frame.slice(5)));
    used = clip.name;
  } else if (frame !== "rest") {
    for (const part of frame.split("+")) {
      const [name, w] = part.split("=");
      gltf.scene.traverse((o) => {
        const i = o.morphTargetDictionary?.[name];
        if (i !== undefined) o.morphTargetInfluences[i] = parseFloat(w);
      });
    }
  }
  scene.updateMatrixWorld(true);
  let head = null;
  gltf.scene.traverse((o) => { if (o.isBone && /^head$/i.test(o.name)) head = o; });
  const hp = head.getWorldPosition(new T.Vector3());
  const hq = head.getWorldQuaternion(new T.Quaternion());
  const c = body ? new T.Vector3(hp.x, 1.05, hp.z) : hp.clone().add(new T.Vector3(0, 0.025, 0.04).applyQuaternion(hq));
  const dist = body ? 3.4 : 0.75;
  const fwd = new T.Vector3(0, 0, 1).applyQuaternion(hq).setY(0).normalize();
  const lights = new T.Group();
  lights.add(new T.HemisphereLight("#ffffff", "#8a8a8a", 0.8));
  for (const [az, el, col, I] of [[35, 35, "#fff1e0", 2], [-35, 10, "#dfe8ff", 0.6], [180, 40, "#ffffff", 0.5]]) {
    const l = new T.DirectionalLight(col, I);
    const a = T.MathUtils.degToRad(az) + Math.atan2(fwd.x, fwd.z), e = T.MathUtils.degToRad(el);
    l.position.set(c.x + Math.sin(a) * Math.cos(e) * 2, c.y + Math.sin(e) * 2, c.z + Math.cos(a) * Math.cos(e) * 2);
    lights.add(l);
  }
  scene.add(lights);
  for (const [i, az] of [[0, 0], [1, 40]]) {
    const a = T.MathUtils.degToRad(az) + Math.atan2(fwd.x, fwd.z);
    const cam = new T.PerspectiveCamera(18, (W / 2) / H, 0.01, 10);
    cam.position.set(c.x + Math.sin(a) * dist, c.y, c.z + Math.cos(a) * dist);
    cam.lookAt(c);
    renderer.setViewport(i * W / 2, 0, W / 2, H);
    renderer.setScissor(i * W / 2, 0, W / 2, H);
    renderer.render(scene, cam);
  }
  return { png: canvas.toDataURL("image/png"), clips, used };
};
window.ready = true;
