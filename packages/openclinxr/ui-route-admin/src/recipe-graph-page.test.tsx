import type {
  RecipeGraph,
  RecipeParamView,
  RecipeRunStatusResponse,
} from "@openclinxr/factory-station-core/recipe-graph";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { message } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecipeGraphRoute } from "./recipe-graph-entry.js";
import { layoutMeasured, stackColumn } from "./recipe-graph-layout.js";
import { capturePreservedFlowState, restorePreservedViewport } from "./recipe-graph-page.js";

const navigationMocks = vi.hoisted(() => ({ fitRecipeNode: vi.fn() }));
vi.mock("./recipe-graph-navigation.js", () => ({ fitRecipeNode: navigationMocks.fitRecipeNode }));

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
  beforeEach(() => {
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
  let runFails: boolean;

  beforeEach(() => {
    // antd's static message holder lives on document.body, outside the tree
    // cleanup() unmounts, and its leave motion never finishes in jsdom, so a
    // real notice's 3 s auto-close timer can outlive the test file and fire
    // after vitest tears down jsdom ("window is not defined"). Keep notices
    // from being created; the tests that assert on messages spy it themselves.
    vi.spyOn(message, "success").mockReturnValue(undefined as never);
    navigationMocks.fitRecipeNode.mockClear();
    graph = buildGraph();
    pollCount = 0;
    runFails = false;
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/recipe/demo/graph" && method === "GET") {
        return jsonResponse(graph);
      }
      if (url === "/api/recipe/demo/param" && method === "PUT") {
        const body = JSON.parse(init?.body as string) as { nodeId: string; dest: string; value: unknown; dryRun?: boolean };
        const before = graph.nodes.find((node) => node.nodeId === body.nodeId)?.params.find((param) => param.dest === body.dest)?.value;
        if (body.dryRun === true) {
          return jsonResponse({
            dryRun: true,
            file: "cases/demo/recipe.yaml",
            kind: "override",
            pointer: `/nodes/${body.nodeId}/${body.dest}`,
            before,
            after: body.value,
            unified: `--- cases/demo/recipe.yaml\n+++ cases/demo/recipe.yaml\n-${String(before)}\n+${String(body.value)}`,
          });
        }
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
          pollCount < 8
            ? {
                runId: "run-1",
                status: "running",
                nodes: [{ nodeId: "build-body", status: "running", logTail: "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8" }],
              }
            : runFails
              ? {
                  runId: "run-1",
                  status: "failed",
                  nodes: [
                    {
                      nodeId: "build-body",
                      status: "failed",
                      exitCode: 2,
                      logTail: `refusing input because ${"the generated artifact is invalid ".repeat(24)}`,
                    },
                  ],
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
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function renderDetail(): void {
    render(
      <MemoryRouter initialEntries={["/recipe/demo"]}>
        <div className="admin-content">
          <Routes>
            <Route path="/recipe/:scenarioId" element={<RecipeGraphRoute pollIntervalMs={10} />} />
          </Routes>
        </div>
      </MemoryRouter>,
    );
  }

  async function beginLabelChange(nextValue: string): Promise<HTMLElement> {
    renderDetail();
    const buildNode = await screen.findByTestId("recipe-node-build-body");
    const editButton = buildNode.querySelector('button[aria-label="Edit label"]');
    expect(editButton).not.toBeNull();
    fireEvent.click(editButton as HTMLButtonElement);
    const editor = buildNode.querySelector('input[aria-label="Edit label value"]');
    expect(editor).not.toBeNull();
    fireEvent.change(editor as HTMLInputElement, { target: { value: nextValue } });
    const saveButton = buildNode.querySelector('button[aria-label="Save label"]');
    expect(saveButton).not.toBeNull();
    fireEvent.click(saveButton as HTMLButtonElement);
    await screen.findByTestId("param-write-diff");
    return buildNode;
  }

  it("renders three nodes with their param values, then edits, locks, runs, and previews", async () => {
    const messageSuccess = vi.spyOn(message, "success").mockReturnValue(undefined as never);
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

    // Editable param: dry-run diff precedes the real PUT.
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
      expect(JSON.parse(put?.[1]?.body as string)).toEqual({ nodeId: "build-body", dest: "label", value: "body-b", dryRun: true });
    });
    const diff = await screen.findByTestId("param-write-diff");
    expect(diff).toHaveTextContent("-body-a");
    expect(diff).toHaveTextContent("+body-b");
    expect(screen.getByTestId("param-write-summary")).toHaveTextContent("patient · Build body · label: body-a → body-b · writes 1 file (override)");
    expect(screen.getByText("Undo (Ctrl/Cmd+Z) restores the previous value")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm write" }));
    await waitFor(() => {
      const bodies = fetchMock.mock.calls
        .filter((call) => (call[0] as string).endsWith("/param"))
        .map((call) => JSON.parse(call[1]?.body as string) as Record<string, unknown>);
      expect(bodies.slice(0, 2)).toEqual([
        { nodeId: "build-body", dest: "label", value: "body-b", dryRun: true },
        { nodeId: "build-body", dest: "label", value: "body-b" },
      ]);
    });
    expect(await within(buildNode).findByText("body-b")).toBeInTheDocument();
    await waitFor(() => expect(messageSuccess).toHaveBeenCalledWith({ content: "wrote cases/demo/recipe.yaml", duration: 3 }));
    expect(screen.queryByTestId("param-write-toast")).not.toBeInTheDocument();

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

    // Run: POST then poll GET until ok; logTail stays in-node and the drawer remains opt-in.
    const runButton = buildNode.querySelector('button[aria-label="Run from here: Build body"]');
    expect(runButton).not.toBeNull();
    fireEvent.click(runButton as HTMLButtonElement);
    await waitFor(() => {
      const post = fetchMock.mock.calls.find((call) => (call[0] as string).endsWith("/run"));
      expect(post?.[1]).toMatchObject({ method: "POST" });
      expect(JSON.parse(post?.[1]?.body as string)).toEqual({ nodeId: "build-body" });
    });
    await waitFor(() => expect(screen.getByTestId("node-state-build-body")).toHaveAttribute("aria-label", "node state: running"));
    const liveTail = await screen.findByTestId("node-log-build-body");
    expect(liveTail).toHaveTextContent("line 3");
    expect(liveTail).toHaveTextContent("line 8");
    expect(liveTail).not.toHaveTextContent("line 1");
    expect((await screen.findAllByText("build done")).length).toBeGreaterThanOrEqual(1);
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter((call) => (call[0] as string).includes("/run/run-1")).length).toBeGreaterThanOrEqual(2);
    });
    expect(screen.getByText("run ok")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open log for build-body" })).toHaveTextContent("Build body · ok");
    const okLog = within(buildNode).getByText("Log (1 lines)").closest("details");
    expect(okLog).not.toHaveAttribute("open");
    fireEvent.click(screen.getByRole("button", { name: "Open log for build-body" }));
    await waitFor(() => expect(navigationMocks.fitRecipeNode.mock.calls.at(-1)?.[1]).toBe("build-body"));
    expect(okLog).toHaveAttribute("open");
    // After the run the still thumbnail re-fetches with the run id as cache buster.
    await waitFor(() => {
      const refreshed = document.querySelector('img[src*="/api/recipe/still?path="]') as HTMLImageElement | null;
      expect(refreshed?.getAttribute("src")).toContain("v=run-1");
    });
  });

  it("uses node titles in a single-row run bar and truncates failed detail with a full tooltip", async () => {
    runFails = true;
    renderDetail();
    const buildNode = await screen.findByTestId("recipe-node-build-body");
    fireEvent.click(buildNode.querySelector('button[aria-label="Run from here: Build body"]') as HTMLButtonElement);

    // The run poll resolves after the default 1 s findBy window under load.
    expect(await screen.findByText("run failed", {}, { timeout: 5000 })).toBeInTheDocument();
    const failedChip = screen.getByRole("button", { name: "Open log for build-body" });
    expect(failedChip).toHaveTextContent("Build body · failed · refusing input");
    expect(failedChip).not.toHaveTextContent("build-body · failed");
    expect(failedChip).toHaveStyle({ maxWidth: "420px", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" });
    expect(failedChip.getAttribute("title")).toContain("Build body · failed · refusing input");
    const bar = screen.getByTestId("run-summary-bar");
    expect(bar).toHaveStyle({ flexWrap: "nowrap", overflowX: "auto", height: "36px" });

    fireEvent.click(screen.getByRole("button", { name: "Dismiss run summary" }));
    expect(screen.queryByTestId("run-summary-bar")).not.toBeInTheDocument();
  });

  it("keeps a successful node log collapsed after the run finishes", async () => {
    renderDetail();
    const buildNode = await screen.findByTestId("recipe-node-build-body");
    fireEvent.click(buildNode.querySelector('button[aria-label="Run from here: Build body"]') as HTMLButtonElement);

    expect(await screen.findByText("run ok", {}, { timeout: 5000 })).toBeInTheDocument();
    const okLog = within(buildNode).getByText("Log (1 lines)").closest("details");
    expect(okLog).not.toHaveAttribute("open");
  });

  it("renders cached, stale, missing and failed state pills with failed log detail", async () => {
    const [cached, stale, failed] = graph.nodes;
    expect(cached).toBeDefined();
    expect(stale).toBeDefined();
    expect(failed).toBeDefined();
    graph = {
      ...graph,
      nodes: [
        { ...cached as RecipeGraph["nodes"][number], state: { kind: "cached", reason: "hash matches", commandHash: "a" } },
        { ...stale as RecipeGraph["nodes"][number], state: { kind: "stale", reason: "upstream changed", commandHash: "b" } },
        { ...failed as RecipeGraph["nodes"][number], state: { kind: "failed", reason: "tool exited 2", commandHash: "c", lastRun: { runId: "bad-1", status: "failed", endedAt: "2026-12-15T12:00:00Z", commandHash: "c", logTail: "trace\nboom" } } },
        { ...cached as RecipeGraph["nodes"][number], nodeId: "not-built", stepId: "not-built", title: "Not built yet", outputs: [], state: { kind: "missing", reason: "output absent", commandHash: "d" } },
      ],
    };
    renderDetail();
    expect(await screen.findByTestId("node-state-fetch-case")).toHaveTextContent("cached");
    expect(screen.getByTestId("node-state-build-body")).toHaveTextContent("stale");
    expect(screen.getByTestId("node-state-bake-preview")).toHaveTextContent("failed");
    expect(screen.getByTestId("node-state-not-built")).toHaveTextContent("not built yet");
    expect(screen.getByTestId("node-state-build-body")).toHaveAttribute("title", "upstream changed");
    expect(screen.getByTestId("node-log-bake-preview")).toHaveTextContent("boom");
    expect(screen.getByTestId("node-log-bake-preview").closest("details")).toHaveAttribute("open");
  });

  it("renders as a computed fixed focus panel by default and Exit focus restores flow", async () => {
    renderDetail();
    const panel = await screen.findByTestId("recipe-focus-panel");
    const content = document.querySelector(".admin-content") as HTMLElement;
    content.getBoundingClientRect = () => ({ left: 232, right: 1440, top: 0, bottom: 900, width: 1208, height: 900, x: 232, y: 0, toJSON: () => ({}) });
    fireEvent(window, new Event("resize"));
    await waitFor(() => expect(panel).toHaveStyle({ position: "fixed", left: "232px" }));
    fireEvent.click(screen.getByRole("button", { name: "Exit focus" }));
    expect(panel).not.toHaveStyle({ position: "fixed" });
    expect(screen.getByRole("button", { name: "Enter focus" })).toBeInTheDocument();
  });

  it("defaults eye_texture actor previews to the strongly selected Face view", async () => {
    graph = {
      ...graph,
      nodes: graph.nodes.map((node) => node.nodeId === "build-body" ? { ...node, stepId: "eye_texture" } : node),
    };
    renderDetail();
    const buildNode = await screen.findByTestId("recipe-node-build-body");
    const segmented = buildNode.querySelector('[aria-label="Preview view for Build body"]');
    expect(segmented).not.toBeNull();
    expect(segmented?.querySelector(".ant-segmented-item-selected")).toHaveTextContent("Face");
    const still = buildNode.querySelector('img[src*="view=face"]');
    expect(still).not.toBeNull();
    expect(still).toHaveStyle({ height: "200px", objectFit: "contain" });
  });

  it("cancels a dry-run confirmation without issuing the real PUT", async () => {
    await beginLabelChange("discard-me");
    expect(screen.getByTestId("param-write-diff")).toHaveTextContent("+discard-me");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Confirm recipe parameter change" })).not.toBeInTheDocument());
    const paramBodies = fetchMock.mock.calls
      .filter((call) => (call[0] as string).endsWith("/param"))
      .map((call) => JSON.parse(call[1]?.body as string) as Record<string, unknown>);
    expect(paramBodies).toEqual([{ nodeId: "build-body", dest: "label", value: "discard-me", dryRun: true }]);
  });

  it("undo writes the confirmed before value directly and enables redo", async () => {
    const messageSuccess = vi.spyOn(message, "success").mockReturnValue(undefined as never);
    await beginLabelChange("body-c");
    fireEvent.click(screen.getByRole("button", { name: "Confirm write" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo parameter change" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Undo parameter change" }));
    await waitFor(() => expect(messageSuccess).toHaveBeenCalledWith({ content: "Undid label", duration: 3 }));
    const realBodies = fetchMock.mock.calls
      .filter((call) => (call[0] as string).endsWith("/param"))
      .map((call) => JSON.parse(call[1]?.body as string) as Record<string, unknown>)
      .filter((body) => body["dryRun"] !== true);
    expect(realBodies.at(-1)).toEqual({ nodeId: "build-body", dest: "label", value: "body-a" });
    expect(screen.getByRole("button", { name: "Redo parameter change" })).toBeEnabled();
  });

  it("saved-case params read From your case / You set this, and Keep this locks a pick (F1)", async () => {
    graph = {
      ...graph,
      savedCase: true,
      scenarioVersion: 1,
      scenarioIdentity: "identity-1",
      nodes: graph.nodes.map((node) =>
        node.nodeId !== "build-body"
          ? node
          : {
              ...node,
              params: node.params.map((param) => {
                if (param.dest === "label") {
                  return {
                    ...param,
                    origin: "override" as const,
                    pick: { targetId: "patient", stepId: "build-body", param: "label", source: "person" as const, kept: false },
                  };
                }
                if (param.dest === "height") {
                  return { ...param, origin: "case" as const, casePointer: "/phenotype/height_cm" };
                }
                return param;
              }),
            },
      ),
    };
    renderDetail();
    const buildNode = await screen.findByTestId("recipe-node-build-body");
    expect(within(buildNode).getByText("You set this")).toBeInTheDocument();
    expect(within(buildNode).getByText("From your case")).toBeInTheDocument();
    expect(within(buildNode).getByText("Keep this")).toBeInTheDocument();
    const keepSwitch = buildNode.querySelector('button[aria-label="Keep this label"]');
    expect(keepSwitch).not.toBeNull();
    fireEvent.click(keepSwitch as HTMLButtonElement);
    await waitFor(() => {
      const bodies = fetchMock.mock.calls
        .filter((call) => (call[0] as string).endsWith("/param"))
        .map((call) => JSON.parse(call[1]?.body as string) as Record<string, unknown>);
      expect(bodies).toEqual([expect.objectContaining({ nodeId: "build-body", dest: "label", kept: true, baseIdentity: "identity-1" })]);
    });
  });

  it("selecting a parameter search result fits exactly its owning node", async () => {
    renderDetail();
    const search = await screen.findByRole("combobox", { name: "Search nodes or parameters" });
    fireEvent.mouseDown(search);
    fireEvent.change(search, { target: { value: "height" } });
    const result = await screen.findByText("Build body — height");
    fireEvent.click(result);
    await waitFor(() => {
      expect(navigationMocks.fitRecipeNode).toHaveBeenCalled();
      expect(navigationMocks.fitRecipeNode.mock.calls.at(-1)?.[1]).toBe("build-body");
    });
  });
});

describe("recipe graph refresh preservation", () => {
  it("keeps node positions and viewport without fitting when node ids are unchanged", () => {
    const current = buildGraph();
    const next = { ...buildGraph(), nodes: buildGraph().nodes.map((node) => ({ ...node, title: `${node.title} refreshed` })) };
    const fitView = vi.fn();
    const setViewport = vi.fn().mockResolvedValue(true);
    const viewport = { x: -840, y: 125, zoom: 1.2 };
    const instance = {
      fitView,
      setViewport,
      getViewport: vi.fn(() => viewport),
      getNodes: vi.fn(() => current.nodes.map((node, index) => ({ id: node.nodeId, position: { x: 37 + index * 111, y: 53 + index * 71 } }))),
    };

    const preserved = capturePreservedFlowState(current, next, instance as never);
    expect(preserved?.viewport).toEqual(viewport);
    expect(preserved?.positions.get("build-body")).toEqual({ x: 148, y: 124 });
    expect(fitView).not.toHaveBeenCalled();

    restorePreservedViewport(instance, preserved?.viewport as typeof viewport);
    expect(setViewport).toHaveBeenCalledWith(viewport, { duration: 0 });
    expect(fitView).not.toHaveBeenCalled();
  });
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
