import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { RecipeOutputKind } from "@openclinxr/factory-station-core/recipe-graph";
import { Button, Collapse, Empty, Modal, Space, Spin, Tabs, Typography } from "antd";

/** Three.js canvas stays out of the admin entry chunk until the 3D tab opens. */
const RecipeGlbCanvas = lazy(() => import("./recipe-graph-glb-canvas.js"));

export type RecipeArtifactKind = RecipeOutputKind;

export type RecipeArtifact = {
  /** Absolute server-side path served by GET /api/recipe/file?path=<abs>. */
  path: string;
  kind: RecipeArtifactKind;
};

export type RecipeArtifactViewerProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  artifact: RecipeArtifact;
  /** Cache buster (usually the run id); empty means first load. */
  version?: string | undefined;
};

export type RecipeStillView = "front" | "side" | "three_quarter_left" | "three_quarter_right" | "face";

export const RECIPE_STILL_VIEWS: readonly RecipeStillView[] = [
  "front",
  "side",
  "three_quarter_left",
  "three_quarter_right",
  "face",
];

const STILL_VIEW_LABELS: Record<RecipeStillView, string> = {
  front: "Front",
  side: "Side",
  three_quarter_left: "Three-quarter left",
  three_quarter_right: "Three-quarter right",
  face: "Face",
};

function versionParam(version?: string): string {
  return version === undefined || version === "" ? "0" : version;
}

export function recipeFileUrl(path: string, version?: string): string {
  return `/api/recipe/file?path=${encodeURIComponent(path)}&v=${encodeURIComponent(versionParam(version))}`;
}

export function recipeStillUrl(path: string, view: RecipeStillView, version?: string): string {
  return `/api/recipe/still?path=${encodeURIComponent(path)}&view=${view}&v=${encodeURIComponent(versionParam(version))}`;
}

/**
 * Crisp thumbnail-to-full viewer for recipe artifacts. Image outputs get a
 * zoomable/pannable full-size view; GLB outputs get a lazy 3D tab plus a
 * stills grid; JSON outputs get a collapsible pretty print.
 */
export function RecipeArtifactViewer({ open, onClose, title, artifact, version }: RecipeArtifactViewerProps): React.ReactElement {
  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={title}
      footer={null}
      width={1024}
      destroyOnHidden
      keyboard
      focusable={{ trap: true }}
      data-testid="recipe-artifact-viewer"
    >
      <RecipeArtifactBody key={`${artifact.kind}:${artifact.path}:${versionParam(version)}`} artifact={artifact} version={version} />
    </Modal>
  );
}

function RecipeArtifactBody({ artifact, version }: { artifact: RecipeArtifact; version?: string | undefined }): React.ReactElement {
  if (artifact.path === "") {
    return <Empty description="No artifact path to preview." />;
  }
  switch (artifact.kind) {
    case "image":
      return <ImageViewer src={recipeFileUrl(artifact.path, version)} alt={artifact.path} />;
    case "glb":
      return <GlbViewer path={artifact.path} version={version} />;
    case "json":
      return <JsonViewer src={recipeFileUrl(artifact.path, version)} />;
    case "obj":
      return <DownloadViewer src={recipeFileUrl(artifact.path, version)} path={artifact.path} note="OBJ meshes preview as downloads here; the node thumbnail stills cover quick looks." />;
    case "dir":
      return <Empty description={`Cannot preview a directory in the viewer: ${artifact.path}`} />;
    case "other":
      return <DownloadViewer src={recipeFileUrl(artifact.path, version)} path={artifact.path} note="This artifact kind has no inline preview; download the bytes instead." />;
  }
}

function ViewerError({ httpStatus, message, onRetry }: { httpStatus: number; message: string; onRetry: () => void }): React.ReactElement {
  return (
    <div role="alert" style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "center", padding: 32, textAlign: "center" }}>
      <Typography.Text strong>Preview failed to load (HTTP {httpStatus})</Typography.Text>
      <Typography.Text type="secondary">{message}</Typography.Text>
      <Button size="small" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

