import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DEV_AUTH_SECRET, signExamRoomTicket, type AuthIdentity } from "@openclinxr/auth";
import { connect, type EncounterSnapshot, type SyncConnection } from "@openclinxr/xr-sync-client";
import { afterEach, describe, expect, it } from "vitest";
import { createEncounterServer, type EncounterServer } from "@openclinxr/xr-sync-server";

/** Changes the first signature character; the last one has spare bits, so changing it can decode to the same signature. */
function tamperSignature(token: string): string {
  return token.replace(/\.([^.])([^.]*)$/u, (_whole, first: string, rest: string) => `.${first === "a" ? "b" : "a"}${rest}`);
}

// SIGN2: only signed-in people enter the shared exam room. A ticket-mode server (authSecret
// configured) verifies the exam-room ticket at matchmaking: role and learner come from the
// ticket, join options can never widen them, each ticket is used once, and rotation /
// reconnection keep working without a new sign-in. A server without a secret stays
// ticket-less on loopback only (see the host tests at the bottom).

const SECRET = "sign2-room-test-secret-0123456789abcdef";
const OTHER_SECRET = "sign2-other-test-secret-fedcba9876543210";
const REAL_SECRET = "sign2-real-host-secret-0123456789abcdef99";
const PLAIN_LINE = "You are not signed in for this exam.";

const ALICE: AuthIdentity = { subject: "alice", role: "learner", learnerId: "learner-alice" };
const BOB: AuthIdentity = { subject: "bob", role: "learner", learnerId: "learner-bob" };
const FACULTY: AuthIdentity = { subject: "faculty-1", role: "faculty", learnerId: "learner-001" };

type Purpose = "learner" | "observer" | "review";

function mint(identity: AuthIdentity, purpose: Purpose, options: { room?: string; secret?: string; now?: number } = {}): string {
  return signExamRoomTicket({
    secret: options.secret ?? SECRET,
    identity,
    purpose,
    room: options.room ?? "encounter",
    learnerId: identity.learnerId ?? identity.subject,
    ...(options.now === undefined ? {} : { now: options.now }),
  }).ticket;
}

const servers: EncounterServer[] = [];
const leavers: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  while (leavers.length > 0) await leavers.pop()?.().catch(() => undefined);
  while (servers.length > 0) await servers.pop()?.close().catch(() => undefined);
});

async function boot(options: Parameters<typeof createEncounterServer>[0] = {}): Promise<EncounterServer> {
  const server = await createEncounterServer(options);
  servers.push(server);
  return server;
}

async function joinRoom(server: EncounterServer, options: { ticket?: string; roomOptions?: Record<string, unknown> }): Promise<SyncConnection> {
  const connection = await connect(server.url, {
    roomOptions: { actors: ["a1"], ...(options.roomOptions ?? {}) },
    ...(options.ticket === undefined ? {} : { getTicket: async () => options.ticket }),
  });
  leavers.push(() => connection.leave());
  return connection;
}

async function waitFor(condition: () => boolean, label: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function state(server: EncounterServer): EncounterSnapshot & { learners: Record<string, { headX: number }> } {
  return JSON.parse(server.getStateJSON()) as EncounterSnapshot & { learners: Record<string, { headX: number }> };
}

// Minimal C9 review dir (two stations), same shape the C13 suite writes.
const ev = (kind: string, extra: Record<string, unknown> = {}) => ({ seq: null, kind, actorId: "", turnId: null, ...extra });
function writeReviewDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "xr-sync-sign2-replay-"));
  const traces = ["station-1", "station-2"].map((stationId, i) => ({
    schema: "openclinxr.xr-sync.conversation-trace.v1",
    stationId,
    events: [
      ev("phase-changed", { phase: "doorway" }), ev("phase-changed", { phase: "encounter" }),
      ev("select-actor", { seq: 1, actorId: `a${i + 1}` }), ev("utterance-start", { seq: 2 }),
      ev("utterance-end", { seq: 3, actorId: `a${i + 1}`, turnId: 1 }), ev("turn-completed", { actorId: `a${i + 1}`, turnId: 1 }),
      ev("phase-changed", { phase: "note" }), ev("phase-changed", { phase: "closed" }),
    ],
    turns: [{ turnId: 1, actorId: `a${i + 1}`, replyId: `r${i + 1}`, cueId: `cue-${i + 1}`, startSeq: 3, end: "completed", endSeq: null }],
    emotions: [{ from: "neutral", to: "reassured", trigger: "learner_acknowledgement", changed: true, turnIndex: 1 }],
  }));
  traces.forEach((t, i) => writeFileSync(join(dir, `M${i + 1}.conversation-trace.json`), JSON.stringify(t)));
  writeFileSync(join(dir, "exam-session.review-index.json"), JSON.stringify({
    schema: "openclinxr.xr-sync.exam-session-review-index.v1", complete: true, stationCount: 2,
    stations: traces.map((t, i) => ({
      stationId: t.stationId, stationIndex: i, traceFile: `M${i + 1}.conversation-trace.json`, phases: ["doorway", "encounter", "note", "closed"],
      turnCount: 1, turnEnds: ["completed"], observerPresent: false, notePresent: false, noteChars: 0, noteFile: null,
    })),
  }));
  return dir;
}

