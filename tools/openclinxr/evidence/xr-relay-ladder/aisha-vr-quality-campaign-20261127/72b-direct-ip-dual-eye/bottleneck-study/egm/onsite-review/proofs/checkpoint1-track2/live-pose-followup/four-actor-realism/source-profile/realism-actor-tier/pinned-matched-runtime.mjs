// pinned-matched-runtime.mjs — matched A/B actor runtime: stock 4x Aisha (arm A)
// vs 3x Aisha + Kevin in the D slot (arm B). Every other variable is pinned:
// same 4 rigs, same B/C/D transforms, global ?edge=both, baseline Aisha
// hair/brows/lashes, full live shadows, 4x source AA, same raster/timing.
//
// Strongest simple seam: Kevin is loaded ONCE, ahead of the clone hook, with
// the page's own pinned GLTFLoader (no new loader, no rig fork). The B-arm
// hook then substitutes ONLY the clone-D source + clip. No per-frame mode
// eval in timed draws: update() chains a fixed mixer array built at setup.
// All other Three scene state is untouched. Clinical case pose is evidence
// only; no demo/product implication.
//
// Why ?edge=both is safe here: Kevin NEVER passes through
// prepareAishaAssets(actorOverride), whose Auburn-hair gate fails closed on
// non-Aisha bytes (hair-material-not-found). Kevin loads via raw
// GLTFLoader.loadAsync and keeps its own mhair02/brow/lash materials; the
// sealed Aisha hair/brow/lash path still sees only Aisha bytes. The prior
// 4+1 proposal needed ?edge=door only because it reused the override path.
//
// Inert on import: no scene/renderer/DOM/IO/git writes.
export const KEVIN_PIN = Object.freeze({
  name: 'mpfb-peds-nurse-kevin',
  role: 'nurse (scrub shirt/pants, distinct from sealed peds_anxious_parent actor)',
  commit: 'd26ff9d99078a51373e401583e9861c41c7d79f2',
  branch: 'origin/claude/minimax-skin-station',
  path: 'apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb',
  provenancePath: 'apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.provenance.json',
  sha256: '67eb003beac14e26b2de6b669103852c57e8cdf8b74ce6ca53b653d3664f5b2f',
  bytes: 22723964,
  glbMagic: 'glTF',
  rig: Object.freeze({ joints: 137, skins: 1, meshes: 10 }),
  clip: Object.freeze({ name: 'ClinicalIdleConversation', durationSeconds: 3.75, channels: 411 }),
  visemes: Object.freeze(['viseme_CH', 'viseme_DD', 'viseme_E', 'viseme_FF', 'viseme_I', 'viseme_O', 'viseme_PP', 'viseme_RR', 'viseme_SS', 'viseme_TH', 'viseme_U', 'viseme_aa', 'viseme_kk', 'viseme_nn', 'viseme_sil']),
  jointsRequired: Object.freeze(['upperarm01.L', 'upperarm01.R', 'lowerarm01.L', 'lowerarm01.R', 'head', 'eye.L', 'eye.R']),
  hairMarker: 'mhair02',
  license: 'evidence-only: mpfb2_makehuman_license_not_reverified_at_promotion (no production/commercial claim)',
});

// Matched variables: identical slot geometry to the stock four-actor overlay
// (four-actor-clone-hook.mjs FOUR_ACTOR_DEFAULTS). Only names[2] changes
// (Aisha-D -> Kevin) and only the D source/clip change. Edge, shadows,
// detail, raster and timing are pinned equal on both arms.
export const MATCHED_AB = Object.freeze({
  fixture: 'matched-actor-overlay-v1',
  edge: 'both',
  names: Object.freeze(['Aisha-B', 'Aisha-C', 'Kevin']),
  offsets: Object.freeze([[-1.15, 0, 0], [1.15, 0, 0], [0, 0, -1.1]]),
  phases: Object.freeze([0.4, 0.8, 1.2]),
  kevinSlot: 2,
  kevinRoute: '/kevin-full.glb',
  guards: Object.freeze({
    spacingMetres: 0.8,
    shadows: 'castShadow+receiveShadow preserved on every SkinnedMesh (live, not baked)',
    camera: 'unchanged SETTINGS.cameraPosition/target/fov (same fixture)',
    detail: 'high profile + applySourceAA(4) + configureShadows(2048,2,false) on both arms',
  }),
  reuse: Object.freeze({
    loader: 'page-pinned GLTFLoader (no new loader dependency)',
    skeleton: 'pinned SkeletonUtils.clone (same call the stock hook uses)',
    aishaPath: 'sealed prepareAishaAssets(ACTOR_ROUTE) untouched; Kevin bypasses it so ?edge=both holds',
  }),
});

