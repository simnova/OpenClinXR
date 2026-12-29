import type { RecipeGraph } from "@openclinxr/factory-station-core/recipe-graph";
import type { ReactFlowInstance } from "@xyflow/react";

export type PreservedFlowState = {
  positions: Map<string, { x: number; y: number }>;
  viewport: ReturnType<ReactFlowInstance["getViewport"]>;
};

function nodeIdSignature(graph: RecipeGraph): string {
  return graph.nodes.map((node) => node.nodeId).sort().join("\u0000");
}

export function capturePreservedFlowState(
  current: RecipeGraph | null,
  next: RecipeGraph,
  instance: Pick<ReactFlowInstance, "getNodes" | "getViewport"> | null,
): PreservedFlowState | null {
  if (current === null || instance === null || nodeIdSignature(current) !== nodeIdSignature(next)) return null;
  return {
    positions: new Map(instance.getNodes().map((node) => [node.id, { ...node.position }])),
    viewport: instance.getViewport(),
  };
}

export function restorePreservedViewport(
  instance: Pick<ReactFlowInstance, "setViewport">,
  viewport: PreservedFlowState["viewport"],
): void {
  void instance.setViewport(viewport, { duration: 0 });
}
