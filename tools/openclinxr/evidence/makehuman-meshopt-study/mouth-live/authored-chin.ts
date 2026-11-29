import {
  AnimationMixer, LoopOnce, MeshBasicMaterial, SkinnedMesh,
  type AnimationClip, type Camera, type Object3D, type Scene, type WebGLRenderer,
} from "three";
import { auditTaraCavity } from "./audit-cavity.js";

export function makeTaraIdleTongueRestClone(actor: Object3D, clip: AnimationClip) {
  const tongue = actor.getObjectByName("tongue00");
  if (!tongue || clip.name !== "ClinicalIdleConversation") throw new Error("Expected Tara's exact idle and tongue00");
  const probe = clip.clone();
  const candidates = probe.tracks.filter(({ name }) => name === "tongue00.position");
  const track = candidates[0];
  if (candidates.length !== 1 || !track || track.getValueSize() !== 3 || track.times.length !== 2) {
    throw new Error("Unexpected authored Tara tongue00 key layout");
  }
  const before = [track.values[1]!, track.values[4]!];
  if (before[0] !== before[1] || Math.abs(Math.abs(before[0]! - tongue.position.y) - 0.012253) > 0.000005) {
    throw new Error("Unexpected fixed local Y offset in Tara's exported idle");
  }
  track.values[1] = tongue.position.y;
  track.values[4] = tongue.position.y;
  const deltas = [];
  if (probe.duration !== clip.duration || probe.tracks.length !== clip.tracks.length) throw new Error("Clone layout changed");
  for (const [i, original] of clip.tracks.entries()) {
    const now = probe.tracks[i]!;
    if (now.name !== original.name || now.times.length !== original.times.length
      || now.values.length !== original.values.length || now.getInterpolation() !== original.getInterpolation()
      || original.times.some((value, index) => now.times[index] !== value)) {
      throw new Error("Clip clone altered a track layout or timestamp");
    }
    for (let j = 0; j < original.values.length; j++) {
      if (now.values[j] !== original.values[j]) deltas.push([now.name, j]);
    }
  }
  if (JSON.stringify(deltas) !== JSON.stringify([[track.name, 1], [track.name, 4]])) {
    throw new Error("Clip clone changed more than the two tongue00 Y values");
  }
  return { clone: probe, edit: { track: track.name, component: "Y", before, after: [track.values[1], track.values[4]],
    deltas, tracksChecked: clip.tracks.length, timesExact: true } };
}

export function auditAuthoredChin(
  actor: Object3D, clip: AnimationClip, scene: Scene, camera: Camera, renderer: WebGLRenderer,
) {
  if (clip.name !== "ClinicalIdleConversation") throw new Error("Expected the exact authored idle clip");
  const marks = new Map([["mpfb_skin_peds_anxious_parent", 0xff0000],
    ["mat_openclinxr_fitted_tongue_mpfb_peds_anxious_parent_mesh", 0x0000ff]]);
  const slots: { mesh: SkinnedMesh; matte: MeshBasicMaterial; original: SkinnedMesh["material"] }[] = [];
  actor.traverse((node) => {
    if (!(node instanceof SkinnedMesh) || Array.isArray(node.material)) return;
    const color = marks.get(node.material.name);
    if (color === undefined) return;
    slots.push({ mesh: node, matte: new MeshBasicMaterial({ color, toneMapped: false, side: node.material.side }),
      original: node.material });
  });
  if (slots.length !== 2) throw new Error("Expected body and fitted tongue semantic slots");
  const tongue = actor.getObjectByName("tongue00");
  if (!tongue) throw new Error("No tongue00 joint");
  const rest = tongue.position.toArray();
  const canvas = document.createElement("canvas");
  canvas.width = renderer.domElement.width;
  canvas.height = renderer.domElement.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const chin = { x: 318, y: 583, width: 108, height: 64 };
  const mixer = new AnimationMixer(actor);
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  function applyPose(time: number) {
    action.paused = false;
    action.enabled = true;
    mixer.setTime(time);
    actor.updateMatrixWorld(true);
  }
  function readMask() {
    renderer.render(scene, camera);
    ctx.drawImage(renderer.domElement, 0, 0);
    const pixels = ctx.getImageData(chin.x, chin.y, chin.width, chin.height).data;
    let pure = 0;
    const bounds = [canvas.width, canvas.height, -1, -1];
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 2]! < 240 || pixels[i]! >= 20 || pixels[i + 1]! >= 20) continue;
      pure++;
      const x = chin.x + (i / 4) % chin.width;
      const y = chin.y + Math.floor(i / 4 / chin.width);
      bounds[0] = Math.min(bounds[0]!, x);
      bounds[1] = Math.min(bounds[1]!, y);
      bounds[2] = Math.max(bounds[2]!, x);
      bounds[3] = Math.max(bounds[3]!, y);
    }
    return { pure, bounds: pure ? bounds : null };
  }
  const times = Array.from({ length: Math.floor(clip.duration * 24) + 1 }, (_, i) => i / 24);
  if (times.at(-1) !== clip.duration) times.push(clip.duration);
  const frames = [];
  const stills: Record<string, string> = {};
  try {
    for (const { mesh, matte } of slots) mesh.material = matte;
    frames.push({ pose: "rest", time: null, tongueJointPosition: rest, ...readMask() });
    for (const time of times) {
      applyPose(time);
      frames.push({ pose: "clip", time, tongueJointPosition: tongue.position.toArray(), ...readMask() });
    }
    const max = frames.slice(1).reduce((a, b) => b.pure > a.pure ? b : a);
    const geometry = [];
    for (const [name, time] of [["start", 0], ["middle", clip.duration / 2], ["peak", max.time!], ["end", clip.duration]] as const) {
      applyPose(time);
      renderer.render(scene, camera);
      stills[name + "-matte"] = renderer.domElement.toDataURL("image/png");
      for (const { mesh, original } of slots) mesh.material = original;
      renderer.render(scene, camera);
      stills[name] = renderer.domElement.toDataURL("image/png");
      const audit = auditTaraCavity(actor, camera);
      const hits = audit.rows.filter(({ y, mesh }) => y >= 389 && /tongue/i.test(mesh));
      geometry.push({ name, time, tongue: audit.tongue, tongueFirstHits: hits.length, examples: hits.slice(0, 3) });
      for (const { mesh, matte } of slots) mesh.material = matte;
    }
    return { clip: clip.name, duration: clip.duration, tracks: clip.tracks.map(({ name }) => name), chin, frames, geometry, stills };
  } finally {
    mixer.stopAllAction();
    for (const { mesh, original, matte } of slots) {
      mesh.material = original;
      matte.dispose();
    }
  }
}
