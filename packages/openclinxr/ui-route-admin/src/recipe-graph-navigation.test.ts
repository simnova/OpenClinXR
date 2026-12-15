import type { ReactFlowInstance } from "@xyflow/react";
import { describe, expect, it, vi } from "vitest";
import { fitRecipeNode } from "./recipe-graph-navigation.js";

describe("fitRecipeNode", () => {
  it("fits exactly the selected node", () => {
    const fitView = vi.fn();

    fitRecipeNode({ fitView } as unknown as ReactFlowInstance, "build-body");

    expect(fitView).toHaveBeenCalledWith({
      nodes: [{ id: "build-body" }],
      padding: 0.45,
      maxZoom: 1.2,
      duration: 320,
    });
  });
});
