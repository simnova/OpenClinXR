import type { RecipeGraph, RecipeNode } from "@openclinxr/factory-station-core/recipe-graph";
import { describe, expect, it, vi } from "vitest";
import { capturePreservedFlowState, restorePreservedViewport } from "@ui-recipe-view-lib/graph-layout";

function recipeNode(nodeId: string): RecipeNode {
  return {
    nodeId,
    stepId: nodeId,
    title: nodeId,
    family: "equipment",
    tool: "test-tool",
    toolSha256: "test",
    runKind: "python",
    params: [],
    outputs: [],
    command: [],
    state: { kind: "cached", reason: "fixture", commandHash: "test" },
  } as RecipeNode;
}

function buildGraph(): RecipeGraph {
  return {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId: "demo",
    runDir: "/runs/demo",
    nodes: [recipeNode("fetch-case"), recipeNode("build-body"), recipeNode("bake-preview")],
    edges: [],
  } as RecipeGraph;
}

describe("recipe graph refresh preservation", () => {
  it("keeps the viewport without fitting when node ids are unchanged", () => {
    const current = buildGraph();
    const next = { ...buildGraph(), nodes: buildGraph().nodes.map((node) => ({ ...node, title: `${node.title} refreshed` })) };
    const fitView = vi.fn();
    const setViewport = vi.fn().mockResolvedValue(true);
    const viewport = { x: -840, y: 125, zoom: 1.2 };
    const instance = {
      fitView,
      setViewport,
      getViewport: vi.fn(() => viewport),
    };

    const preserved = capturePreservedFlowState(current, next, instance as never);
    expect(preserved?.viewport).toEqual(viewport);
    expect(fitView).not.toHaveBeenCalled();

    restorePreservedViewport(instance, preserved?.viewport as typeof viewport);
    expect(setViewport).toHaveBeenCalledWith(viewport, { duration: 0 });
    expect(fitView).not.toHaveBeenCalled();
  });

  it("returns nothing to preserve when node ids changed", () => {
    const current = buildGraph();
    const next = {
      ...buildGraph(),
      nodes: buildGraph().nodes.map((node) => (node.nodeId === "build-body" ? { ...node, nodeId: "renamed-body" } : node)),
    };
    const instance = {
      getViewport: vi.fn(() => ({ x: -840, y: 125, zoom: 1.2 })),
    };

    expect(capturePreservedFlowState(current, next, instance as never)).toBeNull();
    expect(capturePreservedFlowState(null, next, instance as never)).toBeNull();
    expect(capturePreservedFlowState(current, next, null)).toBeNull();
  });
});
