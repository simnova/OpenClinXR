// Run from the repo root with TSX_DISABLE_CACHE=1 TMPDIR="$PWD" node --import tsx tools/openclinxr/smoke-exam-review.ts
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connect, type EncounterSnapshot, type SyncConnection } from "@openclinxr/xr-sync-client";
import { signAuthToken } from "../../apps/api/test/test-auth-token.js";

const { PATH, HOME } = process.env;
mkdirSync(join(process.cwd(), ".ci-logs"), { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".ci-logs/exam-review-"));
const traceDir = join(dir, "traces");
const secret = randomBytes(32).toString("hex");
const note = "Private draft collected at timeout";
const faculty = "reviewing-faculty";
const connections = new Set<SyncConnection>();
let child: ChildProcess | undefined;
let base: string;
let stage = "database";

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  const force = setTimeout(() => child?.kill("SIGKILL"), 5000);
  child.kill();
  await exited;
  clearTimeout(force);
}

async function start(uri: string, exam: boolean) {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert(address && typeof address !== "string");
  await new Promise<void>(resolve => probe.close(() => resolve()));
  base = `http://127.0.0.1:${address.port}`;
  assert(!closing);
  child = spawn(process.execPath, ["--conditions=openclinxr-source", "--import", "tsx", "apps/api/src/server.ts"], {
    stdio: "ignore",
    env: {
      NODE_ENV: "test", PATH, PORT: String(address.port), TMPDIR: dir, HOME: dir, TSX_DISABLE_CACHE: "1",
      OPENCLINXR_PERSISTENCE: "mongodb", MONGODB_URI: uri, OPENCLINXR_MONGODB_DB: "test_db",
      OPENCLINXR_AUTH_SECRET: secret, OPENCLINXR_HOSTED: "1", OPENCLINXR_CORS_ALLOWED_ORIGINS: base,
      ...(exam && {
        OPENCLINXR_EXAM_ROOM: "1", OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID: "pilot",
        OPENCLINXR_EXAM_ROOM_TRACE_DIR: traceDir, OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR: join(dir, "checkpoints"),
      }),
    },
  });
  for (let i = 0; i < 300; i++) {
    assert.equal(child.exitCode, null);
    if ((await fetch(`${base}/health`).catch(() => null))?.ok) return;
    await delay(100);
  }
  assert.fail("startup timeout");
}

