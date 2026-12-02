// four-actor-clone-hook.mjs — private overlay (four-actor-realism/ only).
// Drop-in createScene options.cloneActor factory adding THREE extra
// independent Aisha-class actors (B/C/D) in the single cloneActor call the
// sealed createScene makes. No sealed file is modified by this module; the
// coordinator wires it with a one-line overlay patch (see ward-four-actor.patch
// and quest-native-four-actor.patch). Inert on import: no scene/renderer/DOM/IO.
export const FOUR_ACTOR_PROVENANCE = Object.freeze({
  fixture: 'four-actor-overlay-v1',
  plan: 'lane72b four-actor first screen: 3x SkeletonUtils.clone + local finite offsets + grounding + independent mixers + shadow parity',
  default: 'not installed (single-actor baseline pristine)',
});

export const FOUR_ACTOR_DEFAULTS = Object.freeze({
  names: Object.freeze(['Aisha-B', 'Aisha-C', 'Aisha-D']),
  offsets: Object.freeze([[-1.15, 0, 0], [1.15, 0, 0], [0, 0, -1.1]]),
  phases: Object.freeze([0.4, 0.8, 1.2]),
});

function isFiniteVec3(v) {
  return Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));
}

function skinnedMeshesOf(root) {
  const out = [];
  root.traverse((o) => { if (o && o.isSkinnedMesh === true) out.push(o); });
  return out;
}

// Clone one actor root with an independent skeleton/mixer. Mirrors the sealed
// aa-second-actor technique (SkeletonUtils.clone re-binds each SkinnedMesh to a
// cloned skeleton whose bones are the cloned bone nodes; geometry/material are
// shared by reference) without importing the sealed module.
function cloneOne(THREE, SkeletonUtils, scene, sourceActor, clip, offset, phase, name) {
  if (!isFiniteVec3(offset)) throw Error('four-actor: offset must be a finite [x,y,z]');
  if (!Number.isFinite(phase) || phase < 0) throw Error('four-actor: phase must be finite >= 0');
  if (typeof name !== 'string' || !name) throw Error('four-actor: name must be non-empty');
  if (sourceActor.name === name) throw Error('four-actor: clone name must differ from source');
  const sourceMeshes = skinnedMeshesOf(sourceActor);
  if (!sourceMeshes.length) throw Error('four-actor: sourceActor holds no SkinnedMesh');
  const root = SkeletonUtils.clone(sourceActor);
  root.name = name;
  const targetPos = sourceActor.position.clone().add(new THREE.Vector3(offset[0], offset[1], offset[2]));
  if (!Number.isFinite(targetPos.x + targetPos.y + targetPos.z)) throw Error('four-actor: non-finite target');
  root.position.copy(targetPos);
  const cloneMeshes = skinnedMeshesOf(root);
  if (cloneMeshes.length !== sourceMeshes.length) throw Error('four-actor: mesh count mismatch');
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
    throw Error('four-actor: non-finite grounding bounds');
  }
  root.position.y += (srcBox.min.y - cloneBox.min.y);
  root.updateMatrixWorld(true);
  const mixer = new THREE.AnimationMixer(root);
  const action = mixer.clipAction(clip);
  action.play();
  const appliedPhase = clip.duration > 0 ? phase % clip.duration : 0;
  mixer.setTime(appliedPhase);
  // Independence: no shared skeleton objects or bone uuids with the source.
  for (const m of cloneMeshes) {
    for (const b of m.skeleton.bones) {
      for (const sm of sourceMeshes) {
        if (sm.skeleton.bones.some((sb) => sb.uuid === b.uuid)) {
          scene.remove(root);
          throw Error('four-actor: clone shares bone(s) with source');
        }
      }
    }
    if (sourceMeshes.some((sm) => sm.skeleton === m.skeleton)) {
      scene.remove(root);
      throw Error('four-actor: clone shares skeleton object with source');
    }
  }
  return { root, mixer, appliedPhase };
}

