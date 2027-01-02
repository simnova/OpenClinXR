import { connect, type EncounterSnapshot, type SyncConnection } from "@openclinxr/xr-sync-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEncounterServer, type EncounterServer } from "@openclinxr/xr-sync-server";

// EncounterCheckpointStore/EncounterCheckpoint stay internal to encounter-checkpoint.ts; the store
// contract is reached through the published createEncounterServer options, and the in-memory store
// below is a test-local implementation of that derived contract (same Map + structuredClone semantics).
type EncounterCheckpointStore = NonNullable<NonNullable<Parameters<typeof createEncounterServer>[0]>["checkpointStore"]>;
type EncounterCheckpoint = Parameters<EncounterCheckpointStore["save"]>[0];

class MemoryEncounterCheckpointStore implements EncounterCheckpointStore {
  private readonly checkpoints = new Map<string, EncounterCheckpoint>();

  async load(resumeKey: string): Promise<EncounterCheckpoint | null> {
    const checkpoint = this.checkpoints.get(resumeKey);
    return checkpoint === undefined ? null : structuredClone(checkpoint);
  }

  async save(checkpoint: EncounterCheckpoint): Promise<void> {
    this.checkpoints.set(checkpoint.resumeKey, structuredClone(checkpoint));
  }
}

const servers: EncounterServer[] = [];
const clients: SyncConnection[] = [];

afterEach(async () => {
  await Promise.allSettled(clients.splice(0).map((client) => client.leave()));
  await Promise.allSettled(servers.splice(0).map((server) => server.close()));
  vi.restoreAllMocks();
});

