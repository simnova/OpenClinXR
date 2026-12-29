import type { ReactFlowInstance } from "@xyflow/react";
import { describe, expect, it, vi } from "vitest";
import { fitRecipeNode } from "@ui-recipe-view-lib/graph-layout";

describe("fitRecipeNode", () => {
  it("fits the selected node and direct upstream/downstream neighbours", () => {
    const fitView = vi.fn();

    fitRecipeNode({ fitView } as unknown as ReactFlowInstance, "build-body", [
      { edgeId: "in", from: "fetch-case", fromOutput: "case", to: "build-body", toInput: "case" },
      { edgeId: "out", from: "build-body", fromOutput: "mesh", to: "preview", toInput: "mesh" },
      { edgeId: "other", from: "x", fromOutput: "x", to: "y", toInput: "y" },
    ]);

    expect(fitView).toHaveBeenCalledWith({
      nodes: [{ id: "build-body" }, { id: "fetch-case" }, { id: "preview" }],
      padding: 0.15,
      maxZoom: 1.1,
      duration: 320,
    });
  });
});
