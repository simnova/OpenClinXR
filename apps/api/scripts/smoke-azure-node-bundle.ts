import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, createHmac } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, type EncounterSnapshot } from "@openclinxr/xr-sync-client";

// HOST1 smoke for the Azure App Service bundle (deploy-node): spawn the
// built folder exactly as hosted (`node dist/server.js`) on 127.0.0.1 with a
// generated secret, then prove: /health open, API refuses token-less calls,
// a room join without a ticket is refused, a join with a ticket gets the
// first state, and SIGTERM ends the process cleanly. Secrets, tokens and
// tickets are never printed, including in failure messages.

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundleEntry = path.join(appDir, "deploy-node/dist/server.js");
const secret = randomBytes(32).toString("hex");
const checkpointDir = await mkdtemp(path.join(tmpdir(), "openclinxr-host1-smoke-"));

function mintAdminToken(): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ sub: "host1_smoke_learner", role: "learner", learnerId: "host1_smoke_learner", iat: now, exp: now + 3600 }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = createHmac("sha256", secret).update(signingInput, "utf8").digest("base64url");
  return `${signingInput}.${signature}`;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
  const address = probe.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function fail(message: string): never {
  throw new Error(`Azure App Service bundle smoke: ${message}`);
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
let child: ChildProcess | null = null;
let childOutput = "";

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child?.exitCode !== null && child?.exitCode !== undefined) {
      fail(`server exited early with code ${child.exitCode}: ${childOutput.slice(-800)}`);
    }
    try {
      const response = await fetch(`${base}/health`);
      if (response.status === 200) {
        return;
      }
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  fail(`server did not answer /health within timeout: ${childOutput.slice(-800)}`);
}

try {
  child = spawn(process.execPath, [bundleEntry], {
    cwd: appDir,
    env: {
      ...process.env,
      PORT: String(port),
      OPENCLINXR_HOSTED: "1",
      OPENCLINXR_AUTH_SECRET: secret,
      OPENCLINXR_CORS_ALLOWED_ORIGINS: "https://admin.example.com",
      OPENCLINXR_EXAM_ROOM: "1",
      OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR: checkpointDir,
      NODE_ENV: "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => { childOutput += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { childOutput += chunk.toString(); });

  await waitForHealth();

  const health = await fetch(`${base}/health`);
  if (health.status !== 200) {
    fail(`/health without a token expected 200, got ${health.status}`);
  }

  const refusedApi = await fetch(`${base}/providers/health`);
  if (refusedApi.status !== 401) {
    fail(`API without a token expected 401, got ${refusedApi.status}`);
  }

  const refusedJoin = await fetch(`${base}/exam-room/matchmake/joinOrCreate/encounter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const refusedJoinText = await refusedJoin.text();
  if (refusedJoin.status === 200 || !refusedJoinText.includes("You are not signed in for this exam.")) {
    fail(`room join without a ticket expected the plain refusal, got status ${refusedJoin.status}`);
  }

  const ticketResponse = await fetch(`${base}/exam-room/tickets`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${mintAdminToken()}` },
    body: JSON.stringify({ purpose: "learner", room: "encounter" }),
  });
  if (ticketResponse.status !== 200) {
    fail(`ticket issue expected 200, got ${ticketResponse.status}`);
  }
  const ticketBody = await ticketResponse.json() as { ticket?: string };
  if (typeof ticketBody.ticket !== "string" || ticketBody.ticket.length === 0) {
    fail("ticket issue returned no ticket");
  }
  const ticket = ticketBody.ticket;

  const connection = await connect(`ws://127.0.0.1:${port}/exam-room`, {
    roomOptions: { actors: ["a1"] },
    getTicket: async () => ticket,
  });
  let firstState: EncounterSnapshot | undefined;
  connection.onState((snapshot) => { firstState = snapshot; });
  const deadline = Date.now() + 10000;
  while (firstState === undefined && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (firstState === undefined) {
    fail("room join with a ticket produced no first state");
  }
  if (!Object.keys(firstState.learners).includes("host1_smoke_learner")) {
    fail("first state does not seat the ticket learner");
  }
  await connection.leave().catch(() => undefined);

  child.kill("SIGTERM");
  const started = Date.now();
  const exitCode = await new Promise<number | null>((resolve) => {
    child?.once("exit", (code) => resolve(code));
    setTimeout(() => resolve(null), 15000).unref();
  });
  if (exitCode === null) {
    fail("SIGTERM did not end the server within 15 seconds");
  }
  if (exitCode !== 0) {
    fail(`SIGTERM exit expected 0, got ${exitCode}`);
  }
  if (Date.now() - started > 15000) {
    fail("SIGTERM took too long");
  }
  child = null;
  console.log("Azure App Service bundle smoke passed");
} finally {
  if (child !== null && child.exitCode === null) {
    child.kill("SIGKILL");
  }
}
