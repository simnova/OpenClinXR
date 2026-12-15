import type {
  RecipeEdge,
  RecipeGraph,
  RecipeNode,
  RecipeParamWriteResponse,
  RecipeRunStartResponse,
  RecipeRunStatusResponse,
  RecipeScenarioSummary,
} from "@openclinxr/factory-station-core/recipe-graph";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  useReactFlow,
  useStore,
  useStoreApi,
  type Edge as FlowEdge,
  type Node as FlowNode,
} from "@xyflow/react";
import { Button, Drawer, Empty, Spin, Tag, Typography, message } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import {
  RecipeGroupView,
  RecipeNodeView,
  edgeSeedByInput,
  upstreamNameMap,
  type RecipeFlowNode,
  type RecipeFlowNodeData,
} from "./recipe-graph-node.js";
import {
  FALLBACK_NODE_HEIGHT,
  FALLBACK_NODE_WIDTH,
  layoutDepth,
  layoutGraph,
  layoutMeasured,
  type MeasuredSize,
} from "./recipe-graph-layout.js";

export { layoutDepth, layoutGraph };

const nodeTypes = { recipeNode: RecipeNodeView, recipeGroup: RecipeGroupView };

const TERMINAL_RUN_STATUSES = new Set(["ok", "error", "done", "failed", "succeeded", "cancelled"]);

function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

/**
 * Re-run the measured layout whenever React Flow reports changed node
 * dimensions (stills load, disclosures open), then fit the view once.
 */