const RUBRIC = [
  { id: "hpi-onset", label: "Asked onset" },
  { id: "pe-lungs", label: "Examined lungs" },
];
const ITEMS = { "hpi-onset": true, "pe-lungs": false };

describe("SIGN2 ticket-mode live room", () => {
  it("lets a learner ticket in as that learner, and refuses no ticket with one plain line", async () => {
    const server = await boot({ authSecret: SECRET });
    const alice = await joinRoom(server, { ticket: mint(ALICE, "learner") });
    await alice.sendIntent("pose", { x: 1, y: 1.6, z: 0 });
    expect(Object.keys(state(server).learners)).toEqual(["learner-alice"]);

    let refusal = "";
    try {
      await joinRoom(server, {});
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
    }
    expect(refusal).toBe(PLAIN_LINE);
  }, 20000);

  it("refuses a ticket carrying another room's name, and honours a configured exam room name", async () => {
    const server = await boot({ authSecret: SECRET });
    await expect(joinRoom(server, { ticket: mint(ALICE, "learner", { room: "other-room" }) })).rejects.toThrow(PLAIN_LINE);

    const named = await boot({ authSecret: SECRET, examRoomName: "exam-42" });
    await expect(joinRoom(named, { ticket: mint(ALICE, "learner", { room: "encounter" }) })).rejects.toThrow(PLAIN_LINE);
    await expect(joinRoom(named, { ticket: mint(ALICE, "learner", { room: "exam-42" }) })).resolves.toBeTruthy();
  }, 20000);

  it("refuses bad-signature, wrong-secret and expired tickets with the same plain line and no ticket in the error", async () => {
    const server = await boot({ authSecret: SECRET });
    const good = mint(ALICE, "learner");
    const tampered = tamperSignature(good);
    const now = Math.floor(Date.now() / 1000);
    const cases = [
      tampered,
      mint(ALICE, "learner", { secret: OTHER_SECRET }),
      mint(ALICE, "learner", { now: now - 300 }),
    ];
    for (const ticket of cases) {
      let refusal = "";
      try {
        await joinRoom(server, { ticket });
      } catch (error) {
        refusal = error instanceof Error ? error.message : String(error);
      }
      expect(refusal).toBe(PLAIN_LINE);
      expect(refusal).not.toContain(ticket);
      expect(refusal).not.toContain(SECRET);
    }
  }, 30000);

  it("refuses a ticket used twice", async () => {
    const server = await boot({ authSecret: SECRET });
    const ticket = mint(ALICE, "learner");
    const first = await joinRoom(server, { ticket });
    await first.leave();
    await expect(joinRoom(server, { ticket })).rejects.toThrow(PLAIN_LINE);
  }, 20000);

  it("refuses a used ticket in the very second it expires", async () => {
    let nowSec = Math.floor(Date.now() / 1000);
    const server = await boot({ authSecret: SECRET, ticketNow: () => nowSec });
    const { ticket, expiresAt } = signExamRoomTicket({ secret: SECRET, identity: ALICE, purpose: "learner", room: "encounter", learnerId: ALICE.learnerId ?? "" });
    nowSec = expiresAt;
    const first = await joinRoom(server, { ticket });
    await first.leave();
    await expect(joinRoom(server, { ticket })).rejects.toThrow(PLAIN_LINE);
  }, 20000);

  it("a learner's old connection ending does not remove the seat of the new one", async () => {
    const server = await boot({ authSecret: SECRET });
    const old = await joinRoom(server, { ticket: mint(ALICE, "learner") });
    await old.sendIntent("pose", { x: 7, y: 1.6, z: 0 });
    const current = await joinRoom(server, { ticket: mint(ALICE, "learner") });
    await old.leave();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await current.sendIntent("pose", { x: 8, y: 1.6, z: 0 })).toMatchObject({ status: "ack" });
    await current.leave();
    await waitFor(() => Object.keys(state(server).learners).length === 0, "last connection removes the seat");
  }, 20000);

  it("join options never widen the ticket: learner cannot observe, review ticket cannot enter live, observer ticket cannot act as learner", async () => {
    const server = await boot({ authSecret: SECRET });
    await expect(joinRoom(server, { ticket: mint(ALICE, "learner"), roomOptions: { role: "observer" } })).rejects.toThrow(PLAIN_LINE);
    await expect(joinRoom(server, { ticket: mint(FACULTY, "observer"), roomOptions: { role: "learner" } })).rejects.toThrow(PLAIN_LINE);
    await expect(joinRoom(server, { ticket: mint(FACULTY, "review") })).rejects.toThrow(PLAIN_LINE);
    await expect(joinRoom(server, { ticket: mint(ALICE, "learner"), roomOptions: { reviewLobby: true } })).rejects.toThrow(PLAIN_LINE);
    await expect(joinRoom(server, { ticket: mint(ALICE, "learner"), roomOptions: { replayStationId: "station-1" } })).rejects.toThrow(PLAIN_LINE);

    const observer = await joinRoom(server, { ticket: mint(FACULTY, "observer") });
    await waitFor(() => state(server).observerCount === 1, "observer counted");
    expect(Object.keys(state(server).learners)).toEqual([]);
    expect(await observer.sendIntent("pose", { x: 1, y: 1, z: 1 })).toMatchObject({ status: "reject", reason: "observer-read-only" });
  }, 30000);

  it("another learner's resumeLearnerId is refused (today this join succeeds and reclaims the seat)", async () => {
    const server = await boot({ authSecret: SECRET });
    const alice = await joinRoom(server, { ticket: mint(ALICE, "learner") });
    await alice.sendIntent("pose", { x: 7, y: 1.6, z: 0 });
    await expect(
      joinRoom(server, { ticket: mint(BOB, "learner"), roomOptions: { resumeLearnerId: alice.sessionId } }),
    ).rejects.toThrow(PLAIN_LINE);
    await expect(
      joinRoom(server, { ticket: mint(BOB, "learner"), roomOptions: { resumeLearnerId: "learner-alice" } }),
    ).rejects.toThrow(PLAIN_LINE);
    expect(state(server).learners["learner-alice"]?.headX).toBe(7);
  }, 20000);

  it("moving to the next station needs no new ticket", async () => {
    const server = await boot({
      authSecret: SECRET,
      stations: ["station-1", "station-2"],
      timing: { doorwaySeconds: 0, encounterSeconds: 1, noteSeconds: 1, readyTimeoutSeconds: 0 },
    });
    let snapshots = 0;
    const ticket = mint(ALICE, "learner");
    const alice = await connect(server.url, { roomOptions: { actors: ["a1"] }, getTicket: async () => ticket });
    leavers.push(() => alice.leave());
    alice.onState(() => { snapshots += 1; });
    await waitFor(() => state(server).stationId === "station-2", "station 2", 15000);
    expect(snapshots).toBeGreaterThan(0);
    // The ticket was consumed once at the first join; the rotation seat carried the verified claims.
    await expect(joinRoom(server, { ticket })).rejects.toThrow(PLAIN_LINE);
  }, 30000);

  it("the reconnect fallback after a restart fetches a fresh ticket and resumes own progress", async () => {
    type CheckpointStore = NonNullable<NonNullable<Parameters<typeof createEncounterServer>[0]>["checkpointStore"]>;
    type Checkpoint = Parameters<CheckpointStore["save"]>[0];
    const checkpoints = new Map<string, Checkpoint>();
    const store: CheckpointStore = {
      async load(key) { const found = checkpoints.get(key); return found === undefined ? null : structuredClone(found); },
      async save(checkpoint) { checkpoints.set(checkpoint.resumeKey, structuredClone(checkpoint)); },
    };
    const first = await boot({ authSecret: SECRET, checkpointStore: store });
    let minted = 0;
    const freshTicket = () => { minted += 1; return mint(ALICE, "learner"); };
    const alice = await connect(first.url, { roomOptions: { actors: ["a1"], resumeKey: "sign2-restart" }, getTicket: async () => freshTicket() });
    leavers.push(() => alice.leave());
    await alice.sendIntent("pose", { x: 9, y: 1.6, z: 0 });
    const port = first.port;
    await first.close();
    servers.splice(servers.indexOf(first), 1);

    const second = await boot({ port, authSecret: SECRET, checkpointStore: store });
    await alice.reconnect();
    expect(minted).toBe(2);
    await waitFor(() => state(second).learners["learner-alice"]?.headX === 9, "resumed pose");
  }, 30000);

  it("reconnection within the allowance works after the ticket has expired, without a new ticket", async () => {
    let nowSec = Math.floor(Date.now() / 1000);
    const server = await boot({ authSecret: SECRET, ticketNow: () => nowSec });
    let minted = 0;
    const alice = await connect(server.url, {
      roomOptions: { actors: ["a1"] },
      getTicket: async () => { minted += 1; return mint(ALICE, "learner", { now: nowSec }); },
    });
    leavers.push(() => alice.leave());
    let latest: EncounterSnapshot | undefined;
    alice.onState((snapshot) => { latest = snapshot; });
    await alice.sendIntent("pose", { x: 3, y: 1.6, z: 0 });
    nowSec += 3600;
    await alice.leave(false);
    let reconnected = false;
    const deadline = Date.now() + 10000;
    while (!reconnected && Date.now() < deadline) {
      try {
        await alice.reconnect();
        reconnected = true;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    expect(reconnected).toBe(true);
    expect(minted).toBe(1);
    await waitFor(() => state(server).learners["learner-alice"]?.headX === 3, "preserved pose", 8000);
    await waitFor(() => latest?.learners["learner-alice"]?.headX === 3, "client preserved pose", 8000);
  }, 30000);

  it("many wrong tickets from one address are slowed down", async () => {
    const server = await boot({ authSecret: SECRET });
    const good = mint(ALICE, "learner");
    const bad = tamperSignature(good);
    const durations: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const startedAt = Date.now();
      await expect(joinRoom(server, { ticket: bad })).rejects.toThrow(PLAIN_LINE);
      durations.push(Date.now() - startedAt);
    }
    expect(durations[5] ?? 0).toBeGreaterThanOrEqual(200);
    await expect(joinRoom(server, { ticket: mint(ALICE, "learner") })).resolves.toBeTruthy();
  }, 40000);
});