function ImageViewer({ src, alt }: { src: string; alt: string }): React.ReactElement {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [oneToOne, setOneToOne] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [nonce, setNonce] = useState(0);
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());

  const clampZoom = (next: number): number => Math.min(8, Math.max(0.1, next));

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setZoom((current) => clampZoom(current * (event.deltaY < 0 ? 1.15 : 1 / 1.15)));
  };

  const pointerDistance = (): number | null => {
    const points = [...pointersRef.current.values()];
    const first = points[0];
    const second = points[1];
    if (first === undefined || second === undefined) {
      return null;
    }
    return Math.hypot(first.x - second.x, first.y - second.y);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const distance = pointerDistance();
    if (distance !== null) {
      pinchRef.current = { distance, zoom };
      dragRef.current = null;
      return;
    }
    dragRef.current = { startX: event.clientX, startY: event.clientY, originX: offset.x, originY: offset.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!pointersRef.current.has(event.pointerId)) {
      return;
    }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const distance = pointerDistance();
    const pinch = pinchRef.current;
    if (distance !== null && pinch !== null && pinch.distance > 0) {
      setZoom(clampZoom((pinch.zoom * distance) / pinch.distance));
      return;
    }
    const drag = dragRef.current;
    if (drag !== null) {
      setOffset({ x: drag.originX + (event.clientX - drag.startX), y: drag.originY + (event.clientY - drag.startY) });
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    dragRef.current = null;
  };

  const reset = (): void => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = 40;
    switch (event.key) {
      case "+":
      case "=":
        setZoom((current) => clampZoom(current * 1.25));
        break;
      case "-":
        setZoom((current) => clampZoom(current / 1.25));
        break;
      case "0":
        reset();
        break;
      case "ArrowLeft":
        setOffset((current) => ({ x: current.x + step, y: current.y }));
        break;
      case "ArrowRight":
        setOffset((current) => ({ x: current.x - step, y: current.y }));
        break;
      case "ArrowUp":
        setOffset((current) => ({ x: current.x, y: current.y + step }));
        break;
      case "ArrowDown":
        setOffset((current) => ({ x: current.x, y: current.y - step }));
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  if (status === "error") {
    return (
      <ViewerError
        httpStatus={0}
        message="The image bytes failed to load."
        onRetry={() => {
          setStatus("loading");
          reset();
          setNonce((count) => count + 1);
        }}
      />
    );
  }

  return (
    <div>
      <Space wrap style={{ marginBottom: 8 }}>
        <Button size="small" aria-label="Zoom out" onClick={() => setZoom((current) => clampZoom(current / 1.25))}>
          −
        </Button>
        <Typography.Text aria-live="polite" style={{ minWidth: 52, textAlign: "center" }}>
          {Math.round(zoom * 100)}%
        </Typography.Text>
        <Button size="small" aria-label="Zoom in" onClick={() => setZoom((current) => clampZoom(current * 1.25))}>
          +
        </Button>
        <Button size="small" aria-label={oneToOne ? "Fit image to container" : "Show image at 1:1"} aria-pressed={oneToOne} onClick={() => setOneToOne((value) => !value)}>
          1:1
        </Button>
        <Button size="small" aria-label="Reset zoom and pan" onClick={reset}>
          Reset
        </Button>
      </Space>
      <div
        role="application"
        aria-label="Image viewport: drag to pan, scroll or pinch to zoom, plus and minus keys zoom, zero resets"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-operable zoom/pan viewport
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => setOneToOne((value) => !value)}
        style={{
          position: "relative",
          overflow: "auto",
          maxHeight: "70vh",
          borderRadius: 8,
          background: "#1f1f1f",
          touchAction: "none",
          cursor: zoom === 1 && offset.x === 0 && offset.y === 0 ? "default" : "grab",
        }}
      >
        {status === "loading" && (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Spin aria-label="loading image preview" />
          </div>
        )}
        <img
          key={nonce}
          src={src}
          alt={alt}
          draggable={false}
          onLoad={() => setStatus("ready")}
          onError={() => setStatus("error")}
          style={{
            display: "block",
            margin: "0 auto",
            maxWidth: oneToOne ? "none" : "100%",
            maxHeight: oneToOne ? "none" : "70vh",
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
            transformOrigin: "center center",
            userSelect: "none",
          }}
        />
      </div>
    </div>
  );
}