export const MATCHED_WITNESS_NAMES = Object.freeze(['Aisha', 'Aisha-B', 'Aisha-C', 'Kevin']);

function isFiniteVec3(v) {
  return Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));
}

function skinnedMeshesOf(root) {
  const out = [];
  root.traverse((o) => { if (o && o.isSkinnedMesh === true) out.push(o); });
  return out;
}

// Load Kevin ONCE ahead of the clone hook. Returns a scene-detached template
// (named 'Kevin', not added to any scene) plus its idle clip. Throws closed
// on wrong clip/channels/duration or a template with no SkinnedMesh.
export async function preloadKevin(deps = {}) {
  const { GLTFLoader, url, clipName } = deps;
  if (!GLTFLoader || typeof GLTFLoader !== 'function') throw Error('matched: GLTFLoader constructor required');
  if (typeof url !== 'string' || !url) throw Error('matched: kevin url required');
  const want = clipName ?? KEVIN_PIN.clip.name;
  const loader = new GLTFLoader();
  const glb = await loader.loadAsync(url);
  const kevinRoot = glb && glb.scene ? glb.scene : null;
  if (!kevinRoot) throw Error('matched: kevin GLB has no scene');
  const meshes = skinnedMeshesOf(kevinRoot);
  if (!meshes.length) throw Error('matched: kevin template holds no SkinnedMesh');
  const clips = Array.isArray(glb.animations) ? glb.animations : [];
  const kevinClip = clips.find((c) => c && c.name === want) ?? null;
  if (!kevinClip) throw Error(`matched: kevin clip ${want} missing`);
  if (!Array.isArray(kevinClip.tracks) || kevinClip.tracks.length !== KEVIN_PIN.clip.channels) {
    throw Error(`matched: kevin clip channels ${kevinClip.tracks ? kevinClip.tracks.length : 'none'} != ${KEVIN_PIN.clip.channels}`);
  }
  if (!(kevinClip.duration > 0) || Math.abs(kevinClip.duration - KEVIN_PIN.clip.durationSeconds) > 0.001) {
    throw Error(`matched: kevin clip duration ${kevinClip.duration} != ${KEVIN_PIN.clip.durationSeconds}`);
  }
  kevinRoot.name = 'Kevin';
  return Object.freeze({
    kevinRoot,
    kevinClip,
    receipt: Object.freeze({
      pin: KEVIN_PIN.sha256,
      route: url,
      clip: kevinClip.name,
      clipChannels: kevinClip.tracks.length,
      templateMeshes: meshes.length,
    }),
  });
}

