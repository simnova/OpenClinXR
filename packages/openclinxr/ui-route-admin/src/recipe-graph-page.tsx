import type {
  RecipeEdge,
  RecipeGraph,
  RecipeNode,
  RecipeParamWriteResponse,
  RecipeRunStartResponse,
  RecipeRunStatusResponse,
  RecipeScenarioSummary,
} from "@openclinxr/factory-station-core/recipe-graph";
import { Background, Controls, MiniMap, ReactFlow, type Edge as FlowEdge, type Node as FlowNode } from "@xyflow/react";
import { Button, Drawer, Empty, Spin, Tag, Typography, message } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { RecipeNodeView, upstreamNameMap, type RecipeFlowNode } from "./recipe-graph-node.js";

const nodeTypes = { recipeNode: RecipeNodeView };

const TERMINAL_RUN_STATUSES = new Set(["ok", "error", "done", "failed", "succeeded", "cancelled"]);

function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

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

/**
 * One row per actor stem (actorId ?? stem ?? nodeId, actors first), then the
 * room row, then the equipment row. x grows with topological depth.
 */
export function layoutGraph(graph: RecipeGraph): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const depth = layoutDepth(graph.nodes, graph.edges);
  const actorKeys: string[] = [];
  for (const node of graph.nodes) {
    if (node.family === "actor") {
      const key = node.actorId ?? node.stem ?? node.nodeId;
      if (!actorKeys.includes(key)) {
        actorKeys.push(key);
      }
    }
  }
  const rowOf = (node: RecipeNode): number => {
    if (node.family === "actor") {
      const key = node.actorId ?? node.stem ?? node.nodeId;
      return actorKeys.indexOf(key);
    }
    if (node.family === "room") return actorKeys.length;
    return actorKeys.length + 1;
  };
  const perRowCount = new Map<number, number>();
  const flowNodes: FlowNode[] = graph.nodes.map((node) => {
    const row = rowOf(node);
    const indexInRow = perRowCount.get(row) ?? 0;
    perRowCount.set(row, indexInRow + 1);
    return {
      id: node.nodeId,
      type: "recipeNode",
      position: { x: (depth.get(node.nodeId) ?? 0) * 420, y: row * 420 + indexInRow * 120 },
      data: {},
    };
  });
  const flowEdges: FlowEdge[] = graph.edges.map((edge) => ({
    id: edge.edgeId,
    source: edge.from,
    target: edge.to,
    sourceHandle: `out-${edge.fromOutput}`,
    targetHandle: `in-${edge.toInput}`,
  }));
  return { nodes: flowNodes, edges: flowEdges };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`request failed: ${url} (${response.status})`);
  }
  return (await response.json()) as T;
}

