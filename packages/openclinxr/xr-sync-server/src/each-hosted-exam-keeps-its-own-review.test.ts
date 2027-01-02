import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signExamRoomTicket } from "@openclinxr/auth";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { connect, type EncounterSnapshot, type SyncConnection } from "@openclinxr/xr-sync-client";
import { createEncounterServer, type EncounterServer } from "@openclinxr/xr-sync-server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The API's exam room also hosts the faculty review of the recording in its trace folder. A later
// exam can replace that recording, and must never show, change or be locked by an earlier review.

const SECRET = "hosted-review-test-secret-0123456789abcdef";
const STATION = "station-1";
const RUBRIC = [{ id: "history", label: "Asked about onset" }];
const PACKET = "exam-session.review-packet.json";

const servers: EncounterServer[] = [];
const hosts: HttpServer[] = [];
const reviews: SyncConnection[] = [];
const folders: string[] = [];
afterEach(async () => {
  await Promise.allSettled(reviews.splice(0).map((review) => review.leave()));
  await Promise.allSettled(servers.splice(0).map((server) => server.close()));
  await Promise.allSettled(hosts.splice(0).map((host) => new Promise((resolve) => host.close(resolve))));
  for (const folder of folders.splice(0)) for (const path of [folder, `${folder}.scores`]) rmSync(path, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function traceFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "xr-sync-hosted-review-"));
  folders.push(folder);
  return folder;
}

/** Writes one finished single-station exam, as the live room leaves it: files named after its own room id. */
function record(folder: string, roomId: string, note: string, traceFile = `${roomId}.conversation-trace.json`): void {
  const event = (kind: string, extra: object = {}) => ({ seq: null, kind, actorId: "", turnId: null, ...extra });
  const phases = ["doorway", "encounter", "note", "closed"];
  writeFileSync(join(folder, `${roomId}.conversation-trace.json`), JSON.stringify({
    schema: "openclinxr.xr-sync.conversation-trace.v1",
    stationId: STATION,
    events: [
      ...phases.slice(0, 3).map((phase) => event("phase-changed", { phase })),
      event("note-submitted", { seq: 1, chars: note.length }),
      event("phase-changed", { phase: "closed" }),
    ],
    turns: [],
    emotions: [],
  }));
  writeFileSync(join(folder, `${roomId}.patient-note.json`), JSON.stringify({
    schema: "openclinxr.xr-sync.patient-note.v1", stationId: STATION, text: note, chars: note.length,
  }));
  writeFileSync(join(folder, "exam-session.review-index.json"), JSON.stringify({
    schema: "openclinxr.xr-sync.exam-session-review-index.v1", complete: true, stationCount: 1,
    stations: [{
      stationId: STATION, stationIndex: 0, traceFile, phases, turnCount: 0, turnEnds: [], observerPresent: false,
      notePresent: true, noteChars: note.length, noteFile: `${roomId}.patient-note.json`,
    }],
  }));
}

async function hostExamRoom(traceDir: string, options: Record<string, unknown> = { reviewRubric: RUBRIC }): Promise<EncounterServer> {
  const host = createServer();
  hosts.push(host);
  await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
  expect((host.address() as AddressInfo).port).toBeGreaterThan(0);
  const server = await createEncounterServer({
    httpServer: host, pathPrefix: "/exam-room", authSecret: SECRET, hosted: true, traceDir, replayStepMs: 20, ...options,
  });
  servers.push(server);
  return server;
}

async function openReview(server: EncounterServer) {
  const ticket = signExamRoomTicket({
    secret: SECRET, identity: { subject: "faculty-1", role: "faculty" }, purpose: "review", room: "encounter", learnerId: "faculty-1",
  }).ticket;
  const room = await connect(`${server.url}/review`, { roomOptions: { reviewLobby: true }, getTicket: async () => ticket });
  reviews.push(room);
  let latest: EncounterSnapshot | undefined;
  room.onState((snapshot) => {
    latest = snapshot;
  });
  const until = async (matches: (snapshot: EncounterSnapshot) => boolean): Promise<EncounterSnapshot> => {
    await expect.poll(() => latest !== undefined && matches(latest), { timeout: 10_000 }).toBe(true);
    return latest as EncounterSnapshot;
  };
  return { room, until, lobby: () => until((snapshot) => snapshot.mode === "lobby" && snapshot.lobbyStations?.length === 1) };
}