// Clone one Aisha root with an independent skeleton/mixer. Mirrors the stock
// four-actor hook exactly (SkeletonUtils.clone re-binds each SkinnedMesh;
// geometry/material shared by reference) without importing that module.
function cloneOneAisha(THREE, SkeletonUtils, scene, sourceActor, clip, offset, phase, name) {
  if (!isFiniteVec3(offset)) throw Error('matched: offset must be a finite [x,y,z]');
  if (!Number.isFinite(phase) || phase < 0) throw Error('matched: phase must be finite >= 0');
  if (typeof name !== 'string' || !name) throw Error('matched: name must be non-empty');
  if (sourceActor.name === name) throw Error('matched: clone name must differ from source');
  const sourceMeshes = skinnedMeshesOf(sourceActor);
  if (!sourceMeshes.length) throw Error('matched: sourceActor holds no SkinnedMesh');
  const root = SkeletonUtils.clone(sourceActor);
  root.name = name;
  const targetPos = sourceActor.position.clone().add(new THREE.Vector3(offset[0], offset[1], offset[2]));
  if (!Number.isFinite(targetPos.x + targetPos.y + targetPos.z)) throw Error('matched: non-finite target');
  root.position.copy(targetPos);
  const cloneMeshes = skinnedMeshesOf(root);
  if (cloneMeshes.length !== sourceMeshes.length) throw Error('matched: mesh count mismatch');
  for (let i = 0; i < cloneMeshes.length; i++) {
    cloneMeshes[i].visible = sourceMeshes[i].visible;
    cloneMeshes[i].castShadow = sourceMeshes[i].castShadow;
    cloneMeshes[i].receiveShadow = sourceMeshes[i].receiveShadow;
  }
  scene.add(root);
  root.updateMatrixWorld(true);
  sourceActor.updateMatrixWorld(true);
  const srcBox = new THREE.Box3().setFromObject(sourceActor);
  const cloneBox = new THREE.Box3().setFromObject(root);
  if (!Number.isFinite(srcBox.min.y) || !Number.isFinite(cloneBox.min.y)) {
    scene.remove(root);
    throw Error('matched: non-finite grounding bounds');
  }
  root.position.y += (srcBox.min.y - cloneBox.min.y);
  root.updateMatrixWorld(true);
  const mixer = new THREE.AnimationMixer(root);
  mixer.clipAction(clip).play();
  const appliedPhase = clip.duration > 0 ? phase % clip.duration : 0;
  mixer.setTime(appliedPhase);
  for (const m of cloneMeshes) {
    for (const b of m.skeleton.bones) {
      for (const sm of sourceMeshes) {
        if (sm.skeleton.bones.some((sb) => sb.uuid === b.uuid)) {
          scene.remove(root);
          throw Error('matched: clone shares bone(s) with source');
        }
      }
    }
    if (sourceMeshes.some((sm) => sm.skeleton === m.skeleton)) {
      scene.remove(root);
      throw Error('matched: clone shares skeleton object with source');
    }
  }
  return { root, mixer, appliedPhase, source: 'aisha-clone' };
}

// Place Kevin in slot D: same offset/phase/grounding/spacing contract as the
// stock D clone, but the source is the preloaded Kevin template (cloned once
// so the template stays pristine) driven by Kevin's own idle clip. Shadow
// parity is enforced (cast+receive on every Kevin SkinnedMesh) to match the
// sealed scene.traverse shadow treatment the Aisha roots receive.
function placeKevin(THREE, SkeletonUtils, scene, sourceActor, kevinTemplate, kevinClip, offset, phase, name) {
  if (!isFiniteVec3(offset)) throw Error('matched: offset must be a finite [x,y,z]');
  if (!Number.isFinite(phase) || phase < 0) throw Error('matched: phase must be finite >= 0');
  if (!kevinTemplate || typeof kevinTemplate.traverse !== 'function') throw Error('matched: kevinTemplate required');
  if (!kevinClip || !(kevinClip.duration > 0) || !Array.isArray(kevinClip.tracks) || !kevinClip.tracks.length) {
    throw Error('matched: valid kevin clip with tracks required');
  }
  if (kevinTemplate.parent) throw Error('matched: kevinTemplate must be scene-detached (preload result)');
  const templateMeshes = skinnedMeshesOf(kevinTemplate);
  if (!templateMeshes.length) throw Error('matched: kevinTemplate holds no SkinnedMesh');
  const root = SkeletonUtils.clone(kevinTemplate);
  root.name = name;
  const targetPos = sourceActor.position.clone().add(new THREE.Vector3(offset[0], offset[1], offset[2]));
  if (!Number.isFinite(targetPos.x + targetPos.y + targetPos.z)) throw Error('matched: non-finite target');
  root.position.copy(targetPos);
  const meshes = skinnedMeshesOf(root);
  if (meshes.length !== templateMeshes.length) throw Error('matched: kevin mesh count mismatch');
  for (const m of meshes) {
    m.visible = true;
    m.castShadow = true;
    m.receiveShadow = true;
  }
  scene.add(root);
  root.updateMatrixWorld(true);
  sourceActor.updateMatrixWorld(true);
  const srcBox = new THREE.Box3().setFromObject(sourceActor);
  const kevinBox = new THREE.Box3().setFromObject(root);
  if (!Number.isFinite(srcBox.min.y) || !Number.isFinite(kevinBox.min.y)) {
    scene.remove(root);
    throw Error('matched: non-finite grounding bounds');
  }
  root.position.y += (srcBox.min.y - kevinBox.min.y);
  root.updateMatrixWorld(true);
  const mixer = new THREE.AnimationMixer(root);
  mixer.clipAction(kevinClip).play();
  const appliedPhase = kevinClip.duration > 0 ? phase % kevinClip.duration : 0;
  mixer.setTime(appliedPhase);
  return { root, mixer, appliedPhase, source: 'kevin-template' };
}

