import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SyncConnection } from "@openclinxr/xr-sync-client";
import type { EncounterServer } from "@openclinxr/xr-sync-server";
import {
  affectedContext,
  type Check,
  fail,
  logMode,
  relevanceForTargets,
  runTurboBuild,
  workspacePackagesOrEmpty,
} from "../lib.js";

/** Dist only exists after the build check runs: resolve the live modules lazily. */
async function loadReplayModules(): Promise<{
  connect: typeof import("@openclinxr/xr-sync-client").connect;
  createEncounterServer: typeof import("@openclinxr/xr-sync-server").createEncounterServer;
}> {
  const [client, server] = await Promise.all([
    import("@openclinxr/xr-sync-client"),
    import("@openclinxr/xr-sync-server"),
  ]);
  return { connect: client.connect, createEncounterServer: server.createEncounterServer };
}

const TIMING = { doorwaySeconds: 1, encounterSeconds: 1, noteSeconds: 1 };
const INDEX = "exam-session.review-index.json";

type IndexEntry = { stationId: string; traceFile: string; phases: string[]; turnCount: number; turnEnds: string[] };

async function waitFor(condition: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (condition()) return;
    if (Date.now() > deadline) fail(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function recordSession(traceDir: string): Promise<{ server: EncounterServer; learnerId: string }> {
  const { connect, createEncounterServer } = await loadReplayModules();
  const server = await createEncounterServer({ traceDir, timing: TIMING, stations: ["station-1"] });
  const learner = await connect(server.url, { roomOptions: { actors: ["a1"] } });
  await waitFor(() => (JSON.parse(server.getStateJSON()) as { phase: string }).phase === "encounter", 15_000, "encounter");
  const ack = await learner.sendIntent("select-actor", { actorId: "a1" });
  if (ack.status !== "ack") fail(`select-actor not acked: ${JSON.stringify(ack)}`);
  await learner.sendIntent("utterance-start", {});
  await learner.sendIntent("utterance-end", {});
  await waitFor(() => readdirSync(traceDir).includes(INDEX), 60_000, "review index");
  const learnerId = learner.sessionId;
  await learner.leave();
  await server.close();
  return { server, learnerId };
}

function assertIndex(traceDir: string): { entry: IndexEntry; trace: Record<string, unknown> } {
  const index = JSON.parse(readFileSync(join(traceDir, INDEX), "utf8")) as {
    schema: string;
    complete: boolean;
    stations: IndexEntry[];
  };
  if (index.schema !== "openclinxr.xr-sync.exam-session-review-index.v1") fail(`index schema ${index.schema}`);
  if (index.complete !== true) fail("review index not complete");
  if (index.stations.length === 0) fail("review index is empty");
  const entry = index.stations[0] as IndexEntry;
  const trace = JSON.parse(readFileSync(join(traceDir, entry.traceFile), "utf8")) as Record<string, unknown>;
  const events = (trace["events"] ?? []) as Array<{ kind: string; phase?: string }>;
  const turns = (trace["turns"] ?? []) as Array<{ end: string }>;
  if (entry.turnCount !== turns.length) fail("index turnCount disagrees with the trace");
  if (JSON.stringify(entry.turnEnds) !== JSON.stringify(turns.map((turn) => turn.end))) fail("index turnEnds disagree");
  if (JSON.stringify(entry.phases) !== JSON.stringify(events.filter((e) => e.kind === "phase-changed").map((e) => e.phase))) {
    fail("index phases disagree with the trace");
  }
  return { entry, trace };
}

async function reviewThroughFreshConnection(traceDir: string, learnerId: string, stationId: string): Promise<void> {
  const { connect, createEncounterServer } = await loadReplayModules();
  const server = await createEncounterServer({ replayDir: traceDir, replayStepMs: 200 });
  try {
    const reviewer = await connect(server.url, { roomOptions: { replayStationId: stationId } });
    try {
      if (reviewer.sessionId === learnerId) fail("reviewer reused the learner session");
      const seen: string[] = [];
      let last: Record<string, unknown> = {};
      reviewer.onState((state) => {
        last = state as unknown as Record<string, unknown>;
        const actors = (last["actors"] ?? {}) as Record<string, { speaking?: boolean; replyId?: string; cueId?: string }>;
        for (const actor of Object.values(actors)) {
          if (actor.speaking && actor.replyId) seen.push(`${actor.replyId}/${actor.cueId}`);
        }
      });
      await waitFor(() => last["replayDone"] === true, 30_000, "replayDone");
      if (last["mode"] !== "replay" || last["stationId"] !== stationId) fail(`replay landed on ${JSON.stringify(last).slice(0, 200)}`);
      if (seen.length === 0) fail("replayed station carried no recorded turns");
      const rejected = await reviewer.sendIntent("select-actor", { actorId: "a1" });
      if (rejected.status !== "reject" || (rejected as { reason?: string }).reason !== "replay-read-only") {
        fail(`replay room is not read-only: ${JSON.stringify(rejected)}`);
      }
    } finally {
      await reviewer.leave();
    }
  } finally {
    await server.close();
  }
}

async function driveReplay(): Promise<void> {
  const traceDir = mkdtempSync(join(tmpdir(), "spine-replay-"));
  const { learnerId } = await recordSession(traceDir);
  const { entry } = assertIndex(traceDir);
  await reviewThroughFreshConnection(traceDir, learnerId, entry.stationId);
}

export const replayCheck: Check = {
  name: "replay",
  risk: "A recorded encounter cannot be replayed from its trace.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const packages = workspacePackagesOrEmpty();
      const rel =
        packages.length === 0
          ? { relevant: true, reason: "workspace graph unavailable; running" }
          : relevanceForTargets(ctx.changed, packages, ["@openclinxr/xr-sync-client", "@openclinxr/xr-sync-server"]);
      if (!rel.relevant) {
        logMode("replay", "skipped", `base=${ctx.base} changed=${ctx.changed.length} ${rel.reason}`);
        return;
      }
      logMode("replay", "affected", `base=${ctx.base} ${rel.reason}`);
      await runTurboBuild(["@openclinxr/xr-sync-client", "@openclinxr/xr-sync-server"], "replay");
    } else if (ctx.base !== undefined) {
      logMode("replay", "full", `base=${ctx.base} global change ${ctx.globalReason}`);
    } else {
      logMode("replay", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    await driveReplay();
  },
  plant: async () => {
    // Planted break (PLAN Stage 1): an empty review index must fail the joined c9+c10 read.
    const traceDir = mkdtempSync(join(tmpdir(), "spine-replay-plant-"));
    writeFileSync(
      join(traceDir, INDEX),
      JSON.stringify({
        schema: "openclinxr.xr-sync.exam-session-review-index.v1",
        complete: false,
        stationCount: 0,
        stations: [],
      }),
    );
    let caught: string | null = null;
    try {
      assertIndex(traceDir);
    } catch (error) {
      caught = error instanceof Error ? error.message : String(error);
    }
    if (caught === null) fail("empty review index was NOT caught");
    if (!/not complete|empty/.test(caught)) {
      fail(`empty review index was caught for the wrong reason (expected the not-complete/empty assertion, got: ${caught})`);
    }
    let refused = false;
    const { connect, createEncounterServer } = await loadReplayModules();
    const server = await createEncounterServer({ replayDir: traceDir, replayStepMs: 200 });
    try {
      await connect(server.url, { roomOptions: { replayStationId: "station-1" } }).then(
        (connection: SyncConnection) => void connection.leave(),
        () => {
          refused = true;
        },
      );
    } finally {
      await server.close();
    }
    if (!refused) fail("reviewer joined against an empty review index");
  },
};
