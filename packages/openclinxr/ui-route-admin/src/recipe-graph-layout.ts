import type {
  RecipeEdge,
  RecipeGraph,
  RecipeNode,
} from "@openclinxr/factory-station-core/recipe-graph";
import type { Edge as FlowEdge, Node as FlowNode } from "@xyflow/react";

/** Horizontal gap between depth columns; vertical gap between stacked nodes. */
export const MEASURED_GAP_X = 80;
export const MEASURED_GAP_Y = 40;
/** Extra space where a column crosses into the next row band, room for its header. */
export const GROUP_BREAK_Y = 56;
/** Node width used before React Flow reports measured dimensions. */
export const FALLBACK_NODE_WIDTH = 360;
/** Fallback height for a node with no measured size and no params. */
export const FALLBACK_NODE_HEIGHT = 320;

/** Topological depth per node: sources at 0, each edge adds one column. */
export function layoutDepth(nodes: RecipeNode[], edges: RecipeEdge[]): Map<string, number> {
  const depth = new Map<string, number>(nodes.map((node) => [node.nodeId, 0]));
  for (let pass = 0; pass <= nodes.length; pass += 1) {
    for (const edge of edges) {
      const fromDepth = depth.get(edge.from) ?? 0;
      const toDepth = depth.get(edge.to) ?? 0;
      if (toDepth < fromDepth + 1) {
        depth.set(edge.to, fromDepth + 1);
      }
    }
  }
  return depth;
}

export type MeasuredSize = { width: number; height: number };

/** Row band a node belongs to: one band per actor stem, then room, then equipment. */
export function rowGroupKey(node: RecipeNode): string {
  if (node.family === "actor") {
    return `actor:${node.actorId ?? node.stem ?? node.nodeId}`;
  }
  return node.family;
}

/** Actor bands in first-appearance order, then room, then equipment. */
export function groupOrder(graph: RecipeGraph): string[] {
  const seen: string[] = [];
  for (const node of graph.nodes) {
    const key = rowGroupKey(node);
    if (!seen.includes(key)) {
      seen.push(key);
    }
  }
  const rank = (key: string): number => {
    if (key.startsWith("actor:")) return 0;
    if (key === "room") return 1;
    return 2;
  };
  return seen.sort((a, b) => rank(a) - rank(b));
}

/** Human label for a row band: actor display name + stem. */
export function groupDisplayLabel(key: string, nodes: RecipeNode[]): string {
  if (key === "room") return "room";
  if (key === "equipment") return "equipment";
  const first = nodes.find((node) => rowGroupKey(node) === key);
  const actorId = first?.actorId;
  const stem = first?.stem;
  if (actorId !== undefined && stem !== undefined) return `${actorId} · ${stem}`;
  return actorId ?? stem ?? key;
}

/** Rough pre-measure height so the first paint already stacks without overlap. */
export function estimateNodeSize(node: RecipeNode): MeasuredSize {
  const editable = node.params.filter((param) => param.editable).length;
  const inputs = node.params.filter((param) => param.source.from === "artifact").length;
  const height =
    120 + // header + run row
    190 + // preview block
    inputs * 24 +
    Math.min(editable, 8) * 30 +
    60 + // disclosure + paddings
    node.outputs.length * 24 +
    (node.seededPicks !== undefined && node.seededPicks.length > 0 ? 40 : 0);
  return { width: FALLBACK_NODE_WIDTH, height };
}

/**
 * Stack one column's node ids top to bottom. Each node starts at least
 * `gap` px below the previous node's bottom edge, so measured heights can
 * never overlap.
 */
export function stackColumn(
  ids: string[],
  sizes: Map<string, MeasuredSize>,
  gap: number = MEASURED_GAP_Y,
  extraBefore: ReadonlySet<string> = new Set(),
): Map<string, number> {
  const y = new Map<string, number>();
  let cursor = 0;
  for (const [index, id] of ids.entries()) {
    if (index > 0 && extraBefore.has(id)) {
      cursor += GROUP_BREAK_Y;
    }
    y.set(id, cursor);
    cursor += (sizes.get(id)?.height ?? FALLBACK_NODE_HEIGHT) + gap;
  }
  return y;
}

/**
 * Columns by topological depth; column x is the previous column's x plus its
 * widest measured node plus the gap. Nodes in a column stack by measured
 * height, ordered by row band. One non-interactive group header node is
 * emitted per row band, spanning that band's members.
 */
