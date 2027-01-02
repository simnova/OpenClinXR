import "@testing-library/jest-dom/vitest";
import type { EncounterSnapshot } from "@openclinxr/xr-sync-client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { FacultyReviewRoute } from "@openclinxr/ui-route-admin";

const syncStub = vi.hoisted(() => ({
  connectFn: async (): Promise<unknown> => {
    throw new Error("sync connect not stubbed");
  },
}));

vi.mock("@openclinxr/xr-sync-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@openclinxr/xr-sync-client")>();
  return { ...actual, connect: (...args: unknown[]) => syncStub.connectFn(...(args as [])) };
});

function renderConsole(rubric?: typeof RUBRIC) {
  const search = new URLSearchParams({ sync: "ws://127.0.0.1:9/faculty" });
  if (rubric !== undefined) {
    search.set("rubric", JSON.stringify(rubric));
  }
  return render(
    <MemoryRouter initialEntries={[`/faculty-review?${search}`]}>
      <FacultyReviewRoute />
    </MemoryRouter>,
  );
}

// FOLLOWUP r2: one block element per fact line (sign-off, stations, rubric,
// scored, station scores, action row, finalized, reject), faculty-readable labels
// with the machine tokens on data-* attributes, and the ack serverTs as an ISO
// string with the raw ms on data-server-ts. Each line is located by role or data
// attribute and asserted with per-element textContent equality. Station score
// lines render the SERVER items (?rubric= supplies only id->label): checked is
// ✓, unchecked is ✗, and a station with no valid score file shows "not scored".
const RUBRIC = [
  { id: "hpi-onset", label: "Asked onset", checked: true },
  { id: "pe-lungs", label: "Examined lungs", checked: true },
  { id: "plan-shared", label: "Shared the plan", checked: false },
];

// Server items in rubric order (run-7: station-1 T/F/T, station-2 T/T/F,
// station-3 T/F/T). The URL RUBRIC above claims pe-lungs checked and
// plan-shared unchecked; the server says the opposite for station 1.
function lobbySnapshot(reviewFinalized: boolean, unscored: string[] = []): EncounterSnapshot {
  const badges = [
    {
      stationId: "station-1", checkedCount: 2, items: [
        { id: "hpi-onset", checked: true },
        { id: "pe-lungs", checked: false },
        { id: "plan-shared", checked: true },
      ],
    },
    {
      stationId: "station-2", checkedCount: 2, items: [
        { id: "hpi-onset", checked: true },
        { id: "pe-lungs", checked: true },
        { id: "plan-shared", checked: false },
      ],
    },
    {
      stationId: "station-3", checkedCount: 2, items: [
        { id: "hpi-onset", checked: true },
        { id: "pe-lungs", checked: false },
        { id: "plan-shared", checked: true },
      ],
    },
  ].filter((badge) => !unscored.includes(badge.stationId));
  return {
    serverTick: 7,
    phase: "lobby",
    turnId: 0,
    turnOwner: "none",
    actors: {},
    learners: {},
    mode: "lobby",
    lobbyStations: [
      { stationId: "station-1", stationIndex: 0, turnCount: 2, notePresent: false, noteChars: 0 },
      { stationId: "station-2", stationIndex: 1, turnCount: 0, notePresent: false, noteChars: 0 },
      { stationId: "station-3", stationIndex: 2, turnCount: 0, notePresent: false, noteChars: 0 },
    ],
    lobbyScores: badges,
    reviewFinalized,
  } as EncounterSnapshot;
}

function stubHarness(
  outcome: { serverTs: number } | { rejectReason: string },
  unscored: string[] = [],
  sendIntentImpl?: (kind: string, payload: unknown) => Promise<unknown>,
): {
  sent: Array<{ kind: string; payload: unknown }>;
} {
  const sent: Array<{ kind: string; payload: unknown }> = [];
  let listener: ((snapshot: EncounterSnapshot) => void) | undefined;
  const connection = {
    sessionId: "faculty-stub",
    sendIntent: async (kind: string, payload: unknown = {}) => {
      if (sendIntentImpl) {
        return sendIntentImpl(kind, payload);
      }
      sent.push({ kind, payload });
      if ("rejectReason" in outcome) {
        return { status: "reject", seq: sent.length, reason: outcome.rejectReason, rttMs: 1 };
      }
      // The server marks the lobby finalized BEFORE the ack lands, so the
      // next snapshot already carries reviewFinalized.
      listener?.(lobbySnapshot(true, unscored));
      return { status: "ack", seq: sent.length, serverTs: outcome.serverTs, rttMs: 1 };
    },
    onState: (callback: (snapshot: EncounterSnapshot) => void) => {
      listener = callback;
      callback(lobbySnapshot(false, unscored));
      return () => {
        listener = undefined;
      };
    },
    leave: async () => undefined,
  };
  syncStub.connectFn = async () => connection;
  return { sent };
}

