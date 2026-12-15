import type { ReactFlowInstance } from "@xyflow/react";

/** Zooms to exactly one recipe node; kept separate so search navigation is behavior-testable. */
export function fitRecipeNode(instance: ReactFlowInstance, nodeId: string): void {
  void instance.fitView({ nodes: [{ id: nodeId }], padding: 0.45, maxZoom: 1.2, duration: 320 });
}
