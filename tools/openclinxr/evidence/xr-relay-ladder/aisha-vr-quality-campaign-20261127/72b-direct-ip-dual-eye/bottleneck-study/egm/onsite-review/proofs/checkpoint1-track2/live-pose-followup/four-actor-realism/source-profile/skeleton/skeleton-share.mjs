// skeleton-share.mjs — opt-in intra-actor Skeleton dedupe (skeleton/ only).
// Inert on import: no scene/renderer/DOM/IO.
//
// Problem (pinned three@0.185.0):
//   SkeletonUtils.clone() (examples/jsm/utils/SkeletonUtils.js, clone traverse)
//   unconditionally does `clonedMesh.skeleton = sourceMesh.skeleton.clone()`
//   per SkinnedMesh, then re-points `.bones` at the cloned bone nodes and
//   re-binds with the mesh bindMatrix. When the source actor shares ONE
//   Skeleton across N mesh nodes (pinned glTF: 1 skin / 10 nodes / 137 joints /
//   19 primitives), one cloned actor ends with N distinct Skeleton objects
//   wrapping identical cloned bones + identical inverse bind matrices.
//   WebGLObjects.update() then calls skeleton.update() once per UNIQUE
//   skeleton per render frame, and each unique skeleton uploads its own bone
//   texture (see WebGLRenderer setProgram boneTexture path).
//
// Treatment (opt-in, fail closed):
//   For ONE cloned actor, share the first rebound clone Skeleton across clones
//   of source meshes ONLY when:
//     (a) the original source meshes share the IDENTICAL source Skeleton
//         object (===), and
//     (b) the rebound cloned bones are identical objects in identical order,
//         and
//     (c) the cloned boneInverses are element-wise exactly identical
//         (Matrix4.elements every ===), and
//     (d) every cloned bone is a fresh clone node (no uuid shared with the
//         source actor), and all cloned bones live under the cloned root.
//   Never shares Skeletons between actors: call once per (sourceRoot,
//   cloneRoot) pair. Every SkinnedMesh bindMode/bindMatrix/bindMatrixInverse,
//   geometry/material/morph/shadow flags are preserved untouched; only the
//   `.skeleton` reference is collapsed. Any ambiguity => applied:false, clone
//   left untouched.
//
// Default: not installed (stock SkeletonUtils.clone behaviour, byte-identical).
// Coordinator selects the candidate via the staging helper in this dir.

export const SKELETON_SHARE_PROVENANCE = Object.freeze({
  fixture: 'skeleton-intra-actor-share-v1',
  pinnedThree: '0.185.0',
  default: 'not installed (stock per-mesh Skeleton clones, byte-identical)',
});

function skinnedMeshesOf(root) {
  const out = [];
  root.traverse((o) => { if (o && o.isSkinnedMesh === true) out.push(o); });
  return out;
}

function matricesExactlyEqual(a, b) {
  if (!a || !b || !a.elements || !b.elements) return false;
  if (a.elements.length !== b.elements.length) return false;
  for (let i = 0; i < a.elements.length; i++) {
    if (!(a.elements[i] === b.elements[i])) return false;
  }
  return true;
}