function MeasuredRefine({
  graphKey,
  onMeasured,
}: {
  graphKey: string;
  onMeasured: (sizes: Map<string, MeasuredSize>) => void;
}): null {
  const { fitView } = useReactFlow();
  const storeApi = useStoreApi();
  const signature = useStore((state) => {
    const parts: string[] = [];
    let missing = 0;
    for (const node of state.nodeLookup.values()) {
      if (node.type !== "recipeNode") continue;
      if (!(node.measured?.height ?? 0) || !(node.measured?.width ?? 0)) missing += 1;
      parts.push(`${node.id}:${Math.round(node.measured?.width ?? 0)}x${Math.round(node.measured?.height ?? 0)}`);
    }
    return parts.length === 0 || missing > 0 ? "pending" : parts.join("|");
  });
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (signature === "pending") return undefined;
    const timer = setTimeout(() => {
      const sizes = new Map<string, MeasuredSize>();
      for (const node of storeApi.getState().nodeLookup.values()) {
        if (node.type !== "recipeNode") continue;
        sizes.set(node.id, {
          width: node.measured?.width ?? FALLBACK_NODE_WIDTH,
          height: node.measured?.height ?? FALLBACK_NODE_HEIGHT,
        });
      }
      onMeasured(sizes);
      if (fitted.current !== graphKey) {
        fitted.current = graphKey;
        setTimeout(() => {
          const top = [...storeApi.getState().nodeLookup.values()]
            .filter((node) => node.type === "recipeNode" && node.position.y < 700)
            .map((node) => ({ id: node.id }));
          void fitView({ ...(top.length > 0 ? { nodes: top } : {}), padding: 0.06, maxZoom: 1, duration: 250 });
        }, 80);
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [signature, graphKey, storeApi, onMeasured, fitView]);
  return null;
}

/** Still/file fallback for nodes with no existing output: shipped-seed input first, then the stem's shipped artifact. */
export function fallbackPreviewFor(
  node: RecipeNode,
  graph: RecipeGraph,
): { path: string; kind: "glb" | "image"; label: string } | null {
  const hasOwn = node.outputs.some(
    (output) =>
      output.exists &&
      (output.kind === "glb" || output.kind === "image" || output.preview !== undefined),
  );
  if (hasOwn) return null;
  const seeds = edgeSeedByInput(node.nodeId, graph.edges);
  for (const param of node.params) {
    const seed = seeds[param.dest];
    if (seed !== undefined && typeof param.value === "string" && param.value.length > 0) {
      const path = param.value as string;
      return {
        path,
        kind: /\.glb$/i.test(path) ? "glb" : "image",
        label: `seed: ${seed} input`,
      };
    }
  }
  const stem = node.actorId ?? node.stem;
  if (stem !== undefined) {
    for (const other of graph.nodes) {
      if ((other.actorId ?? other.stem) !== stem) continue;
      const shipped = other.outputs.find(
        (output) => output.name === "shipped" && output.exists && (output.kind === "glb" || output.kind === "image"),
      );
      if (shipped !== undefined) {
        return { path: shipped.resolvedPath, kind: shipped.kind === "glb" ? "glb" : "image", label: "shipped seed" };
      }
    }
  }
  return null;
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
        <Typography.Title level={4} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <Empty description={`Recipe server unreachable: ${error}. Run pnpm recipe:server alongside pnpm recipe:ui.`} />
      </section>
    );
  }

  if (scenarios === null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <Spin aria-label="loading scenarios" />
      </section>
    );
  }

  if (scenarios.length === 0) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <Empty description="No scenarios served. Run pnpm recipe:server alongside pnpm recipe:ui." />
      </section>
    );
  }

  return (
    <section aria-label="Recipe graph">
      <Typography.Title level={4} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        Recipe graph
      </Typography.Title>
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
  const [measured, setMeasured] = useState<Map<string, MeasuredSize> | null>(null);

  const loadGraph = useCallback(async () => {
    try {
      const next = await fetchJson<RecipeGraph>(`/api/recipe/${scenarioId}/graph`);
      setGraph(next);
      setMeasured(null);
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
        setMeasured(null);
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

  const sectionRef = useRef<HTMLElement | null>(null);
  const [sectionHeight, setSectionHeight] = useState<number>(() =>
    typeof window === "undefined" ? 800 : Math.max(560, window.innerHeight - 24),
  );
  useEffect(() => {
    const update = (): void => {
      const top = sectionRef.current?.getBoundingClientRect().top ?? 0;
      setSectionHeight(Math.max(560, window.innerHeight - top - 16));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [graph]);

  const handleMeasured = useCallback((sizes: Map<string, MeasuredSize>) => {
    setMeasured(sizes);
  }, []);

  const { nodes: layoutNodes, edges: layoutEdges } = useMemo(
    () =>
      graph === null
        ? { nodes: [] as FlowNode[], edges: [] as FlowEdge[] }
        : measured === null
          ? layoutGraph(graph)
          : layoutMeasured(graph, measured),
    [graph, measured],
  );

  const flowEdges: FlowEdge[] = useMemo(
    () =>
      layoutEdges.map((edge) => {
        const targetRunning = runNodes[edge.target]?.status === "running";
        const fromOutput = graph?.edges.find((candidate) => candidate.edgeId === edge.id)?.fromOutput;
        return {
          ...edge,
          animated: targetRunning,
          label: fromOutput,
          className: "rg-edge",
        };
      }),
    [layoutEdges, runNodes, graph],
  );

  const flowNodes: FlowNode[] = useMemo(() => {
    if (graph === null) return [];
    const byId = new Map(graph.nodes.map((node) => [node.nodeId, node]));
    return layoutNodes.map((flowNode) => {
      if (flowNode.type !== "recipeNode") {
        const groupWidth = (flowNode.data as { width?: number }).width;
        return groupWidth === undefined ? flowNode : { ...flowNode, measured: { width: groupWidth, height: 28 } };
      }
      const recipeNode = byId.get(flowNode.id);
      if (recipeNode === undefined) return flowNode;
      const recipeFlowNode: RecipeFlowNode = {
        id: flowNode.id,
        type: "recipeNode",
        position: flowNode.position,
        ...(measured?.get(flowNode.id) === undefined ? {} : { measured: measured.get(flowNode.id) as MeasuredSize }),
        data: {
          node: recipeNode,
          upstreamNames: upstreamNameMap(recipeNode.nodeId, graph.nodes, graph.edges),
          edgeSeedByInput: edgeSeedByInput(recipeNode.nodeId, graph.edges),
          fallbackPreview: fallbackPreviewFor(recipeNode, graph),
          ...(runNodes[flowNode.id]?.status === undefined
            ? {}
            : { runStatus: runNodes[flowNode.id]?.status ?? "" }),
          cacheBuster,
          saving: savingNodeId === flowNode.id,
          onSaveParam: handleSaveParam,
          onRunFromHere: (nodeId: string) => void handleRunFromHere(nodeId),
          runStarting,
        } satisfies RecipeFlowNodeData,
      };
      return recipeFlowNode;
    });
  }, [graph, layoutNodes, measured, runNodes, cacheBuster, savingNodeId, handleSaveParam, handleRunFromHere, runStarting]);

  if (error !== null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <Empty description={`Recipe server unreachable: ${error}. Run pnpm recipe:server alongside pnpm recipe:ui.`} />
      </section>
    );
  }

  if (graph === null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <Spin aria-label="loading recipe graph" />
      </section>
    );
  }

  return (
    <section ref={sectionRef} aria-label="Recipe graph" style={{ height: sectionHeight, minHeight: 560, display: "flex", flexDirection: "column" }}>
      <style>{".rg-edge .react-flow__edge-text { display: none; } .rg-edge:hover .react-flow__edge-text { display: block; }"}</style>
      <Typography.Title level={4} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", marginBottom: 4 }}>
        Recipe graph: {graph.scenarioId}
      </Typography.Title>
      {writeNotice !== null && (
        <div role="status" data-testid="param-write-toast">
          {writeNotice}
        </div>
      )}
      {runStatus !== null && (
        <div style={{ marginBottom: 4 }}>
          <Tag color={runStatus === "ok" ? "green" : runStatus === "running" ? "blue" : "red"}>run {runStatus}</Tag>
          <Button size="small" onClick={() => setDrawerOpen(true)}>
            View run logs
          </Button>
        </div>
      )}
      <div style={{ flex: "1 1 auto", minHeight: 0 }}>
        <ReactFlow nodes={flowNodes} edges={flowEdges} nodeTypes={nodeTypes} nodesDraggable nodesConnectable={false} fitView fitViewOptions={{ padding: 0.1 }} minZoom={0.05} maxZoom={1.5}>
          <MeasuredRefine graphKey={`${graph.scenarioId}:${graph.nodes.length}`} onMeasured={handleMeasured} />
          <Background />
          <Controls />
          <MiniMap pannable zoomable ariaLabel="Recipe graph minimap" nodeColor={(node) => (node.type === "recipeGroup" ? "#d6e4ff" : "#4096ff")} nodeStrokeColor="#0958d9" nodeStrokeWidth={3} maskColor="rgba(0, 0, 0, 0.08)" style={{ width: 200, height: 140, border: "1px solid #d9d9d9", borderRadius: 6 }} />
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