// Factory: makeMatchedActorClone({THREE, SkeletonUtils, kevinTemplate?,
// kevinClip?, mode?, offsets?, phases?, names?}) returns a cloneActor(options)
// with the exact sealed call shape ({scene, sourceActor, clip}) => handle.
// mode 'stock' (arm A): B/C/D Aisha clones, byte-identical contract to the
// stock hook. mode 'kevin' (arm B): B/C Aisha clones + Kevin in slot D at the
// same D transform. The timed update() path chains a fixed mixer array with
// no mode eval per frame.
export function makeMatchedActorClone(deps = {}) {
  const { THREE, SkeletonUtils } = deps;
  if (!THREE || typeof THREE.AnimationMixer !== 'function' || typeof THREE.Box3 !== 'function') {
    throw Error('matched: THREE with AnimationMixer + Box3 required');
  }
  if (!SkeletonUtils || typeof SkeletonUtils.clone !== 'function') {
    throw Error('matched: pinned SkeletonUtils.clone required');
  }
  const mode = deps.mode ?? 'kevin';
  if (mode !== 'stock' && mode !== 'kevin') throw Error('matched: mode must be stock|kevin');
  const offsets = deps.offsets ?? MATCHED_AB.offsets;
  const phases = deps.phases ?? MATCHED_AB.phases;
  const names = deps.names ?? MATCHED_AB.names;
  if (!Array.isArray(offsets) || offsets.length !== 3 || !offsets.every(isFiniteVec3)) {
    throw Error('matched: offsets must be 3 finite [x,y,z]');
  }
  if (!Array.isArray(phases) || phases.length !== 3 || !phases.every((p) => Number.isFinite(p) && p >= 0)) {
    throw Error('matched: phases must be 3 finite >= 0');
  }
  if (!Array.isArray(names) || names.length !== 3 || !names.every((n) => typeof n === 'string' && n)) {
    throw Error('matched: names must be 3 non-empty strings');
  }
  if (new Set(names).size !== 3) throw Error('matched: clone names must be distinct');
  const kevinTemplate = deps.kevinTemplate ?? null;
  const kevinClip = deps.kevinClip ?? null;
  if (mode === 'kevin' && (!kevinTemplate || !kevinClip)) {
    throw Error('matched: kevin mode requires preloaded kevinTemplate + kevinClip (call preloadKevin once ahead)');
  }
  if (mode === 'stock' && (kevinTemplate || kevinClip)) {
    throw Error('matched: stock mode takes no kevin source (arm A is pure Aisha)');
  }
  return function matchedActorClone(options = {}) {
    const { scene, sourceActor, clip } = options;
    if (!scene || typeof scene.add !== 'function') throw Error('matched: scene with add() required');
    if (!sourceActor || typeof sourceActor.traverse !== 'function' || !sourceActor.parent) {
      throw Error('matched: sourceActor must be added to the scene');
    }
    if (!clip || !(clip.duration > 0) || !Array.isArray(clip.tracks) || !clip.tracks.length) {
      throw Error('matched: valid idle clip with tracks required');
    }
    const added = [];
    try {
      added.push({ ...cloneOneAisha(THREE, SkeletonUtils, scene, sourceActor, clip, offsets[0], phases[0], names[0]), name: names[0], offset: offsets[0], phase: phases[0], clip: clip.name });
      added.push({ ...cloneOneAisha(THREE, SkeletonUtils, scene, sourceActor, clip, offsets[1], phases[1], names[1]), name: names[1], offset: offsets[1], phase: phases[1], clip: clip.name });
      if (mode === 'stock') {
        added.push({ ...cloneOneAisha(THREE, SkeletonUtils, scene, sourceActor, clip, offsets[2], phases[2], names[2] === 'Kevin' ? 'Aisha-D' : names[2]), name: names[2] === 'Kevin' ? 'Aisha-D' : names[2], offset: offsets[2], phase: phases[2], clip: clip.name });
      } else {
        added.push({ ...placeKevin(THREE, SkeletonUtils, scene, sourceActor, kevinTemplate, kevinClip, offsets[2], phases[2], names[2]), name: names[2], offset: offsets[2], phase: phases[2], clip: kevinClip.name });
        if (typeof deps.dedupeReplacement === 'function') {
          const share = deps.dedupeReplacement(added[2].root, kevinTemplate);
          if (!(share.applied || share.reason === 'nothing-shareable')) {
            throw Error('replacement skeleton proof refused: ' + share.reason);
          }
        }
      }
    } catch (e) {
      for (const a of added) { try { scene.remove(a.root); } catch {} }
      throw e;
    }
    const origins = [sourceActor.position, ...added.map((a) => a.root.position)];
    for (let i = 0; i < origins.length; i++) {
      for (let j = i + 1; j < origins.length; j++) {
        if (origins[i].distanceTo(origins[j]) < MATCHED_AB.guards.spacingMetres) {
          for (const a of added) { try { scene.remove(a.root); } catch {} }
          throw Error(`matched: spacing < ${MATCHED_AB.guards.spacingMetres}m between actor ${i} and ${j} (no duplicate-transform claims)`);
        }
      }
    }
    let disposed = false;
    const receipt = Object.freeze({
      fixture: MATCHED_AB.fixture,
      mode,
      edge: MATCHED_AB.edge,
      actorCount: 4,
      count: 4,
      distinctActor: mode === 'kevin'
        ? Object.freeze({ name: 'Kevin', slot: MATCHED_AB.kevinSlot, clip: kevinClip.name, pin: KEVIN_PIN.sha256.slice(0, 16) + '…' })
        : null,
      clones: Object.freeze(added.map((a) => Object.freeze({
        name: a.name,
        source: a.source,
        clip: a.clip,
        offset: Object.freeze([...a.offset]),
        position: Object.freeze(a.root.position.toArray()),
        appliedPhaseSeconds: a.appliedPhase,
        casters: skinnedMeshesOf(a.root).filter((m) => m.castShadow === true).length,
        meshes: skinnedMeshesOf(a.root).length,
      }))),
      witness: Object.freeze({
        how: 'scene.traverse count of Group roots named Aisha/Aisha-B/Aisha-C/Kevin (kevin arm) with distinct world positions + SkinnedMesh castShadow census + geometry/material census (see cpu probe)',
        noDuplicateClaim: 'any pairwise spacing < 0.8m or shared skeleton/bone fails closed; no count claim from a clone sharing a transform or skeleton',
      }),
    });
    return Object.freeze({
      root: added[0].root,
      mixer: added[0].mixer,
      receipt,
      update(dtSeconds) {
        if (disposed) throw Error('matched: handle disposed');
        if (!Number.isFinite(dtSeconds) || dtSeconds < 0) throw Error('matched: dtSeconds finite >= 0');
        let t = 0;
        for (const a of added) {
          if (!deps.freezeAtPhase) a.mixer.update(dtSeconds);
          a.root.updateMatrixWorld(true);
          t = a.mixer.time;
        }
        return t;
      },
      dispose() {
        if (disposed) return false;
        disposed = true;
        for (const a of added) {
          try { a.mixer.stopAllAction(); } catch {}
          try { a.mixer.uncacheRoot(a.root); } catch {}
          try { scene.remove(a.root); } catch {}
        }
        return true;
      },
    });
  };
}
