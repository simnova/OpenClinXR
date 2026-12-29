/**
 * LAY1 floor-plan panel, exercised through the published checklist route:
 * renders the plan to scale with names and working space, keyboard moves
 * re-check at once and save as moves, turning works, and a bed pushed to
 * the wall reports its cut-off working space.
 */
import type { RecipeGraph, RecipeNode, RecipeParamView } from "@openclinxr/factory-station-core/recipe-graph";
import { planRoomLayout, type RoomLayoutPlan } from "@openclinxr/factory-stations/room-layout";
import { RecipeChecklistRoute } from "@openclinxr/ui-recipe-view";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function planFixture(): RoomLayoutPlan {
  return planRoomLayout({
    scenarioId: "lay1_panel_test_v1",
    seed: 7,
    environmentId: "ob_triage_room_v1",
    actors: [
      { actorId: "patient_a", role: "patient", displayName: "Test Patient", placement: { supportSurface: "bed" } },
      { actorId: "relative_a", role: "family", displayName: "Test Relative", placement: { supportSurface: "chair" } },
    ],
    equipment: ["bedside-monitor"],
    learningObjectives: ["Assess the patient"],
    sizes: {
      bed: { widthM: 2.1, depthM: 0.95, source: "measured test bed GLB" },
      chair: { widthM: 0.55, depthM: 0.55, source: "measured test chair GLB" },
      "bedside-monitor": { widthM: 0.6, depthM: 0.55, source: "measured test monitor GLB" },
    },
    moves: {},
    builtRoom: { widthM: 6.0, depthM: 4.8, ceilingHeightM: 2.65, doorWidthM: 0.95 },
  });
}

function param(over: Partial<RecipeParamView> & { dest: string }): RecipeParamView {
  return {
    flags: [`--${over.dest}`],
    positional: false,
    type: "string",
    required: false,
    default: null,
    choices: null,
    nargs: null,
    repeatable: false,
    help: null,
    source: { from: "param" },
    value: null,
    origin: "default",
    editable: true,
    ...over,
  } as RecipeParamView;
}

function layoutNodeFixture(plan: RoomLayoutPlan, withSuggestion = false): RecipeNode {
  return {
    nodeId: "room__ob_triage_room_v1__room_layout",
    stepId: "room_layout",
    title: "Room layout (plan before building)",
    family: "room",
    tool: "tools/openclinxr/recipe-graph/room-layout-cli.ts",
    toolSha256: "test",
    runKind: "node",
    params: [
      param({ dest: "plan", flags: [], value: JSON.stringify(plan), origin: "bind", editable: false }),
      ...(withSuggestion
        ? [param({ dest: "supportSuggestion", flags: [], choices: ["bed", "stretcher", "exam_table", "chair", "none"] })]
        : []),
    ],
    outputs: [{ name: "plan", kind: "json", path: "{runDir}/room/room-layout-plan.json", resolvedPath: "/runs/room-layout-plan.json", exists: false }],
    command: [],
    state: { kind: "missing", reason: "test", commandHash: "" },
  } as RecipeNode;
}

function graphFixture(plan: RoomLayoutPlan, withSuggestion = false): RecipeGraph {
  const actorNode: RecipeNode = {
    nodeId: "patient_a__anny_guide",
    stepId: "anny_guide",
    title: "anny_guide",
    family: "actor",
    actorId: "patient_a",
    actorName: "Test Patient",
    tool: "test-tool",
    toolSha256: "test",
    runKind: "python",
    params: [
      param({
        dest: "params",
        source: { from: "case", pointer: "/phenotype" },
        origin: "case",
        value: {
          actor_role: "patient",
          phenotype: { age: 41, gender_presentation: "adult_female", skin_tone: "warm_light" },
          age: 41,
        },
      }),
    ],
    outputs: [{ name: "out", kind: "json", path: "{runDir}/case.json", resolvedPath: "/runs/case.json", exists: false }],
    command: [],
    state: { kind: "missing", reason: "test", commandHash: "" },
  } as RecipeNode;
  const roomNode: RecipeNode = {
    nodeId: "room__ob_triage_room_v1__room_chain",
    stepId: "room_chain",
    title: "room_chain",
    family: "room",
    tool: "test-tool",
    toolSha256: "test",
    runKind: "node",
    params: [
      param({
        dest: "environmentId",
        origin: "case",
        value: "ob_triage_room_v1",
        source: { from: "case", pointer: "$/environment/environmentId" },
      }),
    ],
    outputs: [{ name: "glb", kind: "glb", path: "{runDir}/room.glb", resolvedPath: "/runs/room.glb", exists: false }],
    command: [],
    state: { kind: "missing", reason: "test", commandHash: "" },
  } as RecipeNode;
  return {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId: "demo",
    runDir: "/runs/demo",
    savedCase: true,
    scenarioVersion: 1,
    nodes: [actorNode, roomNode, layoutNodeFixture(plan, withSuggestion)],
    edges: [],
  } as RecipeGraph;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return { ok: status < 300, status, json: async () => payload } as Response;
}