describe("SIGN2 ticket-mode replay, lobby and scoring", () => {
  async function bootReplay(options: Record<string, unknown> = {}): Promise<EncounterServer> {
    return boot({ replayDir: writeReviewDir(), replayStepMs: 50, authSecret: SECRET, ...options });
  }

  it("only a review ticket opens replay or the lobby; learner and observer tickets are refused", async () => {
    const server = await bootReplay();
    await expect(joinRoom(server, { ticket: mint(ALICE, "learner"), roomOptions: { replayStationId: "station-1" } })).rejects.toThrow(PLAIN_LINE);
    await expect(joinRoom(server, { ticket: mint(FACULTY, "observer"), roomOptions: { replayStationId: "station-1" } })).rejects.toThrow(PLAIN_LINE);
    await expect(joinRoom(server, { ticket: mint(ALICE, "learner"), roomOptions: { reviewLobby: true } })).rejects.toThrow(PLAIN_LINE);

    const reviewer = await joinRoom(server, { ticket: mint(FACULTY, "review"), roomOptions: { reviewLobby: true } });
    let latest: EncounterSnapshot | undefined;
    reviewer.onState((snapshot) => { latest = snapshot; });
    await waitFor(() => latest?.mode === "lobby", "lobby mode");
  }, 30000);

  it("score and sign-off store the ticket subject, never a client-supplied name", async () => {
    const replayDir = writeReviewDir();
    const scoreDir = mkdtempSync(join(tmpdir(), "xr-sync-sign2-score-"));
    const server = await boot({ replayDir, scoreDir, reviewRubric: RUBRIC, replayStepMs: 50, authSecret: SECRET });
    const reviewer = await joinRoom(server, { ticket: mint(FACULTY, "review"), roomOptions: { reviewLobby: true } });
    let latest: EncounterSnapshot | undefined;
    reviewer.onState((snapshot) => { latest = snapshot; });
    await waitFor(() => latest?.mode === "lobby", "lobby");

    for (const stationId of ["station-1", "station-2"]) {
      expect(await reviewer.sendIntent("select-station", { stationId })).toMatchObject({ status: "ack" });
      await waitFor(() => latest?.mode === "replay" && latest.stationId === stationId, `${stationId} replay`);
      const scored = await reviewer.sendIntent("score-station", { items: ITEMS, scoredBy: "mallory" });
      expect(scored).toMatchObject({ status: "ack" });
      expect(await reviewer.sendIntent("return-to-lobby", {})).toMatchObject({ status: "ack" });
      await waitFor(() => latest?.mode === "lobby", "back in lobby");
    }
    const firstScore = JSON.parse(readFileSync(join(scoreDir, "station-1.faculty-score.json"), "utf8")) as Record<string, unknown>;
    expect(firstScore["scoredBy"]).toBe("faculty-1");

    expect(await reviewer.sendIntent("finalize-review", {})).toMatchObject({ status: "ack" });
    const packet = JSON.parse(readFileSync(join(scoreDir, "exam-session.review-packet.json"), "utf8")) as {
      signedOffBy?: string;
      stations: Array<{ score: { scoredBy?: string } }>;
    };
    expect(packet.signedOffBy).toBe("faculty-1");
    expect(packet.stations.map((row) => row.score.scoredBy)).toEqual(["faculty-1", "faculty-1"]);
  }, 60000);
});

