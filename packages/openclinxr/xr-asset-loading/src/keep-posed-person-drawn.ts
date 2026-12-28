import { type Object3D, SkinnedMesh } from "three";

/**
 * Never skip a person's skinned parts as "out of view". three works out each
 * part's bounds once, in whatever pose the first frame had; after the person
 * sits, breathes or turns, a small part such as an eyeball lies well outside
 * them, and a close view drew the face with empty eye sockets.
 */
export function keepPosedPersonDrawn(person: Object3D): void {
  person.traverse((part) => {
    if (part instanceof SkinnedMesh) part.frustumCulled = false;
  });
}
