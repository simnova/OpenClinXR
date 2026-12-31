import type { RecipeGraph } from "@openclinxr/factory-station-core/recipe-graph";
import type { ReactFlowInstance } from "@xyflow/react";

export type PreservedFlowState = {
  viewport: ReturnType<ReactFlowInstance["getViewport"]>;
};

function nodeIdSignature(graph: RecipeGraph): string {
  return graph.nodes.map((node) => node.nodeId).sort((a, b) => Number(a > b) - Number(a < b)).join("\u0000");
}

export function capturePreservedFlowState(
  current: RecipeGraph | null,
  next: RecipeGraph,
  instance: Pick<ReactFlowInstance, "getViewport"> | null,
): PreservedFlowState | null {
  if (current === null || instance === null || nodeIdSignature(current) !== nodeIdSignature(next)) return null;
  return { viewport: instance.getViewport() };
}

export function restorePreservedViewport(
  instance: Pick<ReactFlowInstance, "setViewport">,
  viewport: PreservedFlowState["viewport"],
): void {
  void instance.setViewport(viewport, { duration: 0 });
}
