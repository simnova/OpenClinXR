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

function buildGraph(opts: { filled?: boolean; emptyRoom?: boolean; twoActors?: boolean } = {}): RecipeGraph {
  const filled = opts.filled === true;
  const aiPick = (stepId: string, pickParam: string) => ({
    targetId: "patient_v1",
    stepId,
    param: pickParam,
    source: "ai" as const,
    kept: false,
  });
  const node = (stepId: string, params: RecipeParamView[], actorId = "patient_v1", actorName?: string) => ({
    nodeId: `${actorId}__${stepId}`,
    stepId,
    title: stepId,
    family: "actor" as const,
    actorId,
    ...(actorName !== undefined ? { actorName } : {}),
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
          value: {
            actor_role: "patient",
            phenotype: {
              age: 41,
              gender_presentation: "adult_female",
              skin_tone: "warm_light",
              ...(filled ? { build: "average" } : {}),
            },
            age: 41,
          },
        }),
      ], "patient_v1", "Test Patient"),
      node("mpfb_bake", [
        param({ dest: "skin_tone", origin: "case", casePointer: "/phenotype/skin_tone", value: "warm_light", choices: ["warm_light_child", "warm_light", "deep_warm"], source: { from: "case", pointer: "/phenotype/skin_tone" } }),
        param({
          dest: "build",
          choices: ["slender", "average", "athletic", "heavy"],
          value: filled ? "average" : null,
          origin: filled ? "case" : "default",
          ...(filled ? { casePointer: "/phenotype/build" } : {}),
        }),
        param({
          dest: "hair_style",
          choices: ["toigo_blunt_bob", "mhair02"],
          value: "toigo_blunt_bob",
          origin: filled ? "override" : "table",
          ...(filled ? { pick: aiPick("mpfb_bake", "hair_style") } : {}),
        }),
        param({
          dest: "upper_mhclo",
          choices: ["toigo_basic_tucked_t-shirt", "Scrub_Shirt", "crudegown"],
          value: filled ? "toigo_basic_tucked_t-shirt" : "/cache/garments/toigo_basic_tucked_t-shirt.mhclo",
          origin: filled ? "override" : "recorded",
          ...(filled ? { pick: aiPick("mpfb_bake", "upper_mhclo") } : {}),
        }),
        param({
          dest: "lower_mhclo",
          choices: ["cargo_pants", "punkduck_female_tight_jeans"],
          value: filled ? "cargo_pants" : "/cache/garments/elvs_jeans_bootcut.mhclo",
          origin: filled ? "override" : "recorded",
          ...(filled ? { pick: aiPick("mpfb_bake", "lower_mhclo") } : {}),
        }),
        param({
          dest: "shoe_mhclo",
          choices: ["toigo_mj_cloth_shoes", "toigo_flats"],
          value: filled ? "toigo_mj_cloth_shoes" : "toigo_mj_cloth_shoes",
          origin: filled ? "override" : "table",
          ...(filled ? { pick: aiPick("mpfb_bake", "shoe_mhclo") } : {}),
        }),
      ], "patient_v1", "Test Patient"),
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
          choices: ["#111111", "#54402f", "#5a4233", "#927a5e"],
          value: "#5a4233",
          origin: "override",
          pick: { targetId: "patient_v1", stepId: "strand_hair", param: "colour", source: "ai", kept: false },
        }),
        param({ dest: "groom", type: "path", choices: ["/store/groom/ob2"], value: "/store/groom/ob2", origin: "bind" }),
      ], "patient_v1", "Test Patient"),
      node("garment_refit", [], "patient_v1", "Test Patient"),
      ...(opts.twoActors === true
        ? [
            node("anny_guide", [
              param({
                dest: "params",
                source: { from: "case", pointer: "/phenotype" },
                origin: "case",
                casePointer: "/phenotype",
                value: { actor_role: "nurse", phenotype: { age: 35, gender_presentation: "adult_male" }, age: 35 },
              }),
            ], "nurse_v1", "Nurse Joy"),
            node("mpfb_bake", [
              param({ dest: "skin_tone", choices: ["warm_light", "deep_warm"], value: null, origin: "case" }),
              param({ dest: "build", choices: ["slender", "average"], value: null, origin: "default" }),
              param({ dest: "hair_style", choices: ["mhair02"], value: "mhair02", origin: "table" }),
              param({ dest: "upper_mhclo", choices: ["Scrub_Shirt"], value: null, origin: "default" }),
              param({ dest: "lower_mhclo", choices: ["Scrub_Pants"], value: null, origin: "default" }),
              param({ dest: "shoe_mhclo", choices: ["toigo_mj_cloth_shoes"], value: null, origin: "table" }),
            ], "nurse_v1", "Nurse Joy"),
            node("eye_texture", [
              param({ dest: "colour", choices: ["brown", "blue"], value: "brown", origin: "default" }),
            ], "nurse_v1", "Nurse Joy"),
            node("strand_hair", [
              param({ dest: "colour", choices: ["#111111"], value: "#111111", origin: "default" }),
            ], "nurse_v1", "Nurse Joy"),
          ]
        : []),
      {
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
            casePointer: "$/environment/environmentId",
            value: opts.emptyRoom === true ? "" : "ob_triage_room_v1",
            source: { from: "case", pointer: "$/environment/environmentId" },
          }),
          param({
            dest: "seed",
            type: "number",
            value: 4242,
            origin: "override",
            pick: { targetId: "room", stepId: "room_chain", param: "seed", source: "ai", kept: false },
          }),
          param({
            dest: "lightingMood",
            choices: ["ed_exam_bright", "clinic_day", "evening_calm"],
            value: filled ? "evening_calm" : "clinic_day",
            origin: filled ? "override" : "default",
            ...(filled ? { pick: { targetId: "room", stepId: "room_chain", param: "lightingMood", source: "ai" as const, kept: false } } : {}),
          }),
          param({
            dest: "finishPreset",
            choices: ["peds_calm", "clinic_day", "evening_calm", "ward_photo"],
            value: filled ? "ward_photo" : "peds_calm",
            origin: filled ? "override" : "default",
            ...(filled ? { pick: { targetId: "room", stepId: "room_chain", param: "finishPreset", source: "ai" as const, kept: false } } : {}),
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
  let draftDelay: boolean;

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
    draftDelay = false;
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/recipe/demo/graph" && method === "GET") return jsonResponse(graph);
      if (url === "/api/recipe/demo/draft" && method === "GET") {
        return jsonResponse(draftConfigured ? { configured: true, model: "test-model" } : { configured: false });
      }
      if (url === "/api/recipe/demo/draft" && method === "POST") {
        if (draftDelay) return new Promise<Response>(() => undefined);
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

  function paramPuts(): Array<Record<string, unknown>> {
    return fetchMock.mock.calls
      .filter((call) => (call[0] as string).endsWith("/param"))
      .map((call) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>);
  }

  it("F2b-1a: room variation shows the current value; blur/Enter on empty or unchanged saves nothing", async () => {
    renderPage();
    const input = (await screen.findByLabelText("Edit Room variation")) as HTMLInputElement;
    expect(input.value).toBe("4242");
    // Tabbing through: focus then blur with no change must not PUT seed 0 (or anything).
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(paramPuts()).toEqual([]);
    // Clearing the field and blurring must not PUT either, and the value comes back.
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(paramPuts()).toEqual([]);
    expect(input.value).toBe("4242");
    // A real new whole number in range saves on blur.
    fireEvent.change(input, { target: { value: "777" } });
    fireEvent.blur(input);
    await waitFor(() => expect(paramPuts()).toHaveLength(1));
    expect(paramPuts()[0]).toMatchObject({ dest: "seed", value: 777 });
  });

  it("F2b-1b: clothes that are only tool defaults or paths read Not set yet, with no source", async () => {
    renderPage();
    await screen.findByText("Check the recipe");
    const clothes = screen.getByLabelText("Clothes");
    expect(clothes.textContent).toContain("Top");
    expect(clothes.textContent).toContain("Trousers or dress");
    expect(clothes.textContent).toContain("Shoes");
    expect(clothes.textContent).not.toContain("bootcut");
    expect(clothes.textContent).not.toContain("mhclo");
    const notSet = [...clothes.querySelectorAll("*")].filter((el) => el.childElementCount === 0 && el.textContent === "Not set yet");
    expect(notSet.length).toBeGreaterThanOrEqual(3);
  });

  it("F2b-1c: an empty room type has no From your case tag", async () => {
    graph = buildGraph({ emptyRoom: true });
    renderPage();
    await screen.findByText("Check the recipe");
    const room = screen.getByLabelText("Room");
    expect(room.textContent).toContain("Room type");
    expect(room.textContent).not.toContain("From your case");
  });

  it("F2b-4: the shown hair colour words are the same label the box offers for that choice", async () => {
    renderPage();
    // #5a4233 ranks lightest among the two hexes labelled plain "Brown".
    expect((await screen.findAllByText("Brown, lightest")).length).toBeGreaterThanOrEqual(1);
    const select = await screen.findByLabelText("Edit Hair colour");
    fireEvent.mouseDown(select);
    expect((await screen.findAllByText("Brown, lightest")).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("Brown", { exact: true })).toBeNull();
  });

  it("F2b-4: while drafting the button says Filling in..., then AI filled in N things", async () => {
    renderPage();
    await screen.findAllByText("Filled in by AI");
    draftDelay = true;
    fireEvent.click(screen.getByRole("button", { name: "Let AI fill in the rest" }));
    const busy = await screen.findByRole("button", { name: "Filling in..." });
    expect(busy).toBeDisabled();
  });

  it("F2b-4: a finished draft line says how many things were filled in", async () => {
    renderPage();
    await screen.findAllByText("Filled in by AI");
    fireEvent.click(screen.getByRole("button", { name: "Let AI fill in the rest" }));
    expect(await screen.findByText("AI filled in 1 things. Check them.")).toBeInTheDocument();
  });

  it("F2b-4: the draft button is disabled only when nothing is left, with the reason in words", async () => {
    graph = buildGraph({ filled: true });
    renderPage();
    const button = await screen.findByRole("button", { name: "Let AI fill in the rest" });
    expect(button).toBeDisabled();
    expect(screen.getByText("Everything is filled in")).toBeInTheDocument();
  });

  it("F2b-5: with two people, each gets a group headed by name and role", async () => {
    graph = buildGraph({ twoActors: true });
    renderPage();
    expect((await screen.findAllByText("Test Patient (Patient)")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Nurse Joy (Nurse)").length).toBeGreaterThanOrEqual(1);
    // The nurse's skin param is case-bound but valueless: it reads Not set yet, never blank
    // (face section unset lines: nurse skin tone + nurse eye colour = 2).
    const face = screen.getByLabelText("Face and skin");
    expect(face.textContent?.match(/Not set yet/g)).toHaveLength(2);
  });

  it("F2b-4: a garment pick resolved to a file path still shows its plain name in the box", async () => {
    graph = buildGraph({ filled: true });
    const mpfb = graph.nodes.find((n) => n.stepId === "mpfb_bake")!;
    const upper = mpfb.params.find((p) => p.dest === "upper_mhclo")!;
    upper.value = "/cache/garments/toigo_basic_tucked_t-shirt.mhclo";
    renderPage();
    await screen.findAllByText("Filled in by AI");
    await screen.findByLabelText("Edit Top");
    // Shown value text and the box's selected label are the same words (twice).
    expect((await screen.findAllByText("Basic tucked t shirt")).length).toBeGreaterThanOrEqual(2);
  });

  it("without a model key the button says AI drafting is not set up", async () => {
    draftConfigured = false;
    renderPage();
    const button = await screen.findByRole("button", { name: "AI drafting is not set up" });
    expect(button).toBeDisabled();
  });
});