describe("the faculty console shows the acked finalize time", () => {
  beforeAll(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.stubGlobal("ResizeObserver", class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("never asks for or sends a faculty ticket when the address came from the link", async () => {
    const getReviewTicket = vi.fn(async () => "test");
    const connect = vi.fn(async () => { throw new Error("closed"); });
    syncStub.connectFn = connect;
    render(
      <MemoryRouter initialEntries={["/faculty-review?sync=ws://127.0.0.1:9/elsewhere"]}>
        <FacultyReviewRoute client={{ getReviewTicket, getExamRoom: async () => ({ enabled: true, wsUrl: "wss://api.example.org/exam-room" }) }} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("closed");
    expect(connect.mock.calls).toEqual([["ws://127.0.0.1:9/elsewhere", { roomOptions: { reviewLobby: true } }]]);
    expect(getReviewTicket).not.toHaveBeenCalled();
  });

  it("joins the discovered review room with a ticket provider and shows note sources", async () => {
    const getReviewTicket = vi.fn(async () => "test");
    const client = { getReviewTicket, getExamRoom: async () => ({ enabled: true, wsUrl: "wss://api.example.org/exam-room" }) };
    const state = lobbySnapshot(false);
    const sources = ["explicit", "draft", "draft-cut-short"];
    state.lobbyStations = (state.lobbyStations ?? []).map((row, i) => ({
      ...row, noteSource: sources[i] ?? "", notePresent: true, noteChars: 12,
    }));
    let push: ((value: EncounterSnapshot) => void) | undefined;
    const sendIntent = vi.fn(async (kind: string) => {
      if (kind === "select-station") push?.({
        ...state, mode: "replay", stationId: "station-3", replayDone: true,
        replayRubric: [{ id: "question", label: "Asked about onset" }, { id: "exam", label: "Examined patient" }],
      });
      if (kind === "return-to-lobby") push?.(state);
      return { status: "ack" };
    });
    const connect = vi.fn(async () => ({
      onState: (listen: (value: EncounterSnapshot) => void) => {
        push = listen;
        listen(state);
        return () => undefined;
      },
      leave: async () => undefined,
      sendIntent,
    }));
    syncStub.connectFn = connect;
    render(<MemoryRouter><FacultyReviewRoute client={client} /></MemoryRouter>);
    const notes = await screen.findByRole("list", { name: "Station notes and replay" });
    expect(connect).toHaveBeenCalledWith("wss://api.example.org/exam-room/review", {
      getTicket: getReviewTicket, roomOptions: { reviewLobby: true },
    });
    // The list is on the page before the room's first update fills it.
    await waitFor(() => expect(notes).toHaveTextContent("submitted by learner"));
    expect(notes).toHaveTextContent("auto-collected draft at time end");
    expect(notes).toHaveTextContent("cut short because the last edit exceeded the limit");
    fireEvent.click(screen.getByRole("button", { name: "Replay Station 3" }));
    expect(sendIntent).toHaveBeenCalledWith("select-station", { stationId: "station-3" });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Asked about onset" }));
    fireEvent.click(screen.getByRole("button", { name: "Save score" }));
    expect(await screen.findByText("Score saved")).toBeInTheDocument();
    expect(sendIntent).toHaveBeenCalledWith("score-station", { items: { question: true, exam: false } });
    fireEvent.click(screen.getByRole("button", { name: "Back to review lobby" }));
    expect(await screen.findByRole("list", { name: "Review stations" })).toBeInTheDocument();
    expect(sendIntent).toHaveBeenCalledWith("return-to-lobby", {});
  });

  it("lists stations with turn counts, rubric item labels, per-station scores, and one server-item line per station", async () => {
    stubHarness({ serverTs: 1800000000000 });
    renderConsole(RUBRIC);

    const list = await screen.findByRole("list", { name: "Review stations" });
    expect((await within(list).findAllByRole("listitem")).map((item) => item.textContent)).toEqual([
      "Station 1: 2 turns",
      "Station 2: 0 turns",
      "Station 3: 0 turns",
    ]);

    const signoff = document.querySelector("[data-signoff]");
    expect(signoff?.tagName).toBe("P");
    expect(signoff?.textContent).toBe("Sign-off: open");
    expect(signoff?.getAttribute("data-signoff")).toBe("signoff:open");

    const rubric = document.querySelector("[data-rubric]");
    expect(rubric?.tagName).toBe("P");
    expect(rubric?.textContent).toBe("Rubric items: Asked onset · Examined lungs · Shared the plan");
    expect(rubric?.getAttribute("data-rubric")).toBe("hpi-onset | pe-lungs | plan-shared");

    const scored = document.querySelector("[data-scored]");
    expect(scored?.tagName).toBe("P");
    expect(scored?.textContent).toBe("Scores: Station 1: 2 · Station 2: 2 · Station 3: 2");
    expect(scored?.getAttribute("data-scored")).toBe("station-1:2 | station-2:2 | station-3:2");

    const stationScores = await screen.findByRole("list", { name: "Station scores" });
    expect((await within(stationScores).findAllByRole("listitem")).map((item) => item.textContent)).toEqual([
      "Station 1: Asked onset ✓, Examined lungs ✗, Shared the plan ✓",
      "Station 2: Asked onset ✓, Examined lungs ✓, Shared the plan ✗",
      "Station 3: Asked onset ✓, Examined lungs ✗, Shared the plan ✓",
    ]);

    expect(new Set([signoff, rubric, scored, stationScores]).size).toBe(4);

    cleanup();
    // CW2: a URL param naming an id the server lacks renders no glyph for it.
    const extra = [...RUBRIC, { id: "ghost-item", label: "Ghost item", checked: true }];
    const second = stubHarness({ serverTs: 1800000000000 });
    renderConsole(extra);
    const rescored = await screen.findByRole("list", { name: "Station scores" });
    await within(rescored).findAllByRole("listitem");
    expect(rescored.textContent ?? "").not.toContain("Ghost item");
    const glyphs = [...(rescored.textContent ?? "")].filter((ch) => ch === "✓" || ch === "✗" || ch === "✕");
    expect(glyphs.length).toBe(9);
  });

  it("shows the acked serverTs after Finalize, not the client clock", async () => {
    const clickNow = 1799999400000;
    const ackTs = clickNow + 60_000;
    vi.spyOn(Date, "now").mockReturnValue(clickNow);
    const { sent } = stubHarness({ serverTs: ackTs });
    try {
      renderConsole(RUBRIC);

      expect(await screen.findByText("Scores: Station 1: 2 · Station 2: 2 · Station 3: 2")).toBeInTheDocument();
      expect(document.querySelector("[data-server-ts]")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Finalize" }));
      const finalized = await screen.findByText(`Finalized at ${new Date(ackTs).toISOString()}`);
      expect(finalized.tagName).toBe("P");
      expect(finalized.getAttribute("data-server-ts")).toBe(String(ackTs));
      expect(finalized.getAttribute("title")).toContain(String(ackTs));
      expect(screen.getByText("Sign-off: finalized")).toBeInTheDocument();
      expect(sent.map((entry) => entry.kind)).toEqual(["finalize-review"]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("shows no finalized time before the ack lands", async () => {
    stubHarness({ serverTs: 1800000000000 });
    renderConsole(RUBRIC);

    expect(await screen.findByText("Scores: Station 1: 2 · Station 2: 2 · Station 3: 2")).toBeInTheDocument();
    expect(document.querySelector("[data-server-ts]")).toBeNull();
    expect(screen.queryByText("Finalize rejected: review-finalized")).not.toBeInTheDocument();
  });

  it("shows the server item values, never the URL param flags, and not scored without a score file", async () => {
    // RED2 (card tsk_3b2b5bb28eb3a5de): the ?rubric= param says lungs checked
    // and plan unchecked, while the server items say pe-lungs false and
    // plan-shared true for station 1. The console renders the server values.
    // E2 pinned here too: station 2 has no valid score file, so no items and
    // the UI shows "Station 2: not scored".
    stubHarness({ serverTs: 1800000000000 }, ["station-2"]);
    renderConsole(RUBRIC);

    const stationScores = await screen.findByRole("list", { name: "Station scores" });
    expect((await within(stationScores).findAllByRole("listitem")).map((item) => item.textContent)).toEqual([
      "Station 1: Asked onset ✓, Examined lungs ✗, Shared the plan ✓",
      "Station 2: not scored",
      "Station 3: Asked onset ✓, Examined lungs ✗, Shared the plan ✓",
    ]);
    const text = stationScores.textContent ?? "";
    expect(text).toContain("Examined lungs ✗");
    expect(text).toContain("Shared the plan ✓");
    expect(text).not.toContain("Examined lungs ✓");
    expect(text).not.toContain("Shared the plan ✗");
  });

  it("names the reject reason and shows no finalized time on reject", async () => {
    const { sent } = stubHarness({ rejectReason: "review-finalized" });
    renderConsole(RUBRIC);

    expect(await screen.findByText("Scores: Station 1: 2 · Station 2: 2 · Station 3: 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Finalize" }));
    const rejection = await screen.findByText("Finalize rejected: review-finalized");
    expect(rejection.tagName).toBe("P");
    expect(document.querySelector("[data-server-ts]")).toBeNull();
    expect(sent.map((entry) => entry.kind)).toEqual(["finalize-review"]);
  });

  it("shows the connection error when joining the review lobby rejects", async () => {
    syncStub.connectFn = vi.fn().mockRejectedValue(new Error("socket unavailable"));
    renderConsole();

    expect(await screen.findByText("Review connection failed: socket unavailable")).toBeInTheDocument();
  });

  it("shows the finalize error when sendIntent rejects", async () => {
    stubHarness({ serverTs: 1800000000000 }, [], async () => {
      throw new Error("review write unavailable");
    });
    renderConsole();

    await screen.findByRole("list", { name: "Review stations" });
    fireEvent.click(screen.getByRole("button", { name: "Finalize" }));
    expect(await screen.findByText("Finalize failed: review write unavailable")).toBeInTheDocument();
  });
});
