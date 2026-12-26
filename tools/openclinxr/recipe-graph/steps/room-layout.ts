import type { RecipeStepDef } from "../types.js";

/**
 * LAY1 room layout: plan the room (contents, positions, standard size,
 * door, wall fixtures) BEFORE room_chain builds anything. Saved cases
 * only — compile.ts adds this node ahead of room_chain and records the
 * plan in its own folder (room_chain replaces the built room's folder); room_chain still builds exactly as before.
 * The plan JSON also rides the node as a view-only `plan` param (built by
 * compile from the same pure planner), so the recipe page can draw the
 * floor plan before the node has run.
 */
export const roomLayoutStep: RecipeStepDef = {
  stepId: "room_layout",
  title: "Room layout (plan before building)",
  family: "room",
  tool: "tools/openclinxr/recipe-graph/room-layout-cli.ts",
  runKind: "node",
  bind: {
    input: { from: "param" },
    out: { from: "output", name: "plan" },
    seed: { from: "param" },
  },
  outputs: [
    { name: "plan", kind: "json", path: "{runDir}/room-layout/{environmentId}/room-layout-plan.json" },
  ],
};
