import type {
  RecipeGraph,
  RecipeParamView,
  RecipeRunStatusResponse,
} from "@openclinxr/factory-station-core/recipe-graph";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { layoutMeasured, stackColumn } from "./recipe-graph-layout.js";
import { RecipeGraphRoute } from "./recipe-graph-entry.js";

/** Attach a compile-step resolution origin without declaring it on the shared type. */
function withOrigin(param: RecipeParamView, origin: string): RecipeParamView {
  return Object.assign({}, param, { origin });
}

function buildGraph(): RecipeGraph {
  return {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId: "demo",
    runDir: "/runs/demo",
    nodes: [
      {
        nodeId: "fetch-case",
        stepId: "fetch-case",
        title: "Fetch case",
        family: "actor",
        actorId: "patient",
        stem: "patient",
        tool: "stations/case/fetch_case.py",
        toolSha256: "aaa",
        runKind: "python",
        params: [],
        outputs: [{ name: "case_artifact", kind: "json", path: "{runDir}/case.json", resolvedPath: "/runs/demo/case.json", exists: true }],
        command: ["python", "fetch_case.py"],
        state: { kind: "cached", reason: "fixture", commandHash: "fetch" },
      },
      {
        nodeId: "build-body",
        stepId: "build-body",
        title: "Build body",
        family: "actor",
        actorId: "patient",
        stem: "patient",
        tool: "stations/body/build_body.py",
        toolSha256: "bbb",
        runKind: "python",
        params: [
          withOrigin(
            {
              dest: "label",
              flags: ["--label"],
              positional: false,
              type: "string",
              required: false,
              default: "body-a",
              choices: null,
              nargs: null,
              repeatable: false,
              help: "Human label for the build",
              source: { from: "param" },
              value: "body-a",
              origin: "override",
              editable: true,
            },
            "default",
          ),
          {
            dest: "height",
            flags: ["--height"],
            positional: false,
            type: "number",
            required: false,
            default: 1.7,
            choices: null,
            nargs: null,
            repeatable: false,
            help: "Body height in meters",
            source: { from: "param" },
            value: 1.7,
            origin: "override",
            editable: true,
          },
          {
            dest: "config",
            flags: ["--config"],
            positional: false,
            type: "path",
            required: true,
            default: "/repo/data/cfg.json",
            choices: null,
            nargs: null,
            repeatable: false,
            help: "Fixed step config",
            source: { from: "const", value: "/repo/data/cfg.json" },
            value: "/repo/data/cfg.json",
            origin: "bind",
            editable: false,
          },
          {
            dest: "case_in",
            flags: ["--case-in"],
            positional: false,
            type: "path",
            required: true,
            default: null,
            choices: null,
            nargs: null,
            repeatable: false,
            help: null,
            source: { from: "artifact", ref: "fetch-case.case_artifact" },
            value: "/runs/demo/case.json",
            origin: "bind",
            editable: false,
          },
        ],
        outputs: [
          { name: "mesh", kind: "obj", path: "{runDir}/mesh.obj", resolvedPath: "/runs/demo/mesh.obj", exists: true },
          { name: "body", kind: "glb", path: "{runDir}/body.glb", resolvedPath: "/runs/demo/body.glb", exists: true },
        ],
        command: ["python", "build_body.py"],
        state: { kind: "cached", reason: "fixture", commandHash: "body" },
        seededPicks: [{ pointer: "/phenotype/build", value: "tall", seed: 7, note: "D13 pick" }],
      },
      {
        nodeId: "bake-preview",
        stepId: "bake-preview",
        title: "Bake preview",
        family: "equipment",
        tool: "stations/preview/bake_preview.blend.py",
        toolSha256: "ccc",
        runKind: "blender",
        params: [
          {
            dest: "mesh_in",
            flags: ["--mesh-in"],
            positional: false,
            type: "path",
            required: true,
            default: null,
            choices: null,
            nargs: null,
            repeatable: false,
            help: null,
            source: { from: "artifact", ref: "build-body.mesh" },
            value: "/runs/demo/mesh.obj",
            origin: "bind",
            editable: false,
          },
        ],
        outputs: [{ name: "preview", kind: "image", path: "{runDir}/preview.png", resolvedPath: "/runs/demo/preview.png", exists: true }],
        command: ["blender", "bake_preview"],
        state: { kind: "cached", reason: "fixture", commandHash: "preview" },
      },
    ],
    edges: [
      { edgeId: "e1", from: "fetch-case", fromOutput: "case_artifact", to: "build-body", toInput: "case_in" },
      { edgeId: "e2", from: "build-body", fromOutput: "mesh", to: "bake-preview", toInput: "mesh_in" },
    ],
  };
}

