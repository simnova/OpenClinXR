/**
 * Per-root cache for bone-name lookups in the per-frame pose path.
 *
 * The ED station rewrote the whole actor tree on every frame through
 * `collectJointNames` / `findBonesBySanitisedName` / `findSupineBone`, each of which
 * walks the tree (plus every skeleton) once per call. This module walks once per
 * structural change and serves every later call from flat arrays; pose writes
 * (rotation, quaternion, userData) never invalidate it.
 */
import { resolvePoseBone } from "@openclinxr/asset-registry";
import type { Mesh, Object3D, SkinnedMesh } from "three";

/** Structural snapshot of one indexed node, compared field-by-field on every access. */
type NodeSnapshot = {
  node: Object3D;
  parent: Object3D | null;
  name: string;
  /** Copy of `children` at build time; identity-compared, never written to. */
  children: Object3D[];
  influences: Mesh["morphTargetInfluences"] | null;
  dictionary: Mesh["morphTargetDictionary"] | null;
};

/** Structural snapshot of one skinned mesh's skeleton binding. */
type SkeletonSnapshot = {
  mesh: Object3D;
  skeleton: unknown;
  bones: Object3D[];
  boneNames: string[];
};

export type RigIndex = {
  readonly root: Object3D;
  /** Every object under root in three.js traverse order, root included. */
  readonly nodes: readonly Object3D[];
  /** Sanitised bone-name set, identical to the uncached collectJointNames. */
  readonly jointNames: ReadonlySet<string>;
  /** Objects by sanitised name in findBonesBySanitisedName order, duplicates kept. */
  readonly bySanitisedName: ReadonlyMap<string, readonly Object3D[]>;
  /** First object per exact name in traverse order (mirrors getObjectByName). */
  readonly byExactName: ReadonlyMap<string, Object3D>;
  readonly skinnedMeshes: readonly SkinnedMesh[];
  readonly meshes: readonly Mesh[];
  /** Meshes carrying morphTargetInfluences. */
  readonly morphMeshes: readonly Mesh[];
  /** findSupineBone results by the joined name arguments. */
  readonly supineBoneMemo: Map<string, Object3D | null>;
  /** resolvePoseBone results by landmark. */
  readonly resolveMemo: Map<string, string | null>;
};

type RigEntry = {
  index: RigIndex;
  snapshots: NodeSnapshot[];
  skeletons: SkeletonSnapshot[];
};

const entries = new WeakMap<Object3D, RigEntry>();
const pinDepths = new WeakMap<Object3D, number>();

function sanitise(name: string): string {
  return name.replaceAll(".", "");
}

function isBone(object: Object3D): boolean {
  const candidate = object as Object3D & { isBone?: boolean; type?: string };
  return candidate.isBone === true || candidate.type === "Bone";
}

function asSkinned(object: Object3D): SkinnedMesh | null {
  const candidate = object as Object3D & { isSkinnedMesh?: boolean };
  return candidate.isSkinnedMesh === true ? (object as SkinnedMesh) : null;
}

function asMesh(object: Object3D): Mesh | null {
  const candidate = object as Object3D & { isMesh?: boolean };
  return candidate.isMesh === true ? (object as Mesh) : null;
}

