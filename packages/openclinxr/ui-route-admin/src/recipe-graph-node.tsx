import type {
  RecipeEdge,
  RecipeNode,
  RecipeParamView,
} from "@openclinxr/factory-station-core/recipe-graph";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Button, Input, InputNumber, Select, Spin, Switch, Tag, Tooltip, Typography } from "antd";
import { useEffect, useState } from "react";

export type RecipeFlowNodeData = {
  node: RecipeNode;
  /** toInput dest -> upstream node title, resolved from RecipeEdge list. */
  upstreamNames: Record<string, string>;
  /** Latest run status for this node, if a run is active. */
  runStatus?: string;
  cacheBuster: string;
  saving: boolean;
  onSaveParam: (nodeId: string, dest: string, value: unknown) => Promise<void>;
  onRunFromHere: (nodeId: string) => void;
  runStarting: boolean;
};

export type RecipeFlowNode = Node<RecipeFlowNodeData, "recipeNode">;

const STATUS_COLORS: Record<string, string> = {
  ok: "#52c41a",
  success: "#52c41a",
  done: "#52c41a",
  error: "#ff4d4f",
  failed: "#ff4d4f",
  running: "#1677ff",
  queued: "#faad14",
  pending: "#faad14",
};

function statusColor(status: string | undefined): string {
  if (status === undefined) return "#d9d9d9";
  return STATUS_COLORS[status] ?? "#d9d9d9";
}

function toolBasename(tool: string): string {
  const parts = tool.split("/");
  return parts[parts.length - 1] ?? tool;
}

export function formatRecipeValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function sourceTag(source: RecipeParamView["source"]): string {
  switch (source.from) {
    case "case":
      return "case";
    case "artifact":
      return "artifact";
    case "output":
      return "output";
    case "const":
      return "const";
    case "param":
      return "param";
  }
}

/**
 * Resolution origin for a param (case|override|table|default|bind). The compile
 * step adds it; older graphs lack it, so absent means "no origin recorded".
 */
function originOf(param: RecipeParamView): string | undefined {
  const origin = (param as { origin?: unknown }).origin;
  return typeof origin === "string" && origin.length > 0 ? origin : undefined;
}

function readOnlyReason(param: RecipeParamView): string {
  switch (param.source.from) {
    case "case":
      return `case field ${param.source.pointer}`;
    case "artifact":
      return `upstream artifact ${param.source.ref}`;
    case "output":
      return `own output ${param.source.name}`;
    case "const":
      return "fixed by step";
    case "param":
      return "not editable";
  }
}

