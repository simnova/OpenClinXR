/**
 * LAY1 floor-plan panel: renders the plan to scale with names and working
 * space, keyboard moves re-check at once and save as moves, turning works,
 * and a bed pushed to the wall reports its cut-off working space.
 */
import type { RecipeNode, RecipeParamView } from "@openclinxr/factory-station-core/recipe-graph";
import { planRoomLayout, type RoomLayoutPlan } from "@openclinxr/factory-stations/room-layout";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoomLayoutPanel } from "./room-layout-panel.js";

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

afterEach(() => cleanup());

describe("RoomLayoutPanel", () => {
  it("draws the floor plan with item names, the learner action and no problems", () => {
    const plan = planFixture();
    render(<RoomLayoutPanel plan={plan} layoutNode={layoutNodeFixture(plan)} busy={false} onMove={vi.fn()} onSuggest={vi.fn()} />);
    expect(screen.getByText(/Floor plan/)).toBeInTheDocument();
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
    const plan = planFixture();
    const onMove = vi.fn();
    render(<RoomLayoutPanel plan={plan} layoutNode={layoutNodeFixture(plan)} busy={false} onMove={onMove} onSuggest={vi.fn()} />);
    const chair = screen.getByRole("button", { name: /Chair — Test Relative/ });
    fireEvent.keyDown(chair, { key: "ArrowRight" });
    await waitFor(() => expect(onMove).toHaveBeenCalled());
    const [itemId, value] = onMove.mock.calls.at(-1) as [string, string];
    expect(itemId).toBe("chair-relative_a");
    const before = plan.items.find((i) => i.itemId === itemId);
    expect(Number(value.split(",")[0])).toBeCloseTo((before?.centre.x ?? 0) + 0.1, 2);
  });

  it("keyboard: R turns the focused item 90 degrees and saves it", async () => {
    const plan = planFixture();
    const onMove = vi.fn();
    render(<RoomLayoutPanel plan={plan} layoutNode={layoutNodeFixture(plan)} busy={false} onMove={onMove} onSuggest={vi.fn()} />);
    const chair = screen.getByRole("button", { name: /Chair — Test Relative/ });
    fireEvent.keyDown(chair, { key: "r" });
    await waitFor(() => expect(onMove).toHaveBeenCalled());
    const value = String(onMove.mock.calls.at(-1)?.[1] ?? "");
    const before = plan.items.find((i) => i.itemId === "chair-relative_a");
    expect(Number(value.split(",")[2])).toBe(((before?.rotationDeg ?? 0) + 90) % 360);
  });

  it("dragging saves where the item was dropped, and an unchanged server plan does not put it back", async () => {
    const plan = planFixture();
    const onMove = vi.fn();
    const copy = (): RoomLayoutPlan => JSON.parse(JSON.stringify(plan)) as RoomLayoutPlan;
    const panel = (): React.ReactElement => (
      <RoomLayoutPanel plan={copy()} layoutNode={layoutNodeFixture(plan)} busy={false} onMove={onMove} onSuggest={vi.fn()} />
    );
    const view = render(panel());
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
    view.rerender(panel());
    expect(screen.getByText("You moved this")).toBeInTheDocument();
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1));
    const [x, z] = String(onMove.mock.calls[0]?.[1]).split(",").map(Number);
    expect(x).toBeCloseTo(before.x + 0.5, 1);
    expect(z).toBeCloseTo(before.z - 0.1, 1);
  });

  it("bed against a wall: pushing the bed north reports the cut-off north working space at once", () => {
    const plan = planFixture();
    render(<RoomLayoutPanel plan={plan} layoutNode={layoutNodeFixture(plan)} busy={false} onMove={vi.fn()} onSuggest={vi.fn()} />);
    const bed = screen.getByRole("button", { name: /Bed — Test Patient/ });
    for (let i = 0; i < 30; i += 1) fireEvent.keyDown(bed, { key: "ArrowUp" });
    expect(screen.getAllByText(/reaches past the north wall/).length).toBeGreaterThan(0);
  });

  it("shows the support suggestion choice only when the node offers it", () => {
    const plan = planFixture();
    render(
      <RoomLayoutPanel plan={plan} layoutNode={layoutNodeFixture(plan, true)} busy={false} onMove={vi.fn()} onSuggest={vi.fn()} />,
    );
    expect(screen.getByText(/Patient support not named in your case/)).toBeInTheDocument();
  });
});
