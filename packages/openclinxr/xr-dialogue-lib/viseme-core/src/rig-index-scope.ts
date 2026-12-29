import { rigIndex, type RigIndex } from "@openclinxr/xr-pose";
import type { Object3D } from "three";

type ScopeRoot = {
  traverse: (callback: (object: unknown) => void) => void;
  isObject3D?: unknown;
};

// Single traversal-vs-index choice for actor face code: real Object3D roots use the cached index.
export function actorRigIndex(root: ScopeRoot): RigIndex | null {
  if (root.isObject3D !== true) return null;
  return rigIndex(root as Object3D);
}