export function layoutMeasured(
  graph: RecipeGraph,
  sizes: Map<string, MeasuredSize>,
  gapX: number = MEASURED_GAP_X,
  gapY: number = MEASURED_GAP_Y,
): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const depth = layoutDepth(graph.nodes, graph.edges);
  const groups = groupOrder(graph);
  const groupRank = new Map(groups.map((key, index) => [key, index]));
  const indexOf = new Map(graph.nodes.map((node, index) => [node.nodeId, index]));
  const byId = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const sizeOf = (nodeId: string): MeasuredSize =>
    sizes.get(nodeId) ?? estimateNodeSize(byId.get(nodeId) as RecipeNode);

  const depths = [...new Set(graph.nodes.map((node) => depth.get(node.nodeId) ?? 0))].sort((a, b) => a - b);
  const columns = new Map<number, string[]>();
  for (const d of depths) {
    columns.set(d, []);
  }
  for (const node of graph.nodes) {
    columns.get(depth.get(node.nodeId) ?? 0)?.push(node.nodeId);
  }
  for (const ids of columns.values()) {
    ids.sort((a, b) => {
      const ga = groupRank.get(rowGroupKey(byId.get(a) as RecipeNode)) ?? 0;
      const gb = groupRank.get(rowGroupKey(byId.get(b) as RecipeNode)) ?? 0;
      if (ga !== gb) return ga - gb;
      return (indexOf.get(a) ?? 0) - (indexOf.get(b) ?? 0);
    });
  }

  const columnX = new Map<number, number>();
  let cursorX = 0;
  for (const d of depths) {
    columnX.set(d, cursorX);
    const width = Math.max(
      ...(columns.get(d) ?? ["__empty"]).map((id) => sizeOf(id).width),
      FALLBACK_NODE_WIDTH,
    );
    cursorX += width + gapX;
  }

  const positions = new Map<string, { x: number; y: number }>();
  for (const d of depths) {
    const ids = columns.get(d) ?? [];
    const ys = stackColumn(
      ids,
      new Map(ids.map((id) => [id, sizeOf(id)])),
      gapY,
      new Set(
        ids.filter((id, index) => {
          const prev = ids[index - 1];
          return (
            prev !== undefined &&
            rowGroupKey(byId.get(prev) as RecipeNode) !== rowGroupKey(byId.get(id) as RecipeNode)
          );
        }),
      ),
    );
    for (const id of ids) {
      positions.set(id, { x: columnX.get(d) ?? 0, y: ys.get(id) ?? 0 });
    }
  }

  const flowNodes: FlowNode[] = graph.nodes.map((node) => ({
    id: node.nodeId,
    type: "recipeNode",
    position: positions.get(node.nodeId) ?? { x: 0, y: 0 },
    data: {},
  }));

  // One header per row band, placed above its topmost member.
  for (const key of groups) {
    const members = graph.nodes.filter((node) => rowGroupKey(node) === key);
    if (members.length === 0) continue;
    const pos = members.map((node) => positions.get(node.nodeId) ?? { x: 0, y: 0 });
    const minX = Math.min(...pos.map((p) => p.x));
    const minY = Math.min(...pos.map((p) => p.y));
    const maxX = Math.max(
      ...members.map((node, i) => (pos[i]?.x ?? 0) + sizeOf(node.nodeId).width),
    );
    flowNodes.push({
      id: `group:${key}`,
      type: "recipeGroup",
      position: { x: minX - 12, y: minY - 44 },
      data: { label: groupDisplayLabel(key, graph.nodes), width: maxX - minX + 24 },
      draggable: false,
      selectable: false,
      deletable: false,
      zIndex: -1,
    });
  }

  const flowEdges: FlowEdge[] = graph.edges.map((edge) => ({
    id: edge.edgeId,
    source: edge.from,
    target: edge.to,
    sourceHandle: `out-${edge.fromOutput}`,
    targetHandle: `in-${edge.toInput}`,
  }));
  return { nodes: flowNodes, edges: flowEdges };
}

/** First-paint layout from estimated sizes; refined with measured sizes after mount. */
export function layoutGraph(graph: RecipeGraph): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const sizes = new Map<string, MeasuredSize>(
    graph.nodes.map((node) => [node.nodeId, estimateNodeSize(node)]),
  );
  return layoutMeasured(graph, sizes);
}
