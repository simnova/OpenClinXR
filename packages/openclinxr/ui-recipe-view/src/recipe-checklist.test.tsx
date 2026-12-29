import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { RecipeGraph, RecipeParamView } from "@openclinxr/factory-station-core/recipe-graph";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecipeChecklistRoute } from "@openclinxr/ui-recipe-view";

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

function buildGraph(opts: { filled?: boolean; emptyRoom?: boolean; twoActors?: boolean; caseSeed?: boolean } = {}): RecipeGraph {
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
            value: opts.caseSeed === true ? 42 : 4242,
            origin: opts.caseSeed === true ? "case" : "override",
            ...(opts.caseSeed === true
              ? { casePointer: "$/environment/seed", source: { from: "case", pointer: "$/environment/seed" } as RecipeParamView["source"] }
              : { pick: { targetId: "room", stepId: "room_chain", param: "seed", source: "ai" as const, kept: false } }),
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

type OpenItem = { targetId: string; stepId: string; param: string; choices?: Array<string | number | boolean>; numeric?: { min: number; max: number } };

/**
 * F2c-1: the mock server derives its open items from the graph the way the
 * real draft endpoint does (allow-listed, unset, with choices). Tests that
 * need a specific server answer set `openOverride` on the describe scope.
 */
function serverOpenFor(g: RecipeGraph): { open: OpenItem[]; nothingToChoose: OpenItem[] } {
  const allow: Array<[string, string]> = [
    ["eye_texture", "colour"],
    ["strand_hair", "colour"],
    ["mpfb_bake", "hair_style"],
    ["mpfb_bake", "skin_tone"],
    ["mpfb_bake", "build"],
    ["mpfb_bake", "upper_mhclo"],
    ["mpfb_bake", "lower_mhclo"],
    ["mpfb_bake", "shoe_mhclo"],
    ["room_chain", "seed"],
    ["room_chain", "lightingMood"],
    ["room_chain", "finishPreset"],
  ];
  const open: OpenItem[] = [];
  const nothingToChoose: OpenItem[] = [];
  for (const node of g.nodes) {
    const targetId = node.actorId ?? (node.family === "room" ? "room" : undefined);
    if (targetId === undefined) continue;
    for (const [stepId, dest] of allow) {
      if (node.stepId !== stepId) continue;
      const p = node.params.find((candidate) => candidate.dest === dest);
      if (p === undefined) {
        nothingToChoose.push({ targetId, stepId, param: dest });
        continue;
      }
      const set = p.pick !== undefined || ((p.origin === "case" || p.origin === "override") && p.value !== null && p.value !== undefined && p.value !== "");
      if (set) continue;
      if (dest === "seed") {
        open.push({ targetId, stepId, param: dest, numeric: { min: 0, max: 999999 } });
      } else if (Array.isArray(p.choices) && p.choices.length > 0) {
        open.push({ targetId, stepId, param: dest, choices: p.choices as Array<string | number | boolean> });
      } else {
        nothingToChoose.push({ targetId, stepId, param: dest });
      }
    }
  }
  return { open, nothingToChoose };
}

describe("Check the recipe list (F2)", () => {
  let graph: RecipeGraph;
  let fetchMock: ReturnType<typeof vi.fn>;
  let draftConfigured: boolean;
  let draftRefused: boolean;
  let draftDelay: boolean;
  let openOverride: { open: OpenItem[]; nothingToChoose: OpenItem[] } | null;
  let latestRun: { runId: string; status: string; nodes: Array<{ nodeId: string; status: string; error?: string }> } | null;
  let runPosts: Array<Record<string, unknown>>;
  let liveRunStatusOverride: string | null;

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
    openOverride = null;
    latestRun = null;
    runPosts = [];
    liveRunStatusOverride = null;
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/recipe/demo/graph" && method === "GET") {
        // Arrive after the title and spinner are on screen, as on a real network.
        await new Promise((resolve) => setTimeout(resolve, 20));
        return jsonResponse(graph);
      }
      if (url === "/api/recipe/demo/run/latest" && method === "GET") {
        if (latestRun === null) return jsonResponse({ error: "unknown run" }, 404);
        return jsonResponse(latestRun);
      }
      if (url === "/api/recipe/demo/draft" && method === "GET") {
        const openItems = openOverride ?? serverOpenFor(graph);
        return jsonResponse(
          draftConfigured
            ? { configured: true, model: "test-model", open: openItems.open, nothingToChoose: openItems.nothingToChoose }
            : { configured: false, open: openItems.open, nothingToChoose: openItems.nothingToChoose },
        );
      }
      if (url === "/api/recipe/demo/draft" && method === "POST") {
        if (draftDelay) return new Promise<Response>(() => undefined);
        if (draftRefused) return jsonResponse({ error: "The AI draft did not work. You can fill in the list yourself." }, 422);
        return jsonResponse({ applied: 1, draft: null, graph });
      }
      if (url === "/api/recipe/demo/run" && method === "POST") {
        const body = JSON.parse(init?.body as string) as Record<string, unknown>;
        runPosts.push(body);
        return jsonResponse({ runId: "run-1", order: ["patient_v1__mpfb_bake", "room__ob_triage_room_v1__room_chain"] });
      }
      if (url === "/api/recipe/demo/run/run-1" && method === "GET") {
        if (liveRunStatusOverride !== null) {
          return jsonResponse({
            runId: "run-1",
            status: liveRunStatusOverride,
            nodes: [{ nodeId: "patient_v1__mpfb_bake", status: liveRunStatusOverride }],
          });
        }
        return jsonResponse({ runId: "run-1", status: "ok", nodes: [] });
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

  // The title shows with a spinner before the recipe arrives, so waiting for it is not enough.
  async function recipeLoaded() {
    await screen.findByText("Check the recipe");
    await waitFor(() => expect(screen.queryByLabelText("loading recipe")).toBeNull());
  }

  function renderPage() {
    return render(
      <MemoryRouter initialEntries={["/recipe/demo/check"]}>
        <Routes>
          <Route path="/recipe/:scenarioId/check" element={<RecipeChecklistRoute />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("shows the six plain rows with sources, pictures not built, and no technical words", async () => {
    renderPage();
    await recipeLoaded();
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

  it("G2-5c: a skipped follower reads 'Did not work: <plain reason>', never the raw stored string", async () => {
    latestRun = {
      runId: "run-skip",
      status: "failed",
      nodes: [
        { nodeId: "patient_v1__mpfb_bake", status: "failed", error: "the phenotype file is missing a value" },
        { nodeId: "patient_v1__strand_hair", status: "skipped", error: "MPFB bake did not work, so this step stopped." },
      ],
    };
    renderPage();
    await recipeLoaded();
    const hair = screen.getByLabelText("Hair");
    await waitFor(() => expect(hair.textContent).toContain("Did not work: MPFB bake did not work."));
    expect(hair.textContent).not.toContain("so this step stopped");
  });

  it("G2-5b: Build posts ONE run covering the patient bake and the room; the page only follows it", async () => {
    renderPage();
    await recipeLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Build the patient and room" }));
    await waitFor(() => expect(runPosts).toHaveLength(1));
    expect(runPosts[0]).toEqual({
      nodeIds: ["patient_v1__mpfb_bake", "room__ob_triage_room_v1__room_chain"],
    });
  });

  it("J2-7: closing the page while the run is building loses nothing — remount follows the same run with no second POST", async () => {
    liveRunStatusOverride = "running";
    const first = renderPage();
    await recipeLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Build the patient and room" }));
    await waitFor(() => expect(runPosts).toHaveLength(1));
    // The POST created the one server-side run; it is now the latest run.
    latestRun = { runId: "run-1", status: "running", nodes: [{ nodeId: "patient_v1__mpfb_bake", status: "running" }] };
    await waitFor(() => expect(screen.getByLabelText("Patient").textContent).toContain("Building"));
    const latestCallsBeforeClose = fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/run/latest")).length;

    // Close the page mid-build.
    first.unmount();

    // Reopen: the page must resume the SAME server-side run (latest),
    // show it building, then follow it to completion — never POST again.
    renderPage();
    await recipeLoaded();
    await waitFor(() => expect(screen.getByLabelText("Patient").textContent).toContain("Building"));
    const latestCallsAfterRemount = fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/run/latest")).length;
    expect(latestCallsAfterRemount).toBeGreaterThan(latestCallsBeforeClose);

    liveRunStatusOverride = "ok";
    latestRun = { runId: "run-1", status: "ok", nodes: [{ nodeId: "patient_v1__mpfb_bake", status: "ok" }] };
    // The server's refreshed graph after the run: the bake node is built.
    for (const n of graph.nodes) n.state = { ...n.state, kind: "cached" };
    // K2-6b: assert the row's FINAL text exactly — a finished run reads
    // "Built"; merely "not Building" would also pass on "Did not work".
    await waitFor(() => {
      const status = screen.getByLabelText("Patient").querySelector("[role=status]");
      expect(status?.textContent).toBe("Built");
    }, { timeout: 10_000 });
    expect(screen.getByLabelText("Patient").textContent).not.toContain("Did not work");
    expect(runPosts).toHaveLength(1);
    const posts = fetchMock.mock.calls.filter(
      ([u, init]) => String(u) === "/api/recipe/demo/run" && (((init as RequestInit | undefined)?.method ?? "GET") === "POST"),
    );
    expect(posts).toHaveLength(1);
  }, 30_000);

  it("K2-7: a built row stays Built behind a later stopped run, and says the later attempt stopped", async () => {
    // Finished build on disk (J2 page.png case): graph nodes cached, but the
    // newest persisted run is a later attempt orphaned by a server restart.
    for (const n of graph.nodes) n.state = { ...n.state, kind: "cached" };
    latestRun = {
      runId: "run-orphan",
      status: "failed",
      nodes: [
        { nodeId: "patient_v1__mpfb_bake", status: "failed", error: "The server restarted while this was building, so it stopped. Build again." },
        { nodeId: "patient_v1__strand_hair", status: "skipped", error: "Stopped because the server restarted." },
      ],
    };
    renderPage();
    await recipeLoaded();
    for (const row of ["Patient", "Hair"]) {
      await waitFor(() => {
        const status = screen.getByLabelText(row).querySelector("[role=status]");
        expect(status?.textContent).toBe("Built — a later attempt stopped");
      });
      expect(screen.getByLabelText(row).textContent).not.toContain("Did not work");
    }
  });

  it("K2-7: a run that fails before anything is built still reads Did not work", async () => {
    latestRun = {
      runId: "run-fail",
      status: "failed",
      nodes: [{ nodeId: "patient_v1__mpfb_bake", status: "failed", error: "the phenotype file is missing a value" }],
    };
    renderPage();
    await recipeLoaded();
    await waitFor(() => expect(screen.getByLabelText("Patient").textContent).toContain("Did not work: the phenotype file is missing a value"));
  });

  it("G2-3: Face picture asks for the head three-quarter still; a failed picture says so in the row", async () => {
    const eye = graph.nodes.find((n) => n.stepId === "eye_texture")!;
    eye.outputs = eye.outputs.map((o) => ({ ...o, exists: true }));
    renderPage();
    await recipeLoaded();
    const face = screen.getByLabelText("Face and skin");
    const img = face.querySelector("img");
    expect(img?.getAttribute("src")).toContain("view=head_three_quarter");
    fireEvent.error(img as HTMLImageElement);
    expect(face.textContent).toContain("Picture could not be made");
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
    await recipeLoaded();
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
    await recipeLoaded();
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
    // G1: the plain name is GARMENTS_BY_FILE's ("T-shirt").
    expect((await screen.findAllByText("T-shirt")).length).toBeGreaterThanOrEqual(2);
  });

  it("F2c-1: the button follows the server open list, not a second page rule", async () => {
    // The filled graph has nothing unset by the old page count, but the
    // server still reports one open item: the button must stay enabled.
    graph = buildGraph({ filled: true });
    openOverride = { open: [{ targetId: "patient_v1", stepId: "eye_texture", param: "colour", choices: ["brown"] }], nothingToChoose: [] };
    renderPage();
    const enabled = await screen.findByRole("button", { name: "Let AI fill in the rest" });
    expect(enabled).not.toBeDisabled();
    cleanup();
    // The default graph has unset lines by the old count, but the server
    // reports nothing open (e.g. no bake control / no choices): disabled.
    graph = buildGraph();
    openOverride = { open: [], nothingToChoose: [] };
    renderPage();
    const disabled = await screen.findByRole("button", { name: "Let AI fill in the rest" });
    expect(disabled).toBeDisabled();
    expect(screen.getByText("Everything is filled in")).toBeInTheDocument();
  });

  it("F2c-1: a line the server lists as nothing-to-choose says so instead of Not set yet, with no box", async () => {
    const eye = graph.nodes.find((n) => n.stepId === "eye_texture")!;
    const colour = eye.params.find((p) => p.dest === "colour")!;
    delete colour.pick;
    colour.origin = "default";
    colour.value = null;
    openOverride = {
      open: [],
      nothingToChoose: [
        { targetId: "patient_v1", stepId: "eye_texture", param: "colour" },
        { targetId: "patient_v1", stepId: "mpfb_bake", param: "upper_mhclo" },
      ],
    };
    renderPage();
    await recipeLoaded();
    expect(screen.getAllByText("Nothing to choose yet").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByLabelText("Edit Top")).toBeNull();
  });

  it("F2c-1: a child with no clothes in the store reads Nothing to choose yet for clothes", async () => {
    const anny = graph.nodes.find((n) => n.stepId === "anny_guide")!;
    const params = anny.params.find((p) => p.dest === "params")!;
    ((params.value as { phenotype: Record<string, unknown> }).phenotype)["age"] = 9;
    openOverride = {
      open: [{ targetId: "patient_v1", stepId: "eye_texture", param: "colour", choices: ["brown"] }],
      nothingToChoose: ["upper_mhclo", "lower_mhclo", "shoe_mhclo"].map((dest) => ({ targetId: "patient_v1", stepId: "mpfb_bake", param: dest })),
    };
    renderPage();
    await recipeLoaded();
    const clothes = screen.getByLabelText("Clothes");
    expect(clothes.textContent?.match(/Nothing to choose yet/g)).toHaveLength(3);
    expect(clothes.textContent).not.toContain("Not set yet");
  });

  it("F2c-2: room variation box shows a case-held seed, not only a pick", async () => {
    graph = buildGraph({ caseSeed: true });
    renderPage();
    const input = (await screen.findByLabelText("Edit Room variation")) as HTMLInputElement;
    expect(input.value).toBe("42");
  });

  it("room variation box stays empty while the seed is only a station default", async () => {
    graph = buildGraph({ caseSeed: true });
    for (const node of graph.nodes) {
      node.params = node.params.map((p) => (p.dest === "seed" ? { ...p, origin: "default" as const, source: { from: "param" } as RecipeParamView["source"], casePointer: undefined } : p)) as RecipeParamView[];
    }
    renderPage();
    const input = (await screen.findByLabelText("Edit Room variation")) as HTMLInputElement;
    expect(input.value).toBe("");
  });

  it("F2c-6: placeholders stay plain with two people; the long words live only in aria-labels", async () => {
    graph = buildGraph({ twoActors: true });
    renderPage();
    await screen.findByLabelText("Edit Nurse Joy (Nurse) Eye colour");
    expect(screen.getAllByText("Change eye colour").length).toBeGreaterThanOrEqual(1);
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("Change Nurse Joy");
    expect(text).not.toContain("Change Test Patient");
  });

  it("F2c-6: every garment in the choice lists has a plain label; Mj cloth shoes read Cloth shoes", async () => {
    // Golden plain-word labels, checked through the rendered Clothes rows
    // (the label helpers are unpublished; the page is the public surface).
    const golden: Record<string, string> = {
      Scrub_Pants: "Scrub trousers",
      Scrub_Shirt: "Scrub top",
      cargo_pants: "Cargo trousers",
      crudegown: "Long dress",
      crudelabcoatopen: "Lab coat",
      culturalibre_male_boots: "Boots",
      "elvs_crude_t-shirt_male": "T-shirt",
      elvs_jeans_bootcut: "Bootcut jeans",
      elvs_jeans_straight_leg: "Straight-leg jeans",
      elvs_male_trouser: "Trousers",
      hospital_gown: "Hospital gown",
      male_crude_labcoatop: "Lab coat",
      mindfront_male_trousers_1: "Trousers 1",
      mindfront_male_trousers_2: "Trousers 2",
      namuhekam_male_polo_shirt: "Polo shirt",
      punkduck_female_tight_jeans: "Tight jeans",
      punkduck_male_classic_jeans: "Classic jeans",
      "toigo_basic_tucked_t-shirt": "T-shirt",
      toigo_fisherman_sweater: "Sweater",
      toigo_flats: "Flats",
      toigo_mj_cloth_shoes: "Cloth shoes",
      toigo_wool_pants: "Wool trousers",
    };
    const tokens = new Set<string>(Object.keys(golden));
    for (const built of [buildGraph(), buildGraph({ twoActors: true })]) {
      for (const node of built.nodes) {
        for (const p of node.params) {
          if (["upper_mhclo", "lower_mhclo", "shoe_mhclo"].includes(p.dest) && Array.isArray(p.choices)) {
            for (const choice of p.choices as string[]) tokens.add(choice);
          }
        }
      }
    }
    // Whatever this checkout's cache holds right now is in the choice list too.
    const cacheRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../..", ".openclinxr-local/provider-cache/garments/sources");
    if (existsSync(cacheRoot)) {
      const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name.endsWith(".mhclo")) tokens.add(entry.name.replace(/\.mhclo$/, ""));
        }
      };
      walk(cacheRoot);
    }
    // Three garment lines per render (Top / Trousers or dress / Shoes).
    const list = [...tokens];
    for (let start = 0; start < list.length; start += 3) {
      const chunk = list.slice(start, start + 3);
      graph = buildGraph({ filled: true });
      const bake = graph.nodes.find((n) => n.stepId === "mpfb_bake")!;
      const dests = ["upper_mhclo", "lower_mhclo", "shoe_mhclo"];
      chunk.forEach((token, index) => {
        const p = bake.params.find((candidate) => candidate.dest === dests[index])!;
        p.value = token;
        p.choices = [token];
      });
      renderPage();
      await recipeLoaded();
      const clothes = screen.getByLabelText("Clothes").textContent ?? "";
      for (const token of chunk) {
        const goldenLabel = golden[token];
        if (goldenLabel !== undefined) {
          expect(clothes, token).toContain(goldenLabel);
        } else {
          expect(clothes, token).not.toContain(token);
          expect(clothes, token).not.toContain(".mhclo");
        }
      }
      cleanup();
    }
  });

  it("F2c-6: room light and decorative variant never share the same words for one choice", async () => {
    graph = buildGraph({ filled: true });
    const room = graph.nodes.find((n) => n.family === "room")!;
    for (const dest of ["lightingMood", "finishPreset"]) {
      room.params.find((p) => p.dest === dest)!.value = "clinic_day";
    }
    renderPage();
    // Shown on the line and in the box (twice each), with distinct words.
    expect((await screen.findAllByText("Bright clinic daylight")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Bright clinic finish").length).toBeGreaterThanOrEqual(1);
  });

  it("G1: the build button is present and every row waits before any build", async () => {
    renderPage();
    expect(await screen.findByRole("button", { name: "Build the patient and room" })).toBeInTheDocument();
    expect(screen.getAllByText("Waiting").length).toBeGreaterThanOrEqual(5);
  });

  it("K5: a failed hospital-gown step reads plainly on the Clothes row; the gown reads Hospital gown", async () => {
    graph.nodes.push({
      nodeId: "patient_v1__gown_fit",
      stepId: "gown_fit",
      title: "Hospital gown (library cloth, draped lying)",
      family: "actor" as const,
      actorId: "patient_v1",
      actorName: "Test Patient",
      tool: "test-tool",
      toolSha256: "test",
      runKind: "python" as const,
      params: [],
      outputs: [{ name: "glb", kind: "glb" as const, path: "{runDir}/gown.glb", resolvedPath: "/runs/gown.glb", exists: false }],
      command: [],
      state: { kind: "failed" as const, reason: "the gown tool could not sew the skirt", commandHash: "" },
    });
    renderPage();
    await recipeLoaded();
    const clothes = screen.getByLabelText("Clothes");
    await waitFor(() => expect(clothes.textContent).toContain("Did not work: the gown tool could not sew the skirt"));
  });

  it("without a model key the button says AI drafting is not set up", async () => {
    draftConfigured = false;
    renderPage();
    const button = await screen.findByRole("button", { name: "AI drafting is not set up" });
    expect(button).toBeDisabled();
  });
});