function jsonResponse(payload: unknown): Response {
  return { ok: true, status: 200, json: async () => payload } as Response;
}

describe("RecipeGraphDetail", () => {
  beforeAll(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
  });

  let graph: RecipeGraph;
  let fetchMock: ReturnType<typeof vi.fn>;
  let pollCount: number;

  beforeEach(() => {
    graph = buildGraph();
    pollCount = 0;
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/recipe/demo/graph" && method === "GET") {
        return jsonResponse(graph);
      }
      if (url === "/api/recipe/demo/param" && method === "PUT") {
        const body = JSON.parse(init?.body as string) as { nodeId: string; dest: string; value: unknown };
        graph = {
          ...graph,
          nodes: graph.nodes.map((node) =>
            node.nodeId === body.nodeId
              ? { ...node, params: node.params.map((param) => (param.dest === body.dest ? { ...param, value: body.value } : param)) }
              : node,
          ),
        };
        return jsonResponse({ wrote: { file: "cases/demo/recipe.yaml", kind: "recipe", pointer: "/params" }, graph });
      }
      if (url === "/api/recipe/demo/run" && method === "POST") {
        return jsonResponse({ runId: "run-1", order: ["build-body", "bake-preview"] });
      }
      if (url === "/api/recipe/demo/run/run-1" && method === "GET") {
        pollCount += 1;
        const payload: RecipeRunStatusResponse =
          pollCount < 2
            ? {
                runId: "run-1",
                status: "running",
                nodes: [{ nodeId: "build-body", status: "running", logTail: "starting build" }],
              }
            : {
                runId: "run-1",
                status: "ok",
                nodes: [
                  { nodeId: "build-body", status: "ok", exitCode: 0, logTail: "build done" },
                  { nodeId: "bake-preview", status: "ok", exitCode: 0, logTail: "bake done" },
                ],
              };
        return jsonResponse(payload);
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function renderDetail(): void {
    render(
      <MemoryRouter initialEntries={["/recipe/demo"]}>
        <Routes>
          <Route path="/recipe/:scenarioId" element={<RecipeGraphRoute pollIntervalMs={10} />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("renders three nodes with their param values, then edits, locks, runs, and previews", async () => {
    renderDetail();

    const fetchCases = await screen.findAllByText("Fetch case");
    expect(fetchCases.length).toBeGreaterThanOrEqual(2);
    expect((await screen.findAllByText("Build body")).length).toBeGreaterThanOrEqual(1);
    expect((await screen.findAllByText("Bake preview")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("body-a")).toBeInTheDocument();
    const buildNode = screen.getByTestId("recipe-node-build-body");
    // Inputs list names the upstream node.
    expect(within(buildNode).getByText("Fetch case")).toBeInTheDocument();
    expect(within(buildNode).getByText("body-a")).toBeInTheDocument();
    // Seeded pick shown with its seed.
    expect(within(buildNode).getByText(/seed 7/)).toBeInTheDocument();
    // Resolution origin chip shown when the compile step records one.
    expect(within(buildNode).getByTitle("resolved from default")).toHaveTextContent("default");

    // Editable param: inline editor issues PUT with {nodeId, dest, value}.
    // NOTE: in-canvas controls are queried via aria-label attribute selectors
    // rather than *ByRole: ReactFlow marks off-viewport nodes hidden in jsdom,
    // which blanks accessible-name computation (buttons exist in the DOM).
    const editButton = buildNode.querySelector('button[aria-label="Edit label"]');
    expect(editButton).not.toBeNull();
    fireEvent.click(editButton as HTMLButtonElement);
    const editor = buildNode.querySelector('input[aria-label="Edit label value"]');
    expect(editor).not.toBeNull();
    fireEvent.change(editor as HTMLInputElement, { target: { value: "body-b" } });
    const saveButton = buildNode.querySelector('button[aria-label="Save label"]');
    expect(saveButton).not.toBeNull();
    fireEvent.click(saveButton as HTMLButtonElement);
    await waitFor(() => {
      const put = fetchMock.mock.calls.find((call) => (call[0] as string).endsWith("/param"));
      expect(put?.[1]).toMatchObject({ method: "PUT" });
      expect(JSON.parse(put?.[1]?.body as string)).toEqual({ nodeId: "build-body", dest: "label", value: "body-b" });
    });
    expect(await within(buildNode).findByText("body-b")).toBeInTheDocument();
    expect(await screen.findByTestId("param-write-toast")).toHaveTextContent("cases/demo/recipe.yaml");

    // Read-only param has no editor.
    expect(buildNode.querySelector('button[aria-label="Edit config"]')).toBeNull();
    expect(within(buildNode).getByLabelText(/read-only: fixed by step/)).toBeInTheDocument();

    // Image thumbnail src points at the file endpoint.
    const preview = document.querySelector('img[src*="/api/recipe/file?path="]') as HTMLImageElement | null;
    expect(preview).not.toBeNull();
    expect(preview?.src).toContain("/api/recipe/file?path=");

    // Shipped glb output renders a cached-still thumbnail, not the file endpoint.
    const still = document.querySelector('img[src*="/api/recipe/still?path="]') as HTMLImageElement | null;
    expect(still).not.toBeNull();
    expect(still?.getAttribute("src")).toContain("/api/recipe/still?path=%2Fruns%2Fdemo%2Fbody.glb");
    expect(still?.getAttribute("src")).toContain("view=front");

    // Run: POST then poll GET until ok; logTail lands in the drawer.
    const runButton = buildNode.querySelector('button[aria-label="Run from here: Build body"]');
    expect(runButton).not.toBeNull();
    fireEvent.click(runButton as HTMLButtonElement);
    await waitFor(() => {
      const post = fetchMock.mock.calls.find((call) => (call[0] as string).endsWith("/run"));
      expect(post?.[1]).toMatchObject({ method: "POST" });
      expect(JSON.parse(post?.[1]?.body as string)).toEqual({ nodeId: "build-body" });
    });
    expect(await screen.findByText("build done")).toBeInTheDocument();
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter((call) => (call[0] as string).includes("/run/run-1")).length).toBeGreaterThanOrEqual(2);
    });
    expect(screen.getByText("run ok")).toBeInTheDocument();
    // After the run the still thumbnail re-fetches with the run id as cache buster.
    await waitFor(() => {
      const refreshed = document.querySelector('img[src*="/api/recipe/still?path="]') as HTMLImageElement | null;
      expect(refreshed?.getAttribute("src")).toContain("v=run-1");
    });
  }, 15_000);
});

describe("recipe measured layout", () => {
  it("stacks one column without overlap: y[i+1] >= y[i] + h[i] + 40", () => {
    const sizes = new Map([
      ["a", { width: 360, height: 100 }],
      ["b", { width: 360, height: 600 }],
      ["c", { width: 360, height: 100 }],
    ]);
    const ys = stackColumn(["a", "b", "c"], sizes);
    const order = ["a", "b", "c"];
    for (let i = 0; i + 1 < order.length; i += 1) {
      const top = ys.get(order[i] as string) ?? 0;
      const height = sizes.get(order[i] as string)?.height ?? 0;
      const next = ys.get(order[i + 1] as string) ?? 0;
      expect(next).toBeGreaterThanOrEqual(top + height + 40);
    }
  });

  it("lays columns out by depth with an 80px gap and measured stacking", () => {
    const graph = buildGraph();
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