async function waitFor<T>(read: () => T | undefined, label: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("active encounter restart checkpoint", () => {
  it("rehydrates two learners, actor turn, note draft status, poses, phase clock, tick and turn id", async () => {
    const checkpointStore = new MemoryEncounterCheckpointStore();
    const timing = { doorwaySeconds: 0, encounterSeconds: 2, noteSeconds: 20, readyTimeoutSeconds: 0 };
    const first = await createEncounterServer({ port: 0, timing, checkpointStore });
    servers.push(first);
    const options = { roomOptions: { resumeKey: "station-run-restart-001" } };
    const a = await connect(first.url, options);
    const b = await connect(first.url, options);
    const learnerAId = a.sessionId;
    const learnerBId = b.sessionId;
    clients.push(a, b);
    let latestA: EncounterSnapshot | undefined;
    let latestB: EncounterSnapshot | undefined;
    a.onState((state) => { latestA = state; });
    b.onState((state) => { latestB = state; });
    await waitFor(() => latestA?.phase === "encounter" ? latestA : undefined, "encounter phase");
    const actorId = Object.keys(latestA?.actors ?? {})[0];
    if (actorId === undefined) throw new Error("missing actor");
    await a.sendIntent("select-actor", { actorId });
    await a.sendIntent("utterance-start");
    await a.sendIntent("utterance-end", { text: "When did this begin?" });
    await a.sendIntent("pose", { x: 1.25, y: 1.6, z: -0.2 });
    await b.sendIntent("pose", { x: -1.5, y: 1.7, z: 0.4 });
    await waitFor(() => latestA?.phase === "note" ? latestA : undefined, "note phase");
    await a.sendIntent("note-draft", { text: "Draft survives restart." });
    const before = await waitFor(() => latestB?.serverTick === 6 ? latestB : undefined, "pre-restart convergence");

    await first.close();
    servers.splice(servers.indexOf(first), 1);
    const second = await createEncounterServer({ port: first.port, timing, checkpointStore });
    servers.push(second);
    await Promise.all([a.reconnect(), b.reconnect()]);
    const resumedA = await waitFor(() => latestA?.serverTick === before.serverTick ? latestA : undefined, "learner A resumed state");
    const resumedB = await waitFor(() => latestB?.serverTick === before.serverTick ? latestB : undefined, "learner B resumed state");

    for (const resumed of [resumedA, resumedB]) {
      expect(resumed.serverTick).toBe(before.serverTick);
      expect(resumed.turnId).toBe(before.turnId);
      expect(resumed.turnOwner).toBe(before.turnOwner);
      expect(resumed.phase).toBe(before.phase);
      expect(resumed.phaseRemainingS).toBe(before.phaseRemainingS);
      expect(resumed.noteStatus).toBe(before.noteStatus);
      expect(resumed.noteChars).toBe(before.noteChars);
      expect(resumed.noteSource).toBe(before.noteSource);
      expect(resumed.actors).toEqual(before.actors);
      expect(resumed.learners[learnerAId]).toEqual(before.learners[learnerAId]);
      expect(resumed.learners[learnerBId]).toEqual(before.learners[learnerBId]);
    }
  }, 30_000);

  it.each([
    { name: "still marks an over-long note as cut short", last: "x".repeat(31), reason: "note-too-long", collected: { noteStatus: "submitted", noteChars: 8, noteSource: "draft-cut-short" } },
    { name: "does not bring back a note the learner deleted", last: "", reason: "invalid-note", collected: { noteStatus: "none", noteChars: 0, noteSource: "" } },
  ])("$name when the server restarts before time runs out", async ({ last, reason, collected }) => {
    const checkpointStore = new MemoryEncounterCheckpointStore();
    const timing = { doorwaySeconds: 0, encounterSeconds: 1, noteSeconds: 4, readyTimeoutSeconds: 0 };
    const first = await createEncounterServer({ port: 0, timing, noteMaxChars: 30, checkpointStore });
    servers.push(first);
    const client = await connect(first.url, { roomOptions: { resumeKey: "last-draft-restart" } });
    clients.push(client);
    let latest: EncounterSnapshot | undefined;
    client.onState((state) => { latest = state; });
    await waitFor(() => latest?.phase === "note" ? latest : undefined, "note phase");
    expect(await client.sendIntent("note-draft", { text: "It fits." })).toMatchObject({ status: "ack" });
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(await client.sendIntent("note-draft", { text: last })).toMatchObject({ status: "reject", reason });
    await first.close();
    servers.splice(servers.indexOf(first), 1);
    servers.push(await createEncounterServer({ port: first.port, timing, noteMaxChars: 30, checkpointStore }));
    await client.reconnect();
    const closed = await waitFor(() => latest?.phase === "closed" ? latest : undefined, "the station to close");
    expect(closed).toMatchObject(collected);
  }, 30_000);

  it("acks normally when the checkpoint store rejects and warns with the resume key", async () => {
    const failure = new Error("checkpoint unavailable");
    const checkpointStore: EncounterCheckpointStore = {
      async load() { return null; },
      async save() { throw failure; },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const server = await createEncounterServer({ port: 0, checkpointStore });
    servers.push(server);
    const client = await connect(server.url, { roomOptions: { resumeKey: "rejecting-store" } });
    clients.push(client);

    const result = await Promise.race([
      client.sendIntent("pose", { x: 1, y: 2, z: 3 }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("ack exceeded 1 second")), 1_000)),
    ]);

    expect(result.status).toBe("ack");
    await waitFor(() => warn.mock.calls.length > 0 ? true : undefined, "checkpoint warning");
    expect(warn).toHaveBeenCalledWith(
      'Encounter checkpoint save failed for resume key "rejecting-store"',
      failure,
    );
  });

  it("coalesces a pose burst and persists the latest pose", async () => {
    let releaseFirstSave: () => void = () => {};
    const firstSaveGate = new Promise<void>((resolve) => { releaseFirstSave = resolve; });
    const saved: EncounterCheckpoint[] = [];
    let saveCalls = 0;
    const checkpointStore: EncounterCheckpointStore = {
      async load() { return null; },
      async save(checkpoint) {
        saveCalls += 1;
        if (saveCalls === 1) await firstSaveGate;
        saved.push(structuredClone(checkpoint));
      },
    };
    const server = await createEncounterServer({ port: 0, checkpointStore });
    servers.push(server);
    const client = await connect(server.url, { roomOptions: { resumeKey: "pose-burst" } });
    const learnerId = client.sessionId;
    clients.push(client);

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, index) => client.sendIntent("pose", { x: index, y: 1.6, z: -0.2 })),
    );
    expect(results.every((result) => result.status === "ack")).toBe(true);
    releaseFirstSave();
    await server.close();
    servers.splice(servers.indexOf(server), 1);

    expect(saveCalls).toBeLessThan(10);
    expect(saved.at(-1)?.state.learners[learnerId]?.headX).toBe(49);
  });
});