describe("SIGN2 host and secret gate", () => {
  const savedSecret = process.env["OPENCLINXR_AUTH_SECRET"];
  afterEach(() => {
    if (savedSecret === undefined) delete process.env["OPENCLINXR_AUTH_SECRET"];
    else process.env["OPENCLINXR_AUTH_SECRET"] = savedSecret;
  });

  it("a non-loopback host without a real secret refuses to start", async () => {
    delete process.env["OPENCLINXR_AUTH_SECRET"];
    await expect(createEncounterServer({ host: "0.0.0.0" })).rejects.toThrow(/OPENCLINXR_AUTH_SECRET/u);
    await expect(createEncounterServer({ host: "0.0.0.0", authSecret: DEFAULT_DEV_AUTH_SECRET })).rejects.toThrow(/OPENCLINXR_AUTH_SECRET/u);
    await expect(createEncounterServer({ host: "0.0.0.0", authSecret: "short" })).rejects.toThrow(/OPENCLINXR_AUTH_SECRET/u);
  }, 20000);

  it("a non-loopback host with a real secret starts and still requires tickets", async () => {
    delete process.env["OPENCLINXR_AUTH_SECRET"];
    const server = await boot({ host: "0.0.0.0", authSecret: REAL_SECRET });
    expect(server.url).toBe(`ws://127.0.0.1:${server.port}`);
    const ticket = signExamRoomTicket({ secret: REAL_SECRET, identity: ALICE, purpose: "learner", room: "encounter", learnerId: "learner-alice" }).ticket;
    await expect(joinRoom(server, {})).rejects.toThrow(PLAIN_LINE);
    await expect(joinRoom(server, { ticket })).resolves.toBeTruthy();
  }, 20000);

  it("OPENCLINXR_AUTH_SECRET from the environment counts as the real secret", async () => {
    process.env["OPENCLINXR_AUTH_SECRET"] = REAL_SECRET;
    const server = await boot({ host: "0.0.0.0" });
    expect(server.port).toBeGreaterThan(0);
  }, 20000);

  it("loopback without a secret keeps working without tickets", async () => {
    delete process.env["OPENCLINXR_AUTH_SECRET"];
    const server = await boot();
    expect(server.url).toBe(`ws://127.0.0.1:${server.port}`);
    const alice = await joinRoom(server, {});
    expect(await alice.sendIntent("pose", { x: 1, y: 1.6, z: 0 })).toMatchObject({ status: "ack" });
  }, 20000);

  it("SIGN3: the newest sign-in keeps the seat; the older page is told once and does not reconnect by itself", async () => {
    const server = await boot({ authSecret: SECRET });
    const firstStates: string[] = [];
    const first = await joinRoom(server, { ticket: mint(ALICE, "learner") });
    first.onConnectionState?.((entry) => firstStates.push(entry));
    await expect(first.sendIntent("pose", { x: 1, y: 1.6, z: 0 })).resolves.toMatchObject({ status: "ack" });

    const second = await joinRoom(server, { ticket: mint(ALICE, "learner") });
    await waitFor(() => firstStates.includes("signed-in-elsewhere"), "first page told it was replaced");

    await expect(second.sendIntent("pose", { x: 2, y: 1.6, z: 0 })).resolves.toMatchObject({ status: "ack" });
    expect(Object.keys(state(server).learners)).toEqual(["learner-alice"]);

    await expect(first.sendIntent("pose", { x: 3, y: 1.6, z: 0 })).rejects.toThrow();
    await expect(first.reconnect()).rejects.toThrow("You are signed in on another device.");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(firstStates.filter((entry) => entry === "signed-in-elsewhere")).toHaveLength(1);
    expect(firstStates).not.toContain("reconnecting");
    expect(firstStates).not.toContain("connected");

    await expect(second.sendIntent("pose", { x: 4, y: 1.6, z: 0 })).resolves.toMatchObject({ status: "ack" });
  }, 20000);
});