function buildEntry(root: Object3D): RigEntry {
  const nodes: Object3D[] = [];
  root.traverse((object) => {
    nodes.push(object);
  });
  const skinnedMeshes: SkinnedMesh[] = [];
  const meshes: Mesh[] = [];
  const morphMeshes: Mesh[] = [];
  for (const node of nodes) {
    const mesh = asMesh(node);
    if (mesh) {
      meshes.push(mesh);
      if (mesh.morphTargetInfluences !== undefined && mesh.morphTargetInfluences !== null) {
        morphMeshes.push(mesh);
      }
    }
    const skinned = asSkinned(node);
    if (skinned) skinnedMeshes.push(skinned);
  }
  const jointNames = new Set<string>();
  for (const node of nodes) {
    if (node.name && isBone(node)) jointNames.add(sanitise(node.name));
  }
  for (const skinned of skinnedMeshes) {
    for (const bone of skinned.skeleton?.bones ?? []) {
      if (bone.name) jointNames.add(sanitise(bone.name));
    }
  }
  const byName = new Map<string, Object3D[]>();
  const pushByName = (object: Object3D): void => {
    if (!object.name) return;
    const key = sanitise(object.name);
    const list = byName.get(key);
    if (list) list.push(object);
    else byName.set(key, [object]);
  };
  for (const node of nodes) pushByName(node);
  for (const skinned of skinnedMeshes) {
    for (const bone of skinned.skeleton?.bones ?? []) pushByName(bone);
  }
  const byExact = new Map<string, Object3D>();
  for (const node of nodes) {
    if (node.name && !byExact.has(node.name)) byExact.set(node.name, node);
  }
  const snapshots: NodeSnapshot[] = nodes.map((node) => ({
    node,
    parent: node.parent,
    name: node.name,
    children: [...node.children],
    influences: asMesh(node)?.morphTargetInfluences ?? null,
    dictionary: asMesh(node)?.morphTargetDictionary ?? null,
  }));
  const skeletons: SkeletonSnapshot[] = skinnedMeshes.map((mesh) => {
    const bones = [...(mesh.skeleton?.bones ?? [])];
    return {
      mesh,
      skeleton: mesh.skeleton,
      bones,
      boneNames: bones.map((bone) => bone.name),
    };
  });
  const index: RigIndex = {
    root,
    nodes,
    jointNames,
    bySanitisedName: byName,
    byExactName: byExact,
    skinnedMeshes,
    meshes,
    morphMeshes,
    supineBoneMemo: new Map<string, Object3D | null>(),
    resolveMemo: new Map<string, string | null>(),
  };
  return { index, snapshots, skeletons };
}

// Parent pointers catch moved subtrees (a moved node fails its own parent check); the
// children identity loop below additionally pins sibling order, which parent+count cannot see.
function isFresh(entry: RigEntry): boolean {
  const nodes = entry.index.nodes;
  if (nodes.length !== entry.snapshots.length) return false;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const snap = entry.snapshots[i];
    if (node === undefined || snap === undefined) return false;
    if (node.parent !== snap.parent || node.name !== snap.name) return false;
    const mesh = node as Partial<Mesh>;
    if ((mesh.morphTargetInfluences ?? null) !== snap.influences) return false;
    if ((mesh.morphTargetDictionary ?? null) !== snap.dictionary) return false;
    const children = node.children;
    if (children.length !== snap.children.length) return false;
    for (let c = 0; c < children.length; c += 1) {
      if (children[c] !== snap.children[c]) return false;
    }
  }
  for (const skin of entry.skeletons) {
    const current = (skin.mesh as SkinnedMesh).skeleton;
    if (current !== skin.skeleton) return false;
    const bones = current?.bones;
    if (!bones || bones.length !== skin.bones.length) return false;
    for (let b = 0; b < bones.length; b += 1) {
      if (bones[b] !== skin.bones[b] || bones[b]?.name !== skin.boneNames[b]) return false;
    }
  }
  return true;
}

/** Cached structural index for root; rebuilds only when the tree shape changes. */
export function rigIndex(root: Object3D): RigIndex {
  const cached = entries.get(root);
  if (cached !== undefined) {
    if ((pinDepths.get(root) ?? 0) > 0) return cached.index;
    if (isFresh(cached)) return cached.index;
  }
  const fresh = buildEntry(root);
  entries.set(root, fresh);
  return fresh.index;
}

/**
 * Validate root once, then run fn with the entry pinned: rigIndex(root)
 * returns the pinned index without revalidation until fn returns. Nested
 * pins on the same root reuse the entry via a depth counter; other roots
 * are unaffected. A tree change inside fn is seen after fn returns.
 */
export function withRigIndex<T>(root: Object3D, fn: () => T): T {
  if ((pinDepths.get(root) ?? 0) > 0) {
    pinDepths.set(root, (pinDepths.get(root) ?? 0) + 1);
    try {
      return fn();
    } finally {
      const depth = (pinDepths.get(root) ?? 1) - 1;
      if (depth <= 0) pinDepths.delete(root);
      else pinDepths.set(root, depth);
    }
  }
  const cached = entries.get(root);
  const fresh = cached !== undefined && isFresh(cached) ? cached : buildEntry(root);
  entries.set(root, fresh);
  pinDepths.set(root, 1);
  try {
    return fn();
  } finally {
    pinDepths.delete(root);
  }
}

/** resolvePoseBone against the index's joint set, memoised per index build. */
export function resolvePoseBoneCached(index: RigIndex, landmark: string): string | null {
  const hit = index.resolveMemo.get(landmark);
  if (hit !== undefined) return hit;
  const resolved = resolvePoseBone(landmark, index.jointNames);
  index.resolveMemo.set(landmark, resolved);
  return resolved;
}
