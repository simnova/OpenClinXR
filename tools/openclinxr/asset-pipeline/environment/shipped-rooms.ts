import { existsSync } from "node:fs";
import path from "node:path";
import { repoRoot } from "@openclinxr/factory-station-core/runner";
import { INFINIGEN_ENVIRONMENT_ASSETS } from "@openclinxr/xr-runtime-state";
import {
  type RoomChainEnvironmentId,
  type RoomChainRecipe,
  roomChainRecipeFor,
} from "../../../../packages/openclinxr/factory-stations/src/room_chain/recipes.js";

export type ShippedRoomEnvironment = {
  environmentId: RoomChainEnvironmentId;
  glb: string;
  recipe: RoomChainRecipe;
};

/** Runtime-declared rooms are selectable only when their recipe and app-public GLB both exist. */
export function shippedRoomEnvironments(root = repoRoot()): ShippedRoomEnvironment[] {
  const publicRoot = path.join(root, "apps/ui-xr/public");
  const shipped: ShippedRoomEnvironment[] = [];
  for (const [environmentId, assetUrl] of Object.entries(INFINIGEN_ENVIRONMENT_ASSETS)) {
    const recipe = roomChainRecipeFor(environmentId);
    const glb = assetUrl.replace(/^\//u, "");
    if (recipe !== undefined && assetUrl.endsWith(".glb") && existsSync(path.join(publicRoot, glb))) {
      shipped.push({ environmentId: environmentId as RoomChainEnvironmentId, glb, recipe });
    }
  }
  return shipped;
}

export function requireShippedRoomEnvironment(
  environmentId: string,
  root = repoRoot(),
): ShippedRoomEnvironment {
  const shipped = shippedRoomEnvironments(root);
  const selected = shipped.find((room) => room.environmentId === environmentId);
  if (selected !== undefined) return selected;
  throw new Error(
    `Unknown environment ${environmentId}; allowed ids: ${shipped.map((room) => room.environmentId).join(", ")}`,
  );
}