// Factory: makeFourActorClone({THREE, SkeletonUtils, offsets?, phases?, names?})
// returns a cloneActor(options) fn with the exact sealed call shape
// ({scene, sourceActor, clip}) => handle. Adds B/C/D, chains their mixers in
// handle.update, disposes all three, and reports actorCount 4. The returned
// handle keeps the sealed single-handle contract so createScene needs only the
// documented one-line wiring patch; runtime witness counts Come from
// handle.receipt + scene traversal (see receipt.witness).
export function makeFourActorClone(deps = {}) {
  const { THREE, SkeletonUtils } = deps;
  if (!THREE || typeof THREE.AnimationMixer !== 'function' || typeof THREE.Box3 !== 'function') {
    throw Error('four-actor: THREE with AnimationMixer + Box3 required');
  }
  if (!SkeletonUtils || typeof SkeletonUtils.clone !== 'function') {
    throw Error('four-actor: pinned SkeletonUtils.clone required');
  }
  const offsets = deps.offsets ?? FOUR_ACTOR_DEFAULTS.offsets;
  const phases = deps.phases ?? FOUR_ACTOR_DEFAULTS.phases;
  const names = deps.names ?? FOUR_ACTOR_DEFAULTS.names;
  if (!Array.isArray(offsets) || offsets.length !== 3 || !offsets.every(isFiniteVec3)) {
    throw Error('four-actor: offsets must be 3 finite [x,y,z] (B/C/D)');
  }
  if (!Array.isArray(phases) || phases.length !== 3 || !phases.every((p) => Number.isFinite(p) && p >= 0)) {
    throw Error('four-actor: phases must be 3 finite >= 0');
  }
  if (!Array.isArray(names) || names.length !== 3 || !names.every((n) => typeof n === 'string' && n)) {
    throw Error('four-actor: names must be 3 non-empty strings');
  }
  if (new Set(names).size !== 3) throw Error('four-actor: clone names must be distinct');
  return function fourActorClone(options = {}) {
    const { scene, sourceActor, clip } = options;
    if (!scene || typeof scene.add !== 'function') throw Error('four-actor: scene with add() required');
    if (!sourceActor || typeof sourceActor.traverse !== 'function' || !sourceActor.parent) {
      throw Error('four-actor: sourceActor must be added to the scene');
    }
    if (!clip || !(clip.duration > 0) || !Array.isArray(clip.tracks) || !clip.tracks.length) {
      throw Error('four-actor: valid idle clip with tracks required');
    }
    const added = [];
    try {
      for (let i = 0; i < 3; i++) {
        added.push({ ...cloneOne(THREE, SkeletonUtils, scene, sourceActor, clip, offsets[i], phases[i], names[i]), name: names[i], offset: offsets[i], phase: phases[i] });
      }
    } catch (e) {
      for (const a of added) { try { scene.remove(a.root); } catch {} }
      throw e;
    }
    // Pairwise spacing guard: fail closed on accidental same-transform clones.
    const origins = [sourceActor.position, ...added.map((a) => a.root.position)];
    for (let i = 0; i < origins.length; i++) {
      for (let j = i + 1; j < origins.length; j++) {
        if (origins[i].distanceTo(origins[j]) < 0.8) {
          for (const a of added) { try { scene.remove(a.root); } catch {} }
          throw Error(`four-actor: spacing < 0.8m between actor ${i} and ${j} (no duplicate-transform claims)`);
        }
      }
    }
    let disposed = false;
    const receipt = Object.freeze({
      fixture: FOUR_ACTOR_PROVENANCE.fixture,
      actorCount: 4,
      // `count` overrides the sealed actorStudy default (count: 2 spread
      // order) so the runtime witness carries 4 without touching sealed code.
      count: 4,
      clones: Object.freeze(added.map((a) => Object.freeze({
        name: a.name,
        offset: Object.freeze([...a.offset]),
        position: Object.freeze(a.root.position.toArray()),
        appliedPhaseSeconds: a.appliedPhase,
        casters: skinnedMeshesOf(a.root).filter((m) => m.castShadow === true).length,
        meshes: skinnedMeshesOf(a.root).length,
      }))),
      witness: Object.freeze({
        how: 'scene.traverse count of Group roots named Aisha/Aisha-B/C/D with distinct world positions + SkinnedMesh castShadow census (see cpu probe)',
        noDuplicateClaim: 'any pairwise spacing < 0.8m or shared skeleton/bone fails closed; no count claim from a clone sharing a transform or skeleton',
      }),
    });
    return Object.freeze({
      // Sealed-compatible primary handle (B); update/dispose chain C/D.
      root: added[0].root,
      mixer: added[0].mixer,
      receipt,
      update(dtSeconds) {
        if (disposed) throw Error('four-actor: handle disposed');
        if (!Number.isFinite(dtSeconds) || dtSeconds < 0) throw Error('four-actor: dtSeconds finite >= 0');
        let t = 0;
        for (const a of added) {
          a.mixer.update(dtSeconds);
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
