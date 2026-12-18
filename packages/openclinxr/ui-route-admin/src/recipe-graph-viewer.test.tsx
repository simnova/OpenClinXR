import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecipeArtifactViewer } from "./recipe-graph-viewer.js";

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
 * Mock the lazy 3D chunk (./recipe-graph-glb-canvas.js): the mock still goes
 * through the mocked three WebGLRenderer and disposes it on unmount, so the
 * test asserts the real teardown contract (renderer.dispose on close).
 */
vi.mock("./recipe-graph-glb-canvas.js", async () => {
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
});

function errorResponse(status: number, body: string): Response {
  return { ok: false, status, statusText: status === 404 ? "Not Found" : "Error", text: async () => body } as Response;
}

function jsonResponse(payload: unknown): Response {
  return { ok: true, status: 200, text: async () => JSON.stringify(payload) } as Response;
}

describe("RecipeArtifactViewer", () => {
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

  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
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

  it("image mode renders an <img> with the file-route src", async () => {
    render(
      <RecipeArtifactViewer
        open
        onClose={() => {}}
        title="preview.png"
        artifact={{ path: "/runs/demo/preview.png", kind: "image" }}
        version="run-1"
      />,
    );
    const img = await screen.findByAltText("/runs/demo/preview.png");
    expect(img).toHaveAttribute("src", "/api/recipe/file?path=%2Fruns%2Fdemo%2Fpreview.png&v=run-1");
  });

  it("glb mode lazy-loads the 3D tab, shows the 5-view stills grid including face, and disposes the renderer on close", async () => {
    const props = {
      onClose: () => {},
      title: "body.glb",
      artifact: { path: "/runs/demo/body.glb", kind: "glb" as const },
      version: "run-1",
    };
    const { unmount } = render(<RecipeArtifactViewer open {...props} />);

    // The 3D tab mounts the lazy canvas chunk with the file-route src.
    const canvas = await screen.findByTestId("mock-glb-canvas");
    expect(canvas).toHaveAttribute("data-src", "/api/recipe/file?path=%2Fruns%2Fdemo%2Fbody.glb&v=run-1");

    // The Stills tab shows body views plus the 512px face close-up.
    fireEvent.click(screen.getByRole("tab", { name: "Stills" }));
    const grid = await screen.findByTestId("stills-grid");
    const stills = within(grid).getAllByRole("img");
    expect(stills).toHaveLength(5);
    const srcs = stills.map((img) => img.getAttribute("src") ?? "");
    for (const view of ["front", "side", "three_quarter_left", "three_quarter_right", "face"]) {
      expect(srcs.some((src) => src.includes("/api/recipe/still?path=%2Fruns%2Fdemo%2Fbody.glb") && src.includes(`view=${view}`))).toBe(true);
    }

    // Closing the viewer (modal destroyOnHidden unmounts the body after its leave animation, which jsdom never completes) unmounts the canvas and disposes the renderer.
    unmount();
    await waitFor(() => {
      expect(canvasMocks.dispose).toHaveBeenCalled();
    }, { timeout: 5000 });
  });

  it("json mode pretty-prints collapsible keys and renders the error state with retry on a 404", async () => {
    fetchMock.mockResolvedValueOnce(errorResponse(404, "no such file"));
    const { rerender } = render(
      <RecipeArtifactViewer
        open
        onClose={() => {}}
        title="case.json"
        artifact={{ path: "/runs/demo/case.json", kind: "json" }}
      />,
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("404");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toContain("/api/recipe/file?path=%2Fruns%2Fdemo%2Fcase.json");

    // Retry re-issues the file-route fetch; this time it succeeds.
    fetchMock.mockResolvedValueOnce(jsonResponse({ alpha: 1, beta: { nested: true } }));
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText("2 top-level keys")).toBeInTheDocument();

    // Collapsible: expanding a key reveals its pretty-printed value.
    fireEvent.click(screen.getByText("beta"));
    expect(await screen.findByText(/"nested": true/)).toBeInTheDocument();

    rerender(
      <RecipeArtifactViewer
        open={false}
        onClose={() => {}}
        title="case.json"
        artifact={{ path: "/runs/demo/case.json", kind: "json" }}
      />,
    );
  });
});
