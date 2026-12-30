import type { RecipeGraph, RecipeNode } from "@openclinxr/factory-station-core/recipe-graph";
import { RecipeGraphRoute } from "@openclinxr/ui-recipe-view";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const canvasMocks = vi.hoisted(() => ({ dispose: vi.fn() }));

/** Mocked three: the lazy canvas module builds a renderer and disposes it on unmount. */
vi.mock("three", () => {
  class MockWebGLRenderer {
    domElement = document.createElement("canvas");
    dispose = canvasMocks.dispose;
  }
  return { WebGLRenderer: MockWebGLRenderer };
});

/**
 * Mock the lazy 3D chunk by its absolute resolved path: strict-package tests
 * may not reference own-package internals by a relative specifier, and every
 * import under test goes through the package name above. The mock still goes
 * through the mocked three WebGLRenderer and disposes it on unmount, so the
 * test asserts the real teardown contract (renderer.dispose on close).
 */
const glbCanvas = vi.hoisted(() => ({
  // The built chunk, and its source for the coverage run, which reads packages from src.
  built: decodeURIComponent(new URL("../dist/recipe-graph-glb-canvas.js", import.meta.url).pathname),
  source: decodeURIComponent(new URL("./recipe-graph-glb-canvas.tsx", import.meta.url).pathname),
  mock: async () => {
    const React = await import("react");
    const three = await import("three");
    function MockRecipeGlbCanvas({ src }: { src: string }): React.ReactElement {
      React.useEffect(() => {
        const renderer = new (three.WebGLRenderer as unknown as new () => { dispose: () => void })();
        return () => {
          renderer.dispose();
        };
      }, []);
      return React.createElement("canvas", { "data-testid": "mock-glb-canvas", "data-src": src });
    }
    return { __esModule: true, default: MockRecipeGlbCanvas, RecipeGlbCanvas: MockRecipeGlbCanvas };
  },
}));
vi.mock(glbCanvas.built, glbCanvas.mock);
vi.mock(glbCanvas.source, glbCanvas.mock);

function singleNodeGraph(output: RecipeNode["outputs"][number]): RecipeGraph {
  const node: RecipeNode = {
    nodeId: "preview-node",
    stepId: "preview_step",
    title: "Preview node",
    family: "actor",
    actorId: "patient",
    stem: "patient",
    tool: "stations/preview/step.py",
    toolSha256: "test",
    runKind: "python",
    params: [],
    outputs: [output],
    command: [],
    state: { kind: "cached", reason: "fixture", commandHash: "test" },
  } as RecipeNode;
  return {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId: "demo",
    runDir: "/runs/demo",
    nodes: [node],
    edges: [],
  } as RecipeGraph;
}

function jsonResponse(payload: unknown): Response {
  return { ok: true, status: 200, text: async () => JSON.stringify(payload), json: async () => payload } as Response;
}

describe("recipe artifact preview through the graph route", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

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
    canvasMocks.dispose.mockClear();
    fetchMock = vi.fn(async () => {
      throw new Error("unexpected fetch");
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function renderRoute(graph: RecipeGraph): void {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/recipe/demo/graph") return jsonResponse(graph);
      throw new Error(`unexpected fetch: ${url}`);
    });
    render(
      <MemoryRouter initialEntries={["/recipe/demo"]}>
        <Routes>
          <Route path="/recipe/:scenarioId" element={<RecipeGraphRoute pollIntervalMs={60_000} />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  async function openPreview(): Promise<void> {
    // ReactFlow marks off-viewport nodes hidden in jsdom, which blanks
    // accessible-name computation (the page tests query the same way).
    const button = await waitFor(() => {
      const found = document.querySelector('button[aria-label="Open full-size preview for Preview node"]');
      if (found === null) throw new Error("preview button not rendered yet");
      return found as HTMLButtonElement;
    });
    fireEvent.click(button);
  }

  it("image output opens the full-size viewer with the file-route src", async () => {
    renderRoute(
      singleNodeGraph({
        name: "preview",
        kind: "image",
        path: "{runDir}/preview.png",
        resolvedPath: "/runs/demo/preview.png",
        exists: true,
      }),
    );
    await openPreview();
    const img = await screen.findByAltText("/runs/demo/preview.png");
    expect(img).toHaveAttribute("src", "/api/recipe/file?path=%2Fruns%2Fdemo%2Fpreview.png&v=0");
  });

  it("glb output lazy-loads the 3D tab, shows the 5-view stills grid including face, and disposes the renderer on close", async () => {
    renderRoute(
      singleNodeGraph({
        name: "body",
        kind: "glb",
        path: "{runDir}/body.glb",
        resolvedPath: "/runs/demo/body.glb",
        exists: true,
      }),
    );
    await openPreview();

    // The 3D tab mounts the lazy canvas chunk with the file-route src.
    const canvas = await screen.findByTestId("mock-glb-canvas");
    expect(canvas).toHaveAttribute("data-src", "/api/recipe/file?path=%2Fruns%2Fdemo%2Fbody.glb&v=0");

    // The Stills tab shows body views plus the 512px face close-up.
    fireEvent.click(screen.getByRole("tab", { name: "Stills" }));
    const grid = await screen.findByTestId("stills-grid");
    const stills = within(grid).getAllByRole("img");
    expect(stills).toHaveLength(5);
    const srcs = stills.map((img) => img.getAttribute("src") ?? "");
    for (const view of ["front", "side", "three_quarter_left", "three_quarter_right", "face"]) {
      expect(srcs.some((src) => src.includes("/api/recipe/still?path=%2Fruns%2Fdemo%2Fbody.glb") && src.includes(`view=${view}`))).toBe(true);
    }

    // Unmounting the route unmounts the canvas and disposes the renderer.
    cleanup();
    await waitFor(() => {
      expect(canvasMocks.dispose).toHaveBeenCalled();
    }, { timeout: 5000 });
  });
});
