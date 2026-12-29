import "@testing-library/jest-dom/vitest";
import type { RecipeGraph, RecipeNode } from "@openclinxr/factory-station-core/recipe-graph";
import { RecipeGraphRoute } from "@openclinxr/ui-recipe-view";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const GAP = 40;
const heights = new Map<string, number>();
let resizeAll: () => void;
let answerSecondLoad: () => void;

type Resize = { target: Element; contentRect: { width: number; height: number } };
const resized = (target: Element): Resize => ({ target, contentRect: { width: 1200, height: 800 } });

function card(nodeId: string): RecipeNode {
  return {
    nodeId,
    stepId: nodeId,
    title: nodeId,
    family: "equipment",
    tool: "test-tool",
    toolSha256: "test",
    runKind: "python",
    params: [],
    outputs: [],
    command: [],
    state: { kind: "cached", reason: "fixture", commandHash: "test" },
  } as RecipeNode;
}

const wrapper = (id: string): HTMLElement => screen.getByTestId(`recipe-node-${id}`).closest(".react-flow__node") as HTMLElement;
function place(id: string): { x: number; y: number } {
  const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(wrapper(id).style.transform);
  return { x: Number(match?.[1]), y: Number(match?.[2]) };
}

/** Three cards in one column: each starts below the end of the one above it. */
async function expectStacked(): Promise<void> {
  await waitFor(() => {
    expect(place("one").y).toBe(0);
    expect(place("two").y).toBe((heights.get("one") ?? 0) + GAP);
    expect(place("three").y).toBe((heights.get("one") ?? 0) + (heights.get("two") ?? 0) + 2 * GAP);
  });
}

describe("recipe graph card places", () => {
  beforeEach(() => {
    heights.clear();
    for (const [id, height] of [["one", 1500], ["two", 300], ["three", 200]] as const) heights.set(id, height);
    const watched = new Map<Element, (entries: Resize[]) => void>();
    resizeAll = () => {
      for (const [target, callback] of watched) callback([resized(target)]);
    };
    vi.stubGlobal("ResizeObserver", class {
      private readonly callback: (entries: Resize[]) => void;
      constructor(callback: (entries: Resize[]) => void) {
        this.callback = callback;
      }
      observe(target: Element): void {
        watched.set(target, this.callback);
        setTimeout(() => act(() => this.callback([resized(target)])), 0); // the browser reports the first size after the page is drawn
      }
      unobserve(target: Element): void {
        watched.delete(target);
      }
      disconnect(): void {
        watched.clear();
      }
    });
    vi.stubGlobal("DOMMatrixReadOnly", class {
      m22 = 1;
    });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }));
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1200, 800));
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(360);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return heights.get(this.dataset["id"] ?? "") ?? 800;
    });
    const graph = { schema: "openclinxr.recipe-graph.v1", scenarioId: "demo", runDir: "/runs/demo", nodes: ["one", "two", "three"].map(card), edges: [] } as RecipeGraph;
    const answer = (): Response => ({ ok: true, status: 200, json: async () => structuredClone(graph) }) as Response;
    const secondLoad = new Promise<Response>((resolve) => {
      answerSecondLoad = () => resolve(answer());
    });
    vi.stubGlobal("fetch", vi.fn(() => secondLoad).mockResolvedValueOnce(answer()));
    render(
      <StrictMode>
        <MemoryRouter initialEntries={["/recipe/demo"]}>
          <Routes>
            <Route path="/recipe/:scenarioId" element={<RecipeGraphRoute />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("places each card below the measured end of the one above", async () => {
    await screen.findByTestId("recipe-node-one");
    await expectStacked();
  });

  it("still does when the recipe loads again before the first cards are measured", async () => {
    await screen.findByTestId("recipe-node-one");
    expect(place("two").y).toBeLessThan(1500);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
    await act(async () => answerSecondLoad());
    await expectStacked();
  });

  it("moves the cards below when a card grows", async () => {
    await screen.findByTestId("recipe-node-one");
    await expectStacked();
    heights.set("one", 1900);
    act(() => resizeAll());
    await expectStacked();
  });

  it("a dragged card moves and keeps its own place when another card grows", async () => {
    await screen.findByTestId("recipe-node-one");
    await expectStacked();
    const start = place("two");
    // The drag library needs event.view, which jsdom refuses in the constructor.
    const mouse = (type: string, target: Window | Element, clientX: number, clientY: number): void => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY });
      Object.defineProperty(event, "view", { value: window });
      fireEvent(target, event);
    };
    mouse("mousedown", wrapper("two"), 100, 100);
    mouse("mousemove", window, 110, 110);
    mouse("mousemove", window, 260, 180);
    mouse("mouseup", window, 260, 180);
    await waitFor(() => expect(place("two").x).toBeGreaterThan(start.x + 50));
    const dropped = place("two");
    expect(place("one")).toEqual({ x: 0, y: 0 });
    heights.set("one", 1900);
    act(() => resizeAll());
    await waitFor(() => expect(place("three").y).toBe(1900 + 300 + 2 * GAP));
    expect(place("two")).toEqual(dropped);
  });
});