// Core: dedupe skeletons inside ONE cloned actor.
// Returns { applied, groups, shared, reason } and mutates cloneRoot only on
// full success (all-or-nothing per source-skeleton group).
export function dedupeIntraActorSkeletons(cloneRoot, sourceRoot) {
  if (!cloneRoot || typeof cloneRoot.traverse !== 'function') {
    throw Error('skeleton-share: cloneRoot with traverse() required');
  }
  if (!sourceRoot || typeof sourceRoot.traverse !== 'function') {
    throw Error('skeleton-share: sourceRoot with traverse() required');
  }
  const sourceMeshes = skinnedMeshesOf(sourceRoot);
  const cloneMeshes = skinnedMeshesOf(cloneRoot);
  if (!sourceMeshes.length) throw Error('skeleton-share: source holds no SkinnedMesh');
  if (cloneMeshes.length !== sourceMeshes.length) {
    return { applied: false, groups: 0, shared: 0, reason: 'mesh-count-mismatch' };
  }
  // Geometry-identity pairing: SkeletonUtils.clone reuses geometry by
  // reference in traversal order. Fail closed on any drift.
  for (let i = 0; i < sourceMeshes.length; i++) {
    if (cloneMeshes[i].geometry !== sourceMeshes[i].geometry) {
      return { applied: false, groups: 0, shared: 0, reason: 'geometry-pairing-drift' };
    }
    if (!cloneMeshes[i].skeleton || !sourceMeshes[i].skeleton) {
      return { applied: false, groups: 0, shared: 0, reason: 'missing-skeleton' };
    }
  }
  // Source uuid set (fail closed on bone sharing with source).
  const sourceBoneUuids = new Set();
  for (const m of sourceMeshes) for (const b of m.skeleton.bones) sourceBoneUuids.add(b.uuid);

  // Group clone indices by source Skeleton object identity.
  const groups = new Map(); // Skeleton -> [indices]
  for (let i = 0; i < sourceMeshes.length; i++) {
    const s = sourceMeshes[i].skeleton;
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(i);
  }

  // Pre-validate every multi-mesh group before mutating anything.
  const plans = [];
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue;
    const first = cloneMeshes[idxs[0]].skeleton;
    const n = first.bones.length;
    for (const i of idxs) {
      const sk = cloneMeshes[i].skeleton;
      if (!sk || !Array.isArray(sk.bones) || !Array.isArray(sk.boneInverses)) {
        return { applied: false, groups: 0, shared: 0, reason: 'clone-skeleton-shape' };
      }
      if (sk.bones.length !== n || sk.boneInverses.length !== first.boneInverses.length) {
        return { applied: false, groups: 0, shared: 0, reason: 'bone-count-mismatch' };
      }
      for (let k = 0; k < n; k++) {
        if (sk.bones[k] !== first.bones[k]) {
          return { applied: false, groups: 0, shared: 0, reason: 'clone-bones-not-identical' };
        }
        if (!(sk.boneInverses[k] && first.boneInverses[k] &&
          matricesExactlyEqual(sk.boneInverses[k], first.boneInverses[k]))) {
          return { applied: false, groups: 0, shared: 0, reason: 'bone-inverse-mismatch' };
        }
      }
      // Fresh-clone check: no clone bone may share a uuid with the source.
      for (const b of sk.bones) {
        if (sourceBoneUuids.has(b.uuid)) {
          return { applied: false, groups: 0, shared: 0, reason: 'clone-shares-source-bone' };
        }
      }
    }
    // All clone bones must be reachable under cloneRoot (no cross-actor leak).
    const under = new Set();
    cloneRoot.traverse((o) => { if (o && o.isBone === true) under.add(o); });
    for (const b of first.bones) {
      if (!under.has(b)) return { applied: false, groups: 0, shared: 0, reason: 'bone-outside-clone-root' };
    }
    plans.push({ idxs, first });
  }

  if (!plans.length) {
    return { applied: false, groups: groups.size, shared: 0, reason: 'nothing-shareable' };
  }
  // Apply: collapse each group onto its first clone Skeleton. Preserve every
  // mesh bindMode/bindMatrix/bindMatrixInverse, geometry, material, morph and
  // shadow flags (untouched — only .skeleton is reassigned).
  let shared = 0;
  const retired = [];
  for (const p of plans) {
    for (let j = 1; j < p.idxs.length; j++) {
      const m = cloneMeshes[p.idxs[j]];
      if (m.skeleton !== p.first) {
        retired.push(m.skeleton);
        m.skeleton = p.first;
        shared++;
      }
    }
  }
  // Free redundant GPU bone textures only (best effort, never the survivor).
  for (const sk of retired) {
    try {
      if (sk && sk.boneTexture && (!plans.some((p) => p.first === sk))) sk.dispose();
    } catch {}
  }
  return { applied: true, groups: plans.length, shared, reason: 'ok' };
}

// Opt-in wrapper: run a stock cloneFn ({scene,sourceActor,clip} -> handle or
// root) then dedupe each added clone root against sourceActor. The stock
// four-actor handle shape is preserved; receipt gains skeletonShare[].
export function withIntraActorSkeletonShare(cloneFn) {
  if (typeof cloneFn !== 'function') throw Error('skeleton-share: cloneFn required');
  return function sharedClone(options = {}) {
    const handle = cloneFn(options);
    const { sourceActor } = options;
    const roots = [];
    if (handle && handle.root) roots.push(handle.root);
    // Four-actor handle exposes clones via receipt; also probe scene names.
    const names = [];
    try {
      for (const c of (handle && handle.receipt && handle.receipt.clones) || []) {
        if (c && c.name && options.scene) {
          const r = options.scene.getObjectByName(c.name);
          if (r && !roots.includes(r)) roots.push(r);
        }
        if (c && c.name) names.push(c.name);
      }
    } catch {}
    const perRoot = [];
    for (const r of roots) {
      perRoot.push(dedupeIntraActorSkeletons(r, sourceActor));
    }
    const ok = perRoot.length > 0 && perRoot.every((p) => p.applied || p.reason === 'nothing-shareable');
    if (handle && handle.receipt && Array.isArray(handle.receipt.clones)) {
      try {
        handle.receipt = Object.freeze({
          ...handle.receipt,
          skeletonShare: Object.freeze(perRoot.map((p, i) => Object.freeze({
            root: names[i] || (i === 0 ? 'Aisha-B' : `clone-${i}`),
            applied: p.applied, groups: p.groups, shared: p.shared, reason: p.reason,
          }))),
        });
      } catch {}
    }
    if (!ok) {
      // Fail closed is per-root applied:false (clone left untouched); the
      // wrapper never throws away a valid stock handle for parity reasons.
    }
    return handle;
  };
}