type Review = Awaited<ReturnType<typeof openReview>>;

async function scoreAndSignOff({ room, until, lobby }: Review): Promise<void> {
  await lobby();
  expect(await room.sendIntent("select-station", { stationId: STATION })).toMatchObject({ status: "ack" });
  await until((snapshot) => snapshot.mode === "replay" && snapshot.replayDone === true);
  expect(await room.sendIntent("score-station", { items: { history: true } })).toMatchObject({ status: "ack" });
  expect(await room.sendIntent("return-to-lobby", {})).toMatchObject({ status: "ack" });
  await until((snapshot) => snapshot.mode === "lobby" && snapshot.lobbyScores?.length === 1);
  expect(await room.sendIntent("finalize-review", {})).toMatchObject({ status: "ack" });
}

function signedNotes(folder: string): string[] {
  return readdirSync(`${folder}.scores`)
    .map((recording) => JSON.parse(readFileSync(join(`${folder}.scores`, recording, PACKET), "utf8")) as { stations: { noteText: string }[] })
    .flatMap((packet) => packet.stations.map((station) => station.noteText))
    .sort((a, b) => a.localeCompare(b));
}

describe("the review of a hosted exam", () => {
  it("starts unscored for the next exam, and can be signed off beside the earlier one", async () => {
    const folder = traceFolder();
    record(folder, "roomA", "First learner's note");
    const first = await hostExamRoom(folder);
    await scoreAndSignOff(await openReview(first));
    expect((await (await openReview(first)).lobby()).reviewFinalized).toBe(true);

    record(folder, "roomB", "Second learner's longer note");
    const next = await openReview(first);
    const lobby = await next.lobby();
    expect(lobby.lobbyStations?.[0]?.noteChars).toBe("Second learner's longer note".length);
    expect([lobby.lobbyScores, lobby.reviewFinalized]).toEqual([[], false]);
    await scoreAndSignOff(next);
    expect(signedNotes(folder)).toEqual(["First learner's note", "Second learner's longer note"]);
  }, 40_000);

  it("stays on the exam it was opened for when a newer one finishes", async () => {
    const folder = traceFolder();
    record(folder, "roomA", "First learner's note");
    const server = await hostExamRoom(folder);
    const open = await openReview(server);
    await open.lobby();
    record(folder, "roomB", "Second learner's longer note");
    await scoreAndSignOff(open);
    expect(signedNotes(folder)).toEqual(["First learner's note"]);
    const lobby = await (await openReview(server)).lobby();
    expect([lobby.lobbyScores, lobby.reviewFinalized]).toEqual([[], false]);
  }, 40_000);

  it("keeps its sign-off after a restart", async () => {
    const folder = traceFolder();
    record(folder, "roomA", "First learner's note");
    const before = await hostExamRoom(folder);
    await scoreAndSignOff(await openReview(before));
    const after = await hostExamRoom(folder);
    expect((await (await openReview(after)).lobby()).reviewFinalized).toBe(true);
  }, 40_000);

  it("refuses a recording that names a file outside its folder", async () => {
    const folder = traceFolder();
    record(folder, "roomA", "First learner's note", "../outside.conversation-trace.json");
    await expect(openReview(await hostExamRoom(folder))).rejects.toThrow(/replay-bad-index/);
  }, 20_000);

  it.each([
    ["an empty rubric", [{ ...edChestPainScenario, reviewRubric: [] }]],
    ["the same case twice", [edChestPainScenario, edChestPainScenario]],
  ])("does not keep learners out of an exam with %s", async (_name, scenarios) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const examBlueprint = {
      blueprintId: "bp-hosted-review", title: "Hosted review",
      stationSlots: scenarios.map((_, index) => index + 1).map((order) => ({
        slotId: `slot-${order}`, order, label: `Station ${order}`, requiredEnvironmentIds: [], requiredTraceTags: [],
      })),
      timing: { doorwaySeconds: 1, encounterSeconds: 1, noteSeconds: 1, breakAfterStationOrders: [] },
      requiredTraceTags: [], requiredSafetyCriticalTraceTags: [],
    };
    const server = await hostExamRoom(traceFolder(), { examBlueprint, scenarios });
    expect(server.url).toContain("/exam-room");
    expect(warn.mock.calls.flat().join("\n").includes("faculty cannot score one case")).toBe(scenarios.length === 1);
  }, 20_000);
});
