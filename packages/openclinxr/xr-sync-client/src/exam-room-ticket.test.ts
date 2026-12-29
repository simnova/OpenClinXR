import { describe, expect, it } from "vitest";
import { type ConnectOptions, type EncounterSyncEvidence, startEncounterSyncFromUrl } from "@openclinxr/xr-sync-client/headset";

// SIGN2: the shell fetches a fresh ticket through its provider before joining.
// Purpose follows the room kind (learner live, review for replay/lobby) and
// the room name defaults to the shared encounter name every station room
// carries, so a station move needs no new ticket. A refusal surfaces as the
// one plain line, with no stack. The fake connectFn captures the options the
// real connect() would use; calling the captured getTicket drives the provider.

const PLAIN_LINE = "You are not signed in for this exam.";

type TicketRequest = { purpose: "learner" | "review"; room: string };

function fakeConnection() {
  return {
    sessionId: "s1",
    sendIntent: async () => ({ status: "ack" as const, seq: 1, serverTs: 1, rttMs: 1 }),
    onState: () => () => undefined,
    sendReady: () => undefined,
    leave: async () => undefined,
    reconnect: async () => undefined,
  } as never;
}

async function joinWith(search: string, extra: Record<string, unknown> = {}) {
  const connected: Array<{ url: string; options: ConnectOptions }> = [];
  const published: EncounterSyncEvidence[] = [];
  const ticketRequests: TicketRequest[] = [];
  const handle = await startEncounterSyncFromUrl({
    search,
    actorIds: () => ["p"],
    register: () => undefined,
    play: () => undefined,
    publish: (evidence: EncounterSyncEvidence) => { published.push(evidence); },
    nowMs: () => 1,
    getExamRoomTicket: async (request: TicketRequest) => {
      ticketRequests.push(request);
      return "fresh-ticket";
    },
    connectFn: async (url: string, options?: ConnectOptions) => {
      connected.push({ url, options: options ?? {} });
      return fakeConnection();
    },
    ...extra,
  } as never);
  return { handle, connected, published, ticketRequests };
}

describe("SIGN2 shell exam-room ticket", () => {
  it("a live join hands the client a getTicket that asks for a learner ticket for the encounter room", async () => {
    const { connected, ticketRequests } = await joinWith("?encounterSync=ws://127.0.0.1:9");
    expect(connected).toHaveLength(1);
    const getTicket = connected[0]?.options.getTicket;
    expect(typeof getTicket).toBe("function");
    expect(await getTicket?.()).toBe("fresh-ticket");
    expect(ticketRequests).toEqual([{ purpose: "learner", room: "encounter" }]);
  });

  it("asks for a review ticket for replay and lobby joins, honouring a configured room name", async () => {
    const replay = await joinWith("?encounterSync=ws://127.0.0.1:9&encounterReplayStation=station-1", { examRoomName: "exam-42" });
    expect(await replay.connected[0]?.options.getTicket?.()).toBe("fresh-ticket");
    expect(replay.ticketRequests).toEqual([{ purpose: "review", room: "exam-42" }]);

    const lobby = await joinWith("?encounterSync=ws://127.0.0.1:9&encounterReviewLobby=1");
    expect(await lobby.connected[0]?.options.getTicket?.()).toBe("fresh-ticket");
    expect(lobby.ticketRequests).toEqual([{ purpose: "review", room: "encounter" }]);
  });

  it("without a provider no getTicket is passed (ticket-less loopback joins unchanged)", async () => {
    const { connected } = await joinWith("?encounterSync=ws://127.0.0.1:9", { getExamRoomTicket: undefined });
    expect(connected[0]?.options.getTicket).toBeUndefined();
  });

  it("a refused ticket publishes one plain line as the evidence error", async () => {
    const published: EncounterSyncEvidence[] = [];
    const handle = await startEncounterSyncFromUrl({
      search: "?encounterSync=ws://127.0.0.1:9",
      actorIds: () => ["p"],
      register: () => undefined,
      play: () => undefined,
      publish: (evidence: EncounterSyncEvidence) => { published.push(evidence); },
      nowMs: () => 1,
      connectFn: async () => { throw new Error(PLAIN_LINE); },
    } as never);
    expect(handle).toBeNull();
    expect(published.at(-1)?.state).toBe("failed");
    expect(published.at(-1)?.error).toBe(PLAIN_LINE);
  });
});
