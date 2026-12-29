import type { RecipeGraph, RecipeNode } from "@openclinxr/factory-station-core/recipe-graph";
import { describe, expect, it } from "vitest";
import { layoutMeasured } from "@ui-recipe-view-lib/graph-layout";

function recipeNode(over: Partial<RecipeNode> & { nodeId: string }): RecipeNode {
  return {
    stepId: over.nodeId,
    title: over.nodeId,
    family: "equipment",
    tool: "test-tool",
    toolSha256: "test",
    runKind: "python",
    params: [],
    outputs: [],
    command: [],
    state: { kind: "cached", reason: "fixture", commandHash: "test" },
    ...over,
  } as RecipeNode;
}

function chainGraph(): RecipeGraph {
  return {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId: "demo",
    runDir: "/runs/demo",
    nodes: [
      recipeNode({ nodeId: "fetch-case", title: "Fetch case", family: "actor", actorId: "patient", stem: "patient" }),
      recipeNode({ nodeId: "build-body", title: "Build body", family: "actor", actorId: "patient", stem: "patient" }),
      recipeNode({ nodeId: "bake-preview", title: "Bake preview", family: "equipment" }),
    ],
    edges: [
      { edgeId: "e1", from: "fetch-case", fromOutput: "case_artifact", to: "build-body", toInput: "case_in" },
      { edgeId: "e2", from: "build-body", fromOutput: "mesh", to: "bake-preview", toInput: "mesh_in" },
    ],
  } as RecipeGraph;
}

describe("recipe measured layout", () => {
  it("stacks one column without overlap: y[i+1] >= y[i] + h[i] + 40", () => {
    const graph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "demo",
      runDir: "/runs/demo",
      nodes: [recipeNode({ nodeId: "a" }), recipeNode({ nodeId: "b" }), recipeNode({ nodeId: "c" })],
      edges: [],
    } as RecipeGraph;
    const sizes = new Map([
      ["a", { width: 360, height: 100 }],
      ["b", { width: 360, height: 600 }],
      ["c", { width: 360, height: 100 }],
    ]);
    const { nodes } = layoutMeasured(graph, sizes);
    const byId = new Map(nodes.map((node) => [node.id, node]));
    // Exact stacking through layoutMeasured: each node starts its measured
    // height plus the 40px row gap below the previous node's top.
    expect(byId.get("a")?.position).toEqual({ x: 0, y: 0 });
    expect(byId.get("b")?.position).toEqual({ x: 0, y: 140 });
    expect(byId.get("c")?.position).toEqual({ x: 0, y: 780 });
    const order = ["a", "b", "c"];
    for (let i = 0; i + 1 < order.length; i += 1) {
      const top = byId.get(order[i] as string)?.position.y ?? 0;
      const height = sizes.get(order[i] as string)?.height ?? 0;
      const next = byId.get(order[i + 1] as string)?.position.y ?? 0;
      expect(next).toBeGreaterThanOrEqual(top + height + 40);
    }
  });

  it("lays columns out by depth with an 80px gap and measured stacking", () => {
    const graph = chainGraph();
    const sizes = new Map(
      graph.nodes.map((node) => [node.nodeId, { width: 360, height: node.nodeId === "build-body" ? 600 : 100 }]),
    );
    const { nodes, edges } = layoutMeasured(graph, sizes);
    const byId = new Map(nodes.map((node) => [node.id, node]));
    // Chain fetch-case -> build-body -> bake-preview occupies depths 0,1,2.
    const fetchX = (byId.get("fetch-case")?.position.x ?? 0) as number;
    const buildX = (byId.get("build-body")?.position.x ?? 0) as number;
    const bakeX = (byId.get("bake-preview")?.position.x ?? 0) as number;
    expect(buildX).toBeGreaterThanOrEqual(fetchX + 360 + 80);
    expect(bakeX).toBeGreaterThanOrEqual(buildX + 360 + 80);
    // Exact column positions: 360px measured width plus the 80px gap.
    expect(fetchX).toBe(0);
    expect(buildX).toBe(440);
    expect(bakeX).toBe(880);
    expect(byId.get("fetch-case")?.position.y).toBe(0);
    expect(byId.get("build-body")?.position.y).toBe(0);
    expect(byId.get("bake-preview")?.position.y).toBe(0);
    expect(edges).toHaveLength(graph.edges.length);
    // Group headers exist and are non-interactive.
    const groups = nodes.filter((node) => node.type === "recipeGroup");
    expect(groups.length).toBeGreaterThanOrEqual(1);
    for (const group of groups) {
      expect(group.draggable).toBe(false);
      expect(group.selectable).toBe(false);
    }
  });
});