export function RecipeScenarioPickerRoute(): React.ReactElement {
  const [scenarios, setScenarios] = useState<RecipeScenarioSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchJson<RecipeScenarioSummary[]>("/api/recipe/scenarios")
      .then((rows) => {
        if (!cancelled) setScenarios(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (error !== null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={2}>Recipe graph</Typography.Title>
        <Empty description={`Recipe server unreachable: ${error}. Run pnpm recipe:server alongside pnpm recipe:ui.`} />
      </section>
    );
  }

  if (scenarios === null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={2}>Recipe graph</Typography.Title>
        <Spin aria-label="loading scenarios" />
      </section>
    );
  }

  if (scenarios.length === 0) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={2}>Recipe graph</Typography.Title>
        <Empty description="No scenarios served. Run pnpm recipe:server alongside pnpm recipe:ui." />
      </section>
    );
  }

  return (
    <section aria-label="Recipe graph">
      <Typography.Title level={2}>Recipe graph</Typography.Title>
      <ul>
        {scenarios.map((scenario) => (
          <li key={scenario.scenarioId}>
            <Link to={`/recipe/${scenario.scenarioId}`}>{scenario.title}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RecipeGraphDetail({
  scenarioId,
  pollIntervalMs = 1000,
}: {
  scenarioId: string;
  pollIntervalMs?: number;
}): React.ReactElement {
  const [graph, setGraph] = useState<RecipeGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [writeNotice, setWriteNotice] = useState<string | null>(null);
  const [savingNodeId, setSavingNodeId] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const [runNodes, setRunNodes] = useState<Record<string, { status: string; exitCode?: number; logTail?: string }>>({});
  const [runStarting, setRunStarting] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [cacheBuster, setCacheBuster] = useState("");

  const loadGraph = useCallback(async () => {
    try {
      const next = await fetchJson<RecipeGraph>(`/api/recipe/${scenarioId}/graph`);
      setGraph(next);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [scenarioId]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    if (runId === null) return;
    let cancelled = false;
    const poll = async (): Promise<void> => {
      try {
        const body = await fetchJson<RecipeRunStatusResponse>(`/api/recipe/${scenarioId}/run/${runId}`);
        if (cancelled) return;
        setRunStatus(body.status);
        const next: Record<string, { status: string; exitCode?: number; logTail?: string }> = {};
        for (const node of body.nodes) {
          next[node.nodeId] = {
            status: node.status,
            ...(node.exitCode === undefined ? {} : { exitCode: node.exitCode }),
            ...(node.logTail === undefined ? {} : { logTail: node.logTail }),
          };
        }
        setRunNodes(next);
        if (isTerminalRunStatus(body.status)) {
          setRunId(null);
          setCacheBuster(runId);
          await loadGraph();
        }
      } catch {
        // Keep polling: the recipe server may restart mid-run.
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), pollIntervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [runId, scenarioId, pollIntervalMs, loadGraph]);

  const handleSaveParam = useCallback(
    async (nodeId: string, dest: string, value: unknown): Promise<void> => {
      setSavingNodeId(nodeId);
      try {
        const body = await fetchJson<RecipeParamWriteResponse>(
          `/api/recipe/${scenarioId}/param`,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ nodeId, dest, value }),
          },
        );
        setGraph(body.graph);
        setWriteNotice(`wrote ${body.wrote.file}`);
        try {
          message.success(`wrote ${body.wrote.file}`);
        } catch {
          // jsdom-safe: the inline notice below is the assertion surface.
        }
      } finally {
        setSavingNodeId(null);
      }
    },
    [scenarioId],
  );

  const handleRunFromHere = useCallback(
    async (nodeId: string): Promise<void> => {
      setRunStarting(true);
      try {
        const body = await fetchJson<RecipeRunStartResponse>(`/api/recipe/${scenarioId}/run`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ nodeId }),
        });
        setRunNodes({});
        setRunStatus("running");
        setDrawerOpen(true);
        setRunId(body.runId);
      } finally {
        setRunStarting(false);
      }
    },
    [scenarioId],
  );

  const { nodes: layoutNodes, edges: flowEdges } = useMemo(
    () => (graph === null ? { nodes: [] as FlowNode[], edges: [] as FlowEdge[] } : layoutGraph(graph)),
    [graph],
  );

  const flowNodes: FlowNode[] = useMemo(() => {
    if (graph === null) return [];
    const byId = new Map(graph.nodes.map((node) => [node.nodeId, node]));
    return layoutNodes.map((flowNode) => {
      const recipeNode = byId.get(flowNode.id);
      if (recipeNode === undefined) return flowNode;
      const recipeFlowNode: RecipeFlowNode = {
        id: flowNode.id,
        type: "recipeNode",
        position: flowNode.position,
        data: {
          node: recipeNode,
          upstreamNames: upstreamNameMap(recipeNode.nodeId, graph.nodes, graph.edges),
          ...(runNodes[flowNode.id]?.status === undefined
            ? {}
            : { runStatus: runNodes[flowNode.id]?.status ?? "" }),
          cacheBuster,
          saving: savingNodeId === flowNode.id,
          onSaveParam: handleSaveParam,
          onRunFromHere: (nodeId: string) => void handleRunFromHere(nodeId),
          runStarting,
        },
      };
      return recipeFlowNode;
    });
  }, [graph, layoutNodes, runNodes, cacheBuster, savingNodeId, handleSaveParam, handleRunFromHere, runStarting]);

  if (error !== null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={2}>Recipe graph</Typography.Title>
        <Empty description={`Recipe server unreachable: ${error}. Run pnpm recipe:server alongside pnpm recipe:ui.`} />
      </section>
    );
  }

  if (graph === null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={2}>Recipe graph</Typography.Title>
        <Spin aria-label="loading recipe graph" />
      </section>
    );
  }

  return (
    <section aria-label="Recipe graph">
      <Typography.Title level={2}>Recipe graph: {graph.scenarioId}</Typography.Title>
      {writeNotice !== null && (
        <div role="status" data-testid="param-write-toast">
          {writeNotice}
        </div>
      )}
      {runStatus !== null && (
        <div>
          <Tag color={runStatus === "ok" ? "green" : runStatus === "running" ? "blue" : "red"}>run {runStatus}</Tag>
          <Button size="small" onClick={() => setDrawerOpen(true)}>
            View run logs
          </Button>
        </div>
      )}
      <div style={{ height: 640 }}>
        <ReactFlow nodes={flowNodes} edges={flowEdges} nodeTypes={nodeTypes} nodesDraggable nodesConnectable={false} fitView>
          <Background />
          <Controls />
          <MiniMap />
        </ReactFlow>
      </div>
      <Drawer title="Run logs" open={drawerOpen} onClose={() => setDrawerOpen(false)} size={480}>
        {Object.entries(runNodes).map(([nodeId, info]) => (
          <section key={nodeId} aria-label={`run log ${nodeId}`}>
            <Typography.Text strong>
              {nodeId} — {info.status}
              {info.exitCode !== undefined ? ` (exit ${info.exitCode})` : ""}
            </Typography.Text>
            {info.logTail !== undefined && <pre>{info.logTail}</pre>}
          </section>
        ))}
      </Drawer>
    </section>
  );
}

export function RecipeGraphRoute({ pollIntervalMs = 1000 }: { pollIntervalMs?: number }): React.ReactElement {
  const { scenarioId } = useParams();
  if (scenarioId === undefined) {
    return <RecipeScenarioPickerRoute />;
  }
  return <RecipeGraphDetail scenarioId={scenarioId} pollIntervalMs={pollIntervalMs} />;
}