describe("room floor plan on the checklist (LAY1)", () => {
  let graph: RecipeGraph;
  let paramWrites: Array<{ nodeId: string; dest: string; value?: unknown }>;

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
    vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); });
    paramWrites = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/recipe/demo/graph" && method === "GET") return jsonResponse(graph);
      if (url === "/api/recipe/demo/run/latest" && method === "GET") return jsonResponse({ error: "unknown run" }, 404);
      if (url === "/api/recipe/demo/draft" && method === "GET") {
        return jsonResponse({ configured: false, open: [], nothingToChoose: [] });
      }
      if (url === "/api/recipe/demo/param" && method === "PUT") {
        const body = JSON.parse(init?.body as string) as { nodeId: string; dest: string; value?: unknown };
        paramWrites.push(body);
        // The move dests (move_<itemId>) have no param on the node, so the
        // returned graph still carries the unchanged server plan.
        return jsonResponse({ wrote: { file: "saved case demo v1", kind: "pick", pointer: "/x" }, graph });
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function renderChecklist(withSuggestion = false): Promise<RoomLayoutPlan> {
    const plan = planFixture();
    graph = graphFixture(plan, withSuggestion);
    render(
      <MemoryRouter initialEntries={["/recipe/demo/check"]}>
        <Routes>
          <Route path="/recipe/:scenarioId/check" element={<RecipeChecklistRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText(/Floor plan/);
    return plan;
  }

  it("draws the floor plan with item names, the learner action and no problems", async () => {
    await renderChecklist();
    expect(screen.getByText(/Everything fits/)).toBeInTheDocument();
    expect(screen.getByText(/Assess the patient/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Chair — Test Relative/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Bed — Test Patient/ })).toBeInTheDocument();
    // LAY2: the plan drives the build, so the sentence is the rebuild one —
    // shown because this fixture's plan differs from the built room.
    expect(screen.getByText(/The room that is built is/)).toBeInTheDocument();
    expect(screen.queryByText(/does not change it yet/)).not.toBeInTheDocument();
  });

  it("keyboard: arrows move the focused item and save the move as a pick value", async () => {
    const plan = await renderChecklist();
    const chair = screen.getByRole("button", { name: /Chair — Test Relative/ });
    fireEvent.keyDown(chair, { key: "ArrowRight" });
    await waitFor(() => expect(paramWrites.length).toBeGreaterThan(0));
    const write = paramWrites.at(-1) as { nodeId: string; dest: string; value?: unknown };
    expect(write.dest).toBe("move_chair-relative_a");
    const before = plan.items.find((i) => i.itemId === "chair-relative_a");
    expect(Number(String(write.value).split(",")[0])).toBeCloseTo((before?.centre.x ?? 0) + 0.1, 2);
  });

  it("keyboard: R turns the focused item 90 degrees and saves it", async () => {
    const plan = await renderChecklist();
    const chair = screen.getByRole("button", { name: /Chair — Test Relative/ });
    fireEvent.keyDown(chair, { key: "r" });
    await waitFor(() => expect(paramWrites.length).toBeGreaterThan(0));
    const value = String(paramWrites.at(-1)?.value ?? "");
    const before = plan.items.find((i) => i.itemId === "chair-relative_a");
    expect(Number(value.split(",")[2])).toBe(((before?.rotationDeg ?? 0) + 90) % 360);
  });

  it("turn button: clicking Turn 90 degrees saves the selected item rotated +90", async () => {
    const plan = await renderChecklist();
    const selected = plan.items[0] as NonNullable<RoomLayoutPlan["items"][number]>;
    expect(screen.getByText(`Selected: ${selected.name}`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Turn selected item 90 degrees" }));
    await waitFor(() => expect(paramWrites.length).toBeGreaterThan(0));
    const write = paramWrites.at(-1) as { nodeId: string; dest: string; value?: unknown };
    expect(write.dest).toBe(`move_${selected.itemId}`);
    const [x, z, rotation] = String(write.value).split(",").map(Number);
    expect(x).toBe(Math.round(selected.centre.x * 100) / 100);
    expect(z).toBe(Math.round(selected.centre.z * 100) / 100);
    expect(rotation).toBe((selected.rotationDeg + 90) % 360);
  });

  it("dragging saves where the item was dropped, and an unchanged server plan does not put it back", async () => {
    const plan = await renderChecklist();
    const svg = screen.getByRole("img", { name: /Floor plan/ });
    const width = (plan.room.widthM + 0.8) * 100;
    const height = (plan.room.depthM + 1.25) * 100;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) });
    const before = plan.items.find((i) => i.kind === "chair")?.centre as { x: number; z: number };
    const chair = screen.getByRole("button", { name: /Chair — Test Relative/ });
    fireEvent.pointerDown(chair, { clientX: 200, clientY: 200 });
    fireEvent.pointerMove(svg, { clientX: 230, clientY: 200 });
    fireEvent.pointerMove(svg, { clientX: 250, clientY: 190 });
    fireEvent.pointerUp(svg);
    expect(screen.getByText("You moved this")).toBeInTheDocument();
    await waitFor(() => expect(paramWrites).toHaveLength(1));
    const [x, z] = String(paramWrites[0]?.value).split(",").map(Number);
    expect(x).toBeCloseTo(before.x + 0.5, 1);
    expect(z).toBeCloseTo(before.z - 0.1, 1);
    // The param write returns the unchanged server plan; the local move stays.
    await waitFor(() => expect(screen.getByText("You moved this")).toBeInTheDocument());
  });

  it("bed against a wall: pushing the bed north reports the cut-off north working space at once", async () => {
    await renderChecklist();
    const bed = screen.getByRole("button", { name: /Bed — Test Patient/ });
    for (let i = 0; i < 30; i += 1) fireEvent.keyDown(bed, { key: "ArrowUp" });
    expect(screen.getAllByText(/reaches past the north wall/).length).toBeGreaterThan(0);
  });

  it("shows the support suggestion choice only when the node offers it", async () => {
    await renderChecklist(true);
    expect(screen.getByText(/Patient support not named in your case/)).toBeInTheDocument();
  });
});