async function post<T = unknown>(path: string, role: "learner" | "faculty" | "admin", data: object, status = 200) {
  const subject = role === "faculty" ? faculty : `private-${role}`;
  const token = signAuthToken({ secret, identity: { subject, role, learnerId: subject } });
  const response = await fetch(base + path, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  assert.equal(response.status, status);
  return await response.json() as T;
}

async function joinRoom(review: boolean, purpose?: "review" | "learner", reviewer: "faculty" | "admin" = "faculty") {
  const url = `${base.replace("http:", "ws:")}/exam-room${review ? "/review" : ""}`;
  const ticket = purpose && (await post<{ ticket: string }>("/exam-room/tickets", purpose === "review" ? reviewer : "learner", {
    purpose, room: "encounter",
  })).ticket;
  const room = await connect(url, {
    roomOptions: review ? { reviewLobby: true, roomId: "../other", traceFile: "../outside" } : {},
    ...(ticket && { getTicket: async () => ticket }),
  });
  connections.add(room);
  let state: EncounterSnapshot | undefined;
  room.onState(snapshot => { state = snapshot; });
  async function until(matches: (value: EncounterSnapshot) => boolean) {
    for (let i = 0; i < 600; i++) {
      if (state && matches(state)) return state;
      await delay(50);
    }
    assert.fail("state timeout");
  }
  return { room, until };
}

function recording() {
  return readdirSync(traceDir).sort().map(name => ({ name, bytes: readFileSync(join(traceDir, name)) }));
}

async function exercise(uri: string) {
  stage = "assembly startup";
  await start(uri, false);
  stage = "form";
  const form = await post<{ stationRefs: {scenarioId: string}[] }>("/exam-forms", "faculty", {
    examFormId: "pilot", stationCount: 1,
    timing: { doorwaySeconds: 1, encounterSeconds: 4, noteSeconds: 2 },
  }, 201);
  await stop();
  stage = "room startup";
  await start(uri, true);
  stage = "learner join";
  const learner = await joinRoom(false, "learner");
  stage = "unfinished";
  await assert.rejects(joinRoom(true, "review"), /exam-unfinished/);
  stage = "encounter";
  const live = await learner.until(s => s.phase === "encounter");
  const { stationId, scenarioId } = live;
  assert(stationId && scenarioId && scenarioId === form.stationRefs[0]?.scenarioId);
  const actorId = "patient_robert_hayes_v1";
  const topicTag = live.topicMenu?.[0]?.tag;
  assert(topicTag);
  assert.equal((await learner.room.sendIntent("select-actor", { actorId })).status, "ack");
  assert.equal((await learner.room.sendIntent("utterance-start")).status, "ack");
  assert.equal((await learner.room.sendIntent("utterance-end", { actorId, topicTag })).status, "ack");
  const response = await learner.until(s => !!s.actors[actorId]?.caption);
  const reply = response.actors[actorId];
  assert(reply?.caption && reply.replyId);
  stage = "note";
  await learner.until(s => s.phase === "note");
  assert.equal((await learner.room.sendIntent("note-draft", { text: note })).status, "ack");
  await delay(100); // The server rate-limits drafts within 50 ms.
  const over = await learner.room.sendIntent("note-draft", { text: "x".repeat(3001) });
  assert(over.status === "reject" && over.reason === "note-too-long");
  await learner.until(s => s.phase === "closed");
  const sessionId = learner.room.sessionId;
  await learner.room.leave();
  connections.delete(learner.room);
  stage = "trace privacy";
  const before = recording();
  const trace = before.find(file => file.name.endsWith(".conversation-trace.json"))?.bytes.toString();
  const index = before.find(file => file.name === "exam-session.review-index.json")?.bytes.toString();
  assert(trace && index && trace.includes(reply.replyId) && index.includes(stationId));
  for (const privateValue of [reply.caption, note, "private-learner", sessionId]) {
    assert(!trace.includes(privateValue) && !index.includes(privateValue));
  }
  stage = "ticket restrictions";
  await post("/exam-room/tickets", "learner", { purpose: "review", room: "encounter" }, 403);
  await assert.rejects(joinRoom(true), /not signed in/);
  await assert.rejects(joinRoom(true, "learner"), /not signed in/);
  stage = "lobby";
  const reviewer = await joinRoom(true, "review");
  const lobby = await reviewer.until(s => s.mode === "lobby" && s.sessionComplete === true);
  assert.equal(lobby.lobbyStations?.length, 1);
  const station = lobby.lobbyStations?.[0];
  assert(station && station.stationId === stationId && station.turnCount === 1 && station.notePresent &&
    station.noteChars === note.length && station.noteSource === "draft-cut-short");
  assert(!JSON.stringify(lobby).includes(note));
  const { room, until } = reviewer;
  stage = "invalid station";
  const invalid = await room.sendIntent("select-station", { stationId: "../outside" });
  assert(invalid.status === "reject" && invalid.reason === "unknown-station");
  stage = "replay";
  assert.equal((await room.sendIntent("select-station", { stationId })).status, "ack");
  const spoken = await until(s => s.mode === "replay" && !!s.actors[actorId]?.caption);
  assert(spoken.actors[actorId]?.caption === reply.caption && spoken.actors[actorId]?.replyId === reply.replyId);
  const replay = await until(s => s.mode === "replay" && s.stationId === stationId && s.replayDone === true);
  assert.equal(replay.turnId, 1);
  const blocked = await room.sendIntent("utterance-start");
  assert(blocked.status === "reject" && blocked.reason === "replay-read-only");
  stage = "rubric";
  const rubric = replay.replayRubric;
  assert(rubric?.length && rubric.every(item => item.label && item.id));
  assert.deepEqual(replay.replayRubricCoverage?.map(item => item.id), rubric.map(item => item.id));
  const items = rubric.map(({ id }, i) => ({ id, checked: i === 0 }));
  const score = { items, checkedCount: 1, rubricSize: items.length, scoredBy: faculty };
  stage = "score";
  assert.equal((await room.sendIntent("score-station", {
    items: Object.fromEntries(items.map(item => [item.id, item.checked])), scoredBy: "spoof",
  })).status, "ack");
  assert.equal((await room.sendIntent("return-to-lobby")).status, "ack");
  const scored = await until(s => s.mode === "lobby" && !!s.lobbyScores?.length);
  assert.deepEqual(scored.lobbyScores, [{ stationId, checkedCount: 1, items }]);
  stage = "sign off";
  assert.equal((await room.sendIntent("finalize-review", { signedOffBy: "spoof" })).status, "ack");
  await until(s => s.reviewFinalized === true);
  stage = "score file";
  const [recordingId, ...others] = readdirSync(`${traceDir}.scores`);
  assert(recordingId && others.length === 0);
  const saved = (file: string) => JSON.parse(readFileSync(join(`${traceDir}.scores`, recordingId, file), "utf8"));
  assert.deepEqual(saved(`${stationId}.faculty-score.json`), {
    schema: "openclinxr.xr-sync.faculty-score.v1", stationId, scenarioId, ...score,
  });
  stage = "review packet";
  assert.deepEqual(saved("exam-session.review-packet.json"), {
    schema: "openclinxr.xr-sync.faculty-review-packet.v1", sessionComplete: true, stationCount: 1,
    stations: [{ stationId, stationIndex: 0, turnCount: 1, turnEnds: ["completed"], notePresent: true, noteText: note, score }],
    totalChecked: 1, totalPossible: items.length, signedOffBy: faculty,
  });
  stage = "admin reopens signed review";
  const admin = await joinRoom(true, "review", "admin");
  const signed = await admin.until(s => s.mode === "lobby" && s.reviewFinalized === true);
  assert.deepEqual(signed.lobbyScores, scored.lobbyScores);
  assert.deepEqual(signed.lobbyStations, lobby.lobbyStations);
  stage = "recording unchanged";
  assert.deepEqual(recording(), before);
}

// Keep MongoDB on loopback and use only its cached binary. The API gets a separate allowlist.
process.env = { PATH, HOME, TMPDIR: dir, MONGOMS_RUNTIME_DOWNLOAD: "false" };
const database = import("@cellix/server-mongodb-memory-mock").then(module => module.createMongoMemoryTestContext());
let closing: Promise<void> | undefined;
function cleanup() {
  closing ??= (async () => {
    try {
      await Promise.race([Promise.allSettled([...connections].map(room => room.leave())), delay(1500)]);
      await stop();
      await (await database.catch(() => null))?.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();
  return closing;
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => { void cleanup().finally(() => process.exit(1)); });
}
try {
  await exercise((await database).server.getUri());
  console.log("review-smoke passed");
} catch (error) {
  // Never print a ticket, API response, note or recording on an assertion failure.
  const frame = error instanceof Error ? error.stack?.split("\n").find(line => line.includes("at ") && line.includes("smoke-exam-review.ts")) : undefined;
  console.error("review-smoke failed during", stage, frame?.split(".ts:").pop());
  process.exitCode = 1;
} finally {
  await cleanup();
}
