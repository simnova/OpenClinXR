import type { RecipeGraph, RecipeParamView } from "@openclinxr/factory-station-core/recipe-graph";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecipeChecklistRoute } from "./recipe-checklist.js";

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

function buildGraph(): RecipeGraph {
  const node = (stepId: string, params: RecipeParamView[]) => ({
    nodeId: `patient_v1__${stepId}`,
    stepId,
    title: stepId,
    family: "actor" as const,
    actorId: "patient_v1",
    tool: "test-tool",
    toolSha256: "test",
    runKind: "python" as const,
    params,
    outputs: [{ name: "out", kind: "glb" as const, path: "{runDir}/out.glb", resolvedPath: "/runs/out.glb", exists: false }],
    command: [],
    state: { kind: "missing" as const, reason: "test", commandHash: "" },
  });
  return {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId: "demo",
    runDir: "/runs/demo",
    savedCase: true,
    scenarioVersion: 1,
    scenarioIdentity: "identity-1",
    nodes: [
      node("anny_guide", [
        param({
          dest: "params",
          source: { from: "case", pointer: "/phenotype" },
          origin: "case",
          casePointer: "/phenotype",
          value: { actor_role: "patient", phenotype: { age: 41, gender_presentation: "adult_female", skin_tone: "warm_light" }, age: 41 },
        }),
      ]),
      node("mpfb_bake", [
        param({ dest: "skin_tone", origin: "case", casePointer: "/phenotype/skin_tone", value: "warm_light", source: { from: "case", pointer: "/phenotype/skin_tone" } }),
        param({ dest: "hair_style", choices: ["toigo_blunt_bob", "mhair02"], value: "toigo_blunt_bob", origin: "table" }),
        param({ dest: "lower_mhclo", value: null, origin: "default" }),
      ]),
      node("eye_texture", [
        param({
          dest: "colour",
          choices: ["brown", "green", "blue"],
          value: "green",
          origin: "override",
          pick: { targetId: "patient_v1", stepId: "eye_texture", param: "colour", source: "ai", kept: false },
        }),
      ]),
      node("strand_hair", [
        param({
          dest: "colour",
          choices: ["#111111", "#5a4233"],
          value: "#5a4233",
          origin: "override",
          pick: { targetId: "patient_v1", stepId: "strand_hair", param: "colour", source: "ai", kept: false },
        }),
        param({ dest: "groom", type: "path", choices: ["/store/groom/ob2"], value: "/store/groom/ob2", origin: "bind" }),
      ]),
      node("garment_refit", []),
      {
        nodeId: "room__ob_triage_room_v1__room_chain",
        stepId: "room_chain",
        title: "room_chain",
        family: "room",
        tool: "test-tool",
        toolSha256: "test",
        runKind: "node",
        params: [
          param({ dest: "environmentId", origin: "case", casePointer: "$/environment/environmentId", value: "ob_triage_room_v1", source: { from: "case", pointer: "$/environment/environmentId" } }),
          param({
            dest: "seed",
            type: "number",
            value: 4242,
            origin: "override",
            pick: { targetId: "room", stepId: "room_chain", param: "seed", source: "ai", kept: false },
          }),
        ],
        outputs: [{ name: "glb", kind: "glb", path: "{runDir}/room.glb", resolvedPath: "/runs/room.glb", exists: false }],
        command: [],
        state: { kind: "missing", reason: "test", commandHash: "" },
      },
    ],
    edges: [],
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return { ok: status < 300, status, json: async () => payload } as Response;
}

describe("Check the recipe list (F2)", () => {
  let graph: RecipeGraph;
  let fetchMock: ReturnType<typeof vi.fn>;
  let draftConfigured: boolean;
  let draftRefused: boolean;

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
    graph = buildGraph();
    draftConfigured = true;
    draftRefused = false;
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/recipe/demo/graph" && method === "GET") return jsonResponse(graph);
      if (url === "/api/recipe/demo/draft" && method === "GET") {
        return jsonResponse(draftConfigured ? { configured: true, model: "test-model" } : { configured: false });
      }
      if (url === "/api/recipe/demo/draft" && method === "POST") {
        if (draftRefused) return jsonResponse({ error: "The AI draft did not work. You can fill in the list yourself." }, 422);
        return jsonResponse({ applied: 1, draft: null, graph });
      }
      if (url === "/api/recipe/demo/param" && method === "PUT") {
        const body = JSON.parse(init?.body as string) as { nodeId: string; dest: string; value?: unknown; kept?: boolean; baseIdentity?: string };
        graph = {
          ...graph,
          nodes: graph.nodes.map((n) =>
            n.nodeId === body.nodeId
              ? {
                  ...n,
                  params: n.params.map((p) => {
                    if (p.dest !== body.dest) return p;
                    if (body.kept !== undefined && p.pick !== undefined) return { ...p, pick: { ...p.pick, kept: body.kept } };
                    const value = typeof body.value === "string" && body.dest === "params" ? (JSON.parse(body.value) as unknown) : body.value;
                    return { ...p, value };
                  }),
                }
              : n,
          ),
        };
        return jsonResponse({ wrote: { file: "saved case demo v1", kind: "pick", pointer: "/x" }, graph });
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

  function renderPage(): void {
    render(
      <MemoryRouter initialEntries={["/recipe/demo/check"]}>
        <Routes>
          <Route path="/recipe/:scenarioId/check" element={<RecipeChecklistRoute />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("shows the six plain rows with sources, pictures not built, and no technical words", async () => {
    renderPage();
    expect(await screen.findByText("Check the recipe")).toBeInTheDocument();
    for (const heading of ["Patient", "Face and skin", "Hair", "Clothes", "Room", "Equipment"]) {
      expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    }
    expect(screen.getByText("41 years old")).toBeInTheDocument();
    expect(screen.getByText("Female")).toBeInTheDocument();
    expect(screen.getAllByText("From your case").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Filled in by AI").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Not built yet").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Ob triage room")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Let AI fill in the rest" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the detailed graph" })).toHaveAttribute("href", "/recipe/demo");
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/eye_texture|strand_hair|mpfb_bake|anny_guide|room_chain/);
    expect(text).not.toMatch(/#[0-9a-fA-F]{6}/);
    expect(text).not.toContain(".mhclo");
    expect(text).not.toContain("JSON");
    expect(text).not.toMatch(/patient_v1/);
  });

  it("changing hair colour saves through the param route, and Keep this locks it", async () => {
    renderPage();
    await screen.findAllByText("Filled in by AI");
    const select = await screen.findByLabelText("Edit Hair colour");
    fireEvent.mouseDown(select);
    const black = await screen.findByText("Black");
    fireEvent.click(black);
    await waitFor(() => {
      const puts = fetchMock.mock.calls.filter((call) => (call[0] as string).endsWith("/param"));
      expect(puts.length).toBeGreaterThan(0);
      const body = JSON.parse(puts.at(-1)?.[1]?.body as string) as Record<string, unknown>;
      expect(body).toMatchObject({ dest: "colour", value: "#111111", baseIdentity: "identity-1" });
    });
    const keep = await screen.findByLabelText("Keep this Hair colour");
    fireEvent.click(keep);
    await waitFor(() => {
      const puts = fetchMock.mock.calls.filter((call) => (call[0] as string).endsWith("/param"));
      const body = JSON.parse(puts.at(-1)?.[1]?.body as string) as Record<string, unknown>;
      expect(body).toMatchObject({ dest: "colour", kept: true, baseIdentity: "identity-1" });
    });
  });

  it("the AI button posts the draft with the case identity and shows a refusal plainly", async () => {
    renderPage();
    await screen.findAllByText("Filled in by AI");
    fireEvent.click(screen.getByRole("button", { name: "Let AI fill in the rest" }));
    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter((call) => (call[0] as string).endsWith("/draft") && ((call[1] as RequestInit)?.method ?? "GET") === "POST");
      expect(posts.length).toBe(1);
      expect(JSON.parse(posts[0]?.[1]?.body as string)).toEqual({ baseIdentity: "identity-1" });
    });

    draftRefused = true;
    fireEvent.click(screen.getByRole("button", { name: "Let AI fill in the rest" }));
    expect(await screen.findByText("The AI draft did not work. You can fill in the list yourself.")).toBeInTheDocument();
  });

  it("without a model key the button says AI drafting is not set up", async () => {
    draftConfigured = false;
    renderPage();
    const button = await screen.findByRole("button", { name: "AI drafting is not set up" });
    expect(button).toBeDisabled();
  });
});
