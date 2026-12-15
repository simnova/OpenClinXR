import type { RecipeEdge } from "@openclinxr/factory-station-core/recipe-graph";
import type { ReactFlowInstance } from "@xyflow/react";

/** Fits a selected node and its direct graph neighbourhood. */
export function fitRecipeNode(instance: ReactFlowInstance, nodeId: string, edges: RecipeEdge[] = []): void {
  const nodeIds = new Set([nodeId]);
  for (const edge of edges) {
    if (edge.from === nodeId) nodeIds.add(edge.to);
    if (edge.to === nodeId) nodeIds.add(edge.from);
  }
  void instance.fitView({
    nodes: [...nodeIds].map((id) => ({ id })),
    padding: 0.15,
    maxZoom: 1.1,
    duration: 320,
  });
}