function GlbViewer({ path, version }: { path: string; version?: string | undefined }): React.ReactElement {
  const [tab, setTab] = useState("model");
  const [stillsSeen, setStillsSeen] = useState(false);
  const [enlarged, setEnlarged] = useState<RecipeStillView | null>(null);

  return (
    <div>
      <Tabs
        activeKey={tab}
        onChange={(key) => {
          setTab(key);
          if (key === "stills") {
            setStillsSeen(true);
          }
        }}
        items={[
          {
            key: "model",
            label: "3D",
            children: (
              <Suspense fallback={<Spin aria-label="loading 3D viewer" />}>
                <RecipeGlbCanvas src={recipeFileUrl(path, version)} />
              </Suspense>
            ),
          },
          {
            key: "stills",
            label: "Stills",
            children:
              stillsSeen || tab === "stills" ? (
                enlarged !== null ? (
                  <div>
                    <Button size="small" aria-label="Back to stills grid" onClick={() => setEnlarged(null)} style={{ marginBottom: 8 }}>
                      ← All stills
                    </Button>
                    <img
                      src={recipeStillUrl(path, enlarged, version)}
                      alt={`${STILL_VIEW_LABELS[enlarged]} still enlarged`}
                      style={{ display: "block", width: "100%", borderRadius: 8 }}
                    />
                  </div>
                ) : (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }} data-testid="stills-grid">
                    {RECIPE_STILL_VIEWS.map((view) => (
                      <button
                        key={view}
                        type="button"
                        aria-label={`Enlarge ${STILL_VIEW_LABELS[view]} still`}
                        onClick={() => setEnlarged(view)}
                        style={{ padding: 0, border: "1px solid #d9d9d9", borderRadius: 8, overflow: "hidden", cursor: "zoom-in", background: "#fff" }}
                      >
                        <img
                          src={recipeStillUrl(path, view, version)}
                          alt={`${STILL_VIEW_LABELS[view]} still`}
                          style={{ display: "block", width: "100%" }}
                        />
                      </button>
                    ))}
                  </div>
                )
              ) : null,
          },
        ]}
      />
    </div>
  );
}

type JsonState =
  | { status: "loading" }
  | { status: "ready"; value: unknown }
  | { status: "error"; httpStatus: number; message: string };

function JsonViewer({ src }: { src: string }): React.ReactElement {
  const [state, setState] = useState<JsonState>({ status: "loading" });
  const [nonce, setNonce] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce re-runs the fetch on Retry
  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      let response: Response;
      try {
        response = await fetch(src);
      } catch (err: unknown) {
        if (!cancelled) {
          setState({ status: "error", httpStatus: 0, message: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      if (!response.ok) {
        let detail = "";
        try {
          detail = await response.text();
        } catch {
          detail = "";
        }
        if (!cancelled) {
          setState({
            status: "error",
            httpStatus: response.status,
            message: detail === "" ? `${response.status} ${response.statusText}` : detail.slice(0, 500),
          });
        }
        return;
      }
      let text = "";
      try {
        text = await response.text();
      } catch (err: unknown) {
        if (!cancelled) {
          setState({ status: "error", httpStatus: response.status, message: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      if (cancelled) {
        return;
      }
      try {
        setState({ status: "ready", value: JSON.parse(text) as unknown });
      } catch {
        setState({ status: "ready", value: text });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [src, nonce]);

  if (state.status === "loading") {
    return (
      <div style={{ display: "flex", justifyContent: "center", padding: 32 }}>
        <Spin aria-label="loading JSON preview" />
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <ViewerError
        httpStatus={state.httpStatus}
        message={state.message}
        onRetry={() => {
          setState({ status: "loading" });
          setNonce((count) => count + 1);
        }}
      />
    );
  }

  const value = state.value;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      return <Empty description="Empty JSON object." />;
    }
    return (
      <div>
        <Typography.Text type="secondary">{entries.length} top-level key{entries.length === 1 ? "" : "s"}</Typography.Text>
        <Collapse
          style={{ marginTop: 8 }}
          items={entries.map(([key, entryValue]) => ({
            key,
            label: <Typography.Text code>{key}</Typography.Text>,
            children: <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{JSON.stringify(entryValue, null, 2)}</pre>,
          }))}
        />
      </div>
    );
  }

  return (
    <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
      {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}

function DownloadViewer({ src, path, note }: { src: string; path: string; note: string }): React.ReactElement {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start", padding: 16 }}>
      <Typography.Text type="secondary">{note}</Typography.Text>
      <Typography.Text code>{path}</Typography.Text>
      <a href={src} download>
        <Button type="primary" size="small">
          Download artifact
        </Button>
      </a>
    </div>
  );
}
