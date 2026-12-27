import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  affectedContext,
  type Check,
  fail,
  logMode,
  relevanceForTargets,
  REPO,
  runTurboBuild,
  tmpDir,
  workspacePackagesOrEmpty,
} from "../lib.js";

const HELPER = join(REPO, "tests/openclinxr/helpers/assembled-exam-harness.ts");
const FIXTURE = join(REPO, "tests/openclinxr/fixtures/assembled-exam-two-station.json");
const CANONICAL = ["encounter.started", "encounter.ended", "note.started", "note.submitted", "station.advanced"];

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("expected object in evidence");
  return value as Rec;
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
  });
}

function driveFlow(): Promise<Rec> {
  return new Promise<Rec>((resolve, reject) => {
    // Declared up front: the timeout below fires before the child exists when the
    // harness never starts, and TS 6 treats the later closure-only assignment as
    // no assignment at the check.
    let child: ReturnType<typeof spawn> | undefined;
    const failTimer = setTimeout(() => {
      child?.kill("SIGKILL");
      reject(new Error("harness client timed out after 600s"));
    }, 600_000);
    const evidenceDir = tmpDir("spine-exam-review-evidence-");
    const durableDir = join(evidenceDir, "durable");
    void freePort().then((apiPort) => {
      const proc = (child = spawn(process.execPath, ["--import", "tsx", HELPER], {
        cwd: REPO,
        env: {
          ...process.env,
          OPENCLINXR_HARNESS_REUSE_EVIDENCE_DIR: "",
          OPENCLINXR_HARNESS_MODE: "client",
          OPENCLINXR_HARNESS_API_PORT: String(apiPort),
          OPENCLINXR_HARNESS_DURABLE_DIR: durableDir,
          OPENCLINXR_HARNESS_EVIDENCE_DIR: evidenceDir,
          OPENCLINXR_HARNESS_FIXTURE_PATH: FIXTURE,
          OPENCLINXR_HARNESS_RUN_ID: `spine-${Date.now()}`,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }));
      let out = "";
      const onData = (chunk: Buffer) => {
        out += chunk.toString();
        if (out.length > 60_000) out = out.slice(-60_000);
        if (out.includes("OPENCLINXR_HARNESS_CLIENT_DONE")) {
          clearTimeout(failTimer);
          proc.kill("SIGTERM");
          try {
            resolve(JSON.parse(readFileSync(join(evidenceDir, "evidence.json"), "utf8")) as Rec);
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
      };
      proc.stdout?.on("data", onData);
      proc.stderr?.on("data", onData);
      proc.once("exit", (code) => {
        if (!out.includes("OPENCLINXR_HARNESS_CLIENT_DONE")) {
          clearTimeout(failTimer);
          reject(new Error(`harness client exited ${String(code)} before DONE\n${out.slice(-2000)}`));
        }
      });
      proc.once("error", (error) => {
        clearTimeout(failTimer);
        reject(error);
      });
    }, reject);
  });
}

/** Core spine assertion: every learner turn survives into the faculty packet. No skip path. */
function assertReview(evidence: Rec): void {
  const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as Rec;
  const examRunId = (rec(fixture["run"])["examRunId"] ?? "") as string;
  const run = rec(evidence["run"]);
  if (run["examRunId"] !== examRunId) fail(`examRunId ${String(run["examRunId"])} != fixture ${examRunId}`);
  for (const projection of ["learner", "api", "persistence", "faculty"]) {
    if (!JSON.stringify(evidence[projection]).includes(examRunId)) fail(`${projection} lost the examRunId`);
  }
  const learnerStations = rec(rec(evidence["learner"])["stations"]);
  const apiStations = rec(rec(evidence["api"])["stations"]);
  for (const key of ["1", "2"]) {
    const learnerStation = rec(learnerStations[key]);
    const apiStation = rec(apiStations[key]);
    if (JSON.stringify(learnerStation) !== JSON.stringify(apiStation)) fail(`station ${key} learner/api diverge`);
    const canonical = (learnerStation["canonicalPhaseEvents"] as Rec[]).map((event) => event["eventType"]);
    if (JSON.stringify(canonical) !== JSON.stringify(CANONICAL)) fail(`station ${key} phases ${JSON.stringify(canonical)}`);
    const turns = learnerStation["actorTurns"] as Rec[];
    if (!Array.isArray(turns) || turns.length === 0) fail(`station ${key} has no learner turns`);
  }
  const packetPost = rec(rec(evidence["api"])["facultyPacketPost"]);
  const packetGet = rec(rec(evidence["api"])["facultyPacketGet"]);
  if (JSON.stringify(packetPost) !== JSON.stringify(packetGet)) fail("faculty packet POST/GET diverge");
  if (packetPost["examEquivalenceGate"] !== false) fail("faculty packet claims exam equivalence");
  if (packetPost["claimBoundary"] !== "assembled_exam_review_packet_not_exam_equivalence") {
    fail(`faculty packet claimBoundary ${String(packetPost["claimBoundary"])}`);
  }
  // Every learner turn planId must appear verbatim in the faculty packet (drop-one-turn plant).
  const packetText = JSON.stringify(packetPost);
  for (const key of ["1", "2"]) {
    const turns = rec(learnerStations[key])["actorTurns"] as Rec[];
    for (const turn of turns) {
      const planId = rec(rec(rec(turn["response"])["actorTurnPlan"]))["planId"];
      if (typeof planId !== "string" || !packetText.includes(planId)) fail(`learner turn ${String(planId)} missing from faculty packet`);
    }
    const noteText = rec(rec(rec(learnerStations[key])["noteSubmitted"])["note"])["text"];
    if (typeof noteText !== "string" || noteText.length === 0) fail(`station ${key} note text lost`);
    if (!packetText.includes(noteText)) fail(`station ${key} note text missing from faculty packet`);
  }
  const fixtureStations = (fixture["stations"] as Rec[]).sort(
    (left, right) => Number(left["stationOrder"]) - Number(right["stationOrder"]),
  );
  for (const [index, station] of fixtureStations.entries()) {
    const expected = rec(rec(station["patientNote"]) as Rec)["text"];
    const actual = rec(rec(rec(learnerStations[String(index + 1)])["noteSubmitted"])["note"])["text"];
    if (actual !== expected) fail(`station ${index + 1} note text differs from fixture`);
  }
}

export const examReviewCheck: Check = {
  name: "exam-review",
  risk: "A learner finishes an exam and faculty cannot open the review.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const packages = workspacePackagesOrEmpty();
      const rel =
        packages.length === 0
          ? { relevant: true, reason: "workspace graph unavailable; running" }
          : relevanceForTargets(ctx.changed, packages, ["@openclinxr/api"], { extraPrefixes: ["tests/openclinxr/"] });
      if (!rel.relevant) {
        logMode("exam-review", "skipped", `base=${ctx.base} changed=${ctx.changed.length} ${rel.reason}`);
        return;
      }
      logMode("exam-review", "affected", `base=${ctx.base} ${rel.reason}`);
      // The harness imports apps/api from source; its workspace dependencies
      // resolve to dist, so build exactly those (cached) before driving it.
      await runTurboBuild(["@openclinxr/api^..."], "exam-review");
    } else if (ctx.base !== undefined) {
      logMode("exam-review", "full", `base=${ctx.base} global change ${ctx.globalReason}`);
    } else {
      logMode("exam-review", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    assertReview(await driveFlow());
  },
  plant: async () => {
    // Planted break: remove one learner turn from the faculty packet ONLY.
    // Learner and api projections stay intact, so only the
    // "missing from faculty packet" assertion may catch it.
    const evidence = await driveFlow();
    const stations = rec(rec(evidence["learner"])["stations"]);
    const turns = rec(stations["1"])["actorTurns"] as Rec[];
    if (turns.length === 0) fail("plant needs at least one learner turn");
    const planId = rec(rec(rec(turns[0])["response"])["actorTurnPlan"])["planId"];
    if (typeof planId !== "string" || planId.length === 0) fail("plant needs a turn planId");
    const scrub = (packet: unknown): unknown =>
      JSON.parse((JSON.stringify(packet) as string).split(planId).join("plant-removed-turn-plan")) as unknown;
    const api = rec(evidence["api"]);
    for (const key of ["facultyPacketPost", "facultyPacketGet"]) {
      const packet = rec(api[key]);
      if (!JSON.stringify(packet).includes(planId)) fail(`plant needs the turn planId in ${key}`);
      api[key] = scrub(packet);
    }
    if (!JSON.stringify(rec(rec(evidence["learner"])["stations"])).includes(planId)) {
      fail("plant broke the learner projection (learner must stay intact)");
    }
    if (!JSON.stringify(rec(rec(evidence["api"])["stations"])).includes(planId)) {
      fail("plant broke the api projection (api must stay intact)");
    }
    try {
      assertReview(evidence);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("missing from faculty packet")) {
        fail(`dropped faculty-packet turn was caught for the wrong reason (expected "missing from faculty packet", got: ${message})`);
      }
      return;
    }
    fail("dropped faculty-packet turn was NOT caught");
  },
};