function LockGlyph(): React.ReactElement {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <rect x="2.5" y="5" width="7" height="5.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M4 5V3.5a2 2 0 0 1 4 0V5" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

function ParamEditor({
  nodeId,
  param,
  saving,
  onSave,
  onCancel,
}: {
  nodeId: string;
  param: RecipeParamView;
  saving: boolean;
  onSave: (nodeId: string, dest: string, value: unknown) => Promise<void>;
  onCancel: () => void;
}): React.ReactElement {
  const [draft, setDraft] = useState<unknown>(param.value);
  const label = `Edit ${param.dest} value`;

  let control: React.ReactElement;
  if (param.type === "boolean") {
    control = <Switch aria-label={label} checked={draft === true} onChange={(checked) => setDraft(checked)} />;
  } else if (param.choices !== null && param.choices.length > 0) {
    control = (
      <Select
        aria-label={label}
        style={{ minWidth: 140 }}
        value={formatRecipeValue(draft)}
        options={param.choices.map((choice) => ({ value: formatRecipeValue(choice), label: formatRecipeValue(choice) }))}
        onChange={(next) => setDraft(next)}
      />
    );
  } else if (param.type === "integer" || param.type === "number") {
    control = (
      <InputNumber
        aria-label={label}
        style={{ width: "100%" }}
        value={typeof draft === "number" ? draft : null}
        onChange={(next) => setDraft(next)}
      />
    );
  } else {
    control = (
      <Input
        aria-label={label}
        value={typeof draft === "string" ? draft : formatRecipeValue(draft)}
        onChange={(event) => setDraft(event.target.value)}
      />
    );
  }

  return (
    <span>
      {control}{" "}
      <Button
        type="primary"
        size="small"
        aria-label={`Save ${param.dest}`}
        loading={saving}
        onClick={() => void onSave(nodeId, param.dest, draft)}
      >
        Save
      </Button>{" "}
      <Button size="small" aria-label={`Cancel editing ${param.dest}`} onClick={onCancel}>
        Cancel
      </Button>
    </span>
  );
}

function ParamRow({
  nodeId,
  param,
  saving,
  onSaveParam,
}: {
  nodeId: string;
  param: RecipeParamView;
  saving: boolean;
  onSaveParam: (nodeId: string, dest: string, value: unknown) => Promise<void>;
}): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const origin = originOf(param);

  return (
    <tr>
      <td>
        <Tooltip title={param.help ?? undefined}>
          <Typography.Text code>{param.dest}</Typography.Text>
        </Tooltip>
      </td>
      <td>
        <Typography.Text type="secondary">{param.type}</Typography.Text>
      </td>
      <td>
        {editing ? (
          <ParamEditor
            nodeId={nodeId}
            param={param}
            saving={saving}
            onSave={(nid, dest, value) => onSaveParam(nid, dest, value).then(() => setEditing(false))}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <span>
            <Typography.Text>{formatRecipeValue(param.value)}</Typography.Text>{" "}
            {param.editable ? (
              <Button size="small" type="link" aria-label={`Edit ${param.dest}`} onClick={() => setEditing(true)}>
                Edit
              </Button>
            ) : (
              <span title={readOnlyReason(param)} aria-label={`read-only: ${readOnlyReason(param)}`}>
                <LockGlyph /> <Typography.Text type="secondary">locked</Typography.Text>
              </span>
            )}
          </span>
        )}
      </td>
      <td>
        <Tag>{sourceTag(param.source)}</Tag>
        {origin !== undefined && <Tag title={`resolved from ${origin}`}>{origin}</Tag>}
      </td>
    </tr>
  );
}

/**
 * Cached GLB still thumbnail served by the recipe server (GET /api/recipe/still,
 * ~13 s on a Blender miss, ~0.3 s on a cache hit). Shows a spinner until the
 * image loads; `cacheBuster` is the last run id, so a fresh run re-fetches.
 */
function GlbStillPreview({ path, cacheBuster }: { path: string; cacheBuster: string }): React.ReactElement {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setLoaded(false);
  }, [path, cacheBuster]);
  const version = cacheBuster === "" ? "0" : cacheBuster;
  const src = `/api/recipe/still?path=${encodeURIComponent(path)}&view=front&v=${encodeURIComponent(version)}`;
  return (
    <span style={{ display: "block", position: "relative", maxWidth: 200, marginTop: 4 }}>
      {!loaded && <Spin size="small" aria-label="loading still preview" />}
      <img src={src} alt="glb still preview" style={{ display: "block", maxWidth: 200 }} onLoad={() => setLoaded(true)} />
    </span>
  );
}

export function RecipeNodeView(props: NodeProps<RecipeFlowNode>): React.ReactElement {
  const { data } = props;
  const { node, upstreamNames, runStatus, cacheBuster, saving, onSaveParam, onRunFromHere, runStarting } = data;
  const inputs = node.params.filter((param) => param.source.from === "artifact");
  const color = statusColor(runStatus);

  return (
    <div
      className="recipe-node"
      data-testid={`recipe-node-${node.nodeId}`}
      style={{ border: `2px solid ${runStatus === undefined ? "#d9d9d9" : color}`, borderRadius: 8, background: "#fff", padding: 8, minWidth: 300, maxWidth: 360 }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
        <span
          data-testid={`status-dot-${node.nodeId}`}
          title={runStatus ?? "not run"}
          aria-label={`run status: ${runStatus ?? "not run"}`}
          style={{ width: 10, height: 10, borderRadius: "50%", background: color, flexShrink: 0 }}
        />
        <Typography.Text strong>{node.title}</Typography.Text>
        <Tag>{node.runKind}</Tag>
      </div>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {toolBasename(node.tool)}
      </Typography.Text>

      {inputs.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <Typography.Text strong style={{ fontSize: 12 }}>
            Inputs
          </Typography.Text>
          <ul style={{ margin: "4px 0", paddingLeft: 16 }}>
            {inputs.map((param) => (
              <li key={param.dest} style={{ fontSize: 12 }}>
                <Typography.Text code>{param.dest}</Typography.Text> ←{" "}
                <Typography.Text>{upstreamNames[param.dest] ?? "unknown"}</Typography.Text>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div style={{ marginTop: 6, position: "relative" }}>
        <Typography.Text strong style={{ fontSize: 12 }}>
          Params
        </Typography.Text>
        <table style={{ fontSize: 12, borderCollapse: "collapse", width: "100%" }}>
          <thead>
            <tr>
              <th align="left">dest</th>
              <th align="left">type</th>
              <th align="left">value</th>
              <th align="left">source</th>
            </tr>
          </thead>
          <tbody>
            {node.params.map((param) => (
              <ParamRow key={param.dest} nodeId={node.nodeId} param={param} saving={saving} onSaveParam={onSaveParam} />
            ))}
          </tbody>
        </table>
      </div>

      {node.outputs.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <Typography.Text strong style={{ fontSize: 12 }}>
            Outputs
          </Typography.Text>
          <ul style={{ margin: "4px 0", paddingLeft: 16, listStyle: "none" }}>
            {node.outputs.map((output) => {
              const glbStill = output.kind === "glb" && output.exists;
              const previewPath = output.kind === "image" ? output.resolvedPath : output.preview;
              const src =
                previewPath === undefined
                  ? undefined
                  : `/api/recipe/file?path=${encodeURIComponent(previewPath)}&v=${cacheBuster === "" ? "0" : cacheBuster}`;
              return (
                <li key={output.name} style={{ fontSize: 12, opacity: output.exists ? 1 : 0.55 }}>
                  <Typography.Text code>{output.name}</Typography.Text>{" "}
                  <Typography.Text type="secondary">({output.kind})</Typography.Text>{" "}
                  {output.exists && <Tag color="green">shipped</Tag>}
                  {glbStill ? (
                    <GlbStillPreview path={output.resolvedPath} cacheBuster={cacheBuster} />
                  ) : (
                    src !== undefined && (
                      <img src={src} alt={`${output.name} preview`} style={{ display: "block", maxWidth: 200, marginTop: 4 }} />
                    )
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {node.seededPicks !== undefined && node.seededPicks.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <Typography.Text strong style={{ fontSize: 12 }}>
            Seeded picks
          </Typography.Text>
          <ul style={{ margin: "4px 0", paddingLeft: 16 }}>
            {node.seededPicks.map((pick) => (
              <li key={pick.pointer} style={{ fontSize: 12 }}>
                <Typography.Text code>{pick.pointer}</Typography.Text> = {formatRecipeValue(pick.value)}{" "}
                <Typography.Text type="secondary">(seed {formatRecipeValue(pick.seed)})</Typography.Text>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div style={{ marginTop: 8 }}>
        <Button size="small" aria-label={`Run from here: ${node.title}`} loading={runStarting} onClick={() => onRunFromHere(node.nodeId)}>
          Run from here
        </Button>
      </div>

      {inputs.map((param) => (
        <Handle key={`in-${param.dest}`} type="target" position={Position.Left} id={`in-${param.dest}`} />
      ))}
      {node.outputs.map((output) => (
        <Handle key={`out-${output.name}`} type="source" position={Position.Right} id={`out-${output.name}`} />
      ))}
    </div>
  );
}

export function upstreamNameMap(nodeId: string, nodes: RecipeNode[], edges: RecipeEdge[]): Record<string, string> {
  const byId = new Map(nodes.map((node) => [node.nodeId, node.title]));
  const map: Record<string, string> = {};
  for (const edge of edges) {
    if (edge.to === nodeId) {
      map[edge.toInput] = byId.get(edge.from) ?? edge.from;
    }
  }
  return map;
}
