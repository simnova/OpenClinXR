import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, createHmac } from "node:crypto";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMongoMemoryTestContext } from "@cellix/server-mongodb-memory-mock";
import { connect, type EncounterSnapshot } from "@openclinxr/xr-sync-client";

// HOST1B smoke for the Azure App Service bundle (deploy-node): copy the
// built folder to a new folder outside the repo (os.tmpdir), then start it
// there (`node dist/server.js`, that folder as working directory, a clean
// environment holding only PATH, HOME and the settings below). First run
// (hosted, in-memory storage): /health open, API refuses token-less calls,
// the hosted memory warning is printed once, a room join without a ticket
// is refused, a join with a ticket gets the first state, SIGTERM ends the
// process cleanly. Second part (hosted, MongoDB persistence against the
// in-memory MongoDB the integration tests use): make an exam code as
// faculty, stop the server with SIGTERM, start again on the same database
// and sign in with that code. Secrets, tokens, tickets and exam codes are
// never printed, including in failure messages. The copy is removed after.
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deployDir = path.join(appDir, "deploy-node");
const secret = randomBytes(32).toString("hex");
const copyDir = await mkdtemp(path.join(tmpdir(), "openclinxr-host1b-smoke-"));
const checkpointDir = path.join(copyDir, "checkpoints");
await cp(deployDir, copyDir, { recursive: true });
await mkdir(checkpointDir, { recursive: true });

const MEMORY_WARNING = "exam codes and records are lost when the server stops";
let mongoContext: Awaited<ReturnType<typeof createMongoMemoryTestContext>> | null = null;
let child: ChildProcess | null = null;
let childOutput = "";

function mintToken(identity: { sub: string; role: string; learnerId?: string }): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ ...identity, iat: now, exp: now + 3600 }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = createHmac("sha256", secret).update(signingInput, "utf8").digest("base64url");
  return `${signingInput}.${signature}`;
}

function fail(message: string): never {
  throw new Error(`Azure App Service bundle smoke: ${message}`);
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
  const address = probe.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function currentChild(): ChildProcess | null {
  return child;
}

function cleanEnv(extra: Record<string, string>): Record<string, string> {
  return {
    PATH: process.env["PATH"] ?? "",
    HOME: process.env["HOME"] ?? "",
    ...extra,
  };
}

async function waitForHealth(base: string): Promise<void> {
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

async function startServer(extraEnv: Record<string, string>): Promise<string> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  childOutput = "";
  child = spawn(process.execPath, ["dist/server.js"], {
    cwd: copyDir,
    env: cleanEnv({
      PORT: String(port),
      OPENCLINXR_HOSTED: "1",
      OPENCLINXR_AUTH_SECRET: secret,
      OPENCLINXR_CORS_ALLOWED_ORIGINS: "https://admin.example.com",
      OPENCLINXR_EXAM_ROOM: "1",
      OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR: checkpointDir,
      NODE_ENV: "production",
      ...extraEnv,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => { childOutput += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { childOutput += chunk.toString(); });
  await waitForHealth(base);
  return base;
}

async function stopWithSigterm(): Promise<void> {
  const running = child;
  if (running === null) {
    fail("server was not started");
  }
  running.kill("SIGTERM");
  const exitCode = await new Promise<number | null>((resolve) => {
    running.once("exit", (code) => resolve(code));
    setTimeout(() => resolve(null), 15000).unref();
  });
  if (child === running) {
    child = null;
  }
  if (exitCode === null) {
    fail("SIGTERM did not end the server within 15 seconds");
  }
  if (exitCode !== 0) {
    fail(`SIGTERM exit expected 0, got ${exitCode}`);
  }
}

try {
  const base = await startServer({});
  const health = await fetch(`${base}/health`);
  if (health.status !== 200) {
    fail(`/health without a token expected 200, got ${health.status}`);
  }
  const refusedOrigin = await fetch(`${base}/health`, { headers: { origin: "https://elsewhere.example.com" } });
  if (refusedOrigin.headers.get("vary") !== "Origin" || refusedOrigin.headers.get("access-control-allow-origin") !== null) {
    fail("hosted /health with an unlisted origin must send vary: Origin and no allow-origin");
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
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${mintToken({ sub: "host1_smoke_learner", role: "learner", learnerId: "host1_smoke_learner" })}`,
    },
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

  const ticketPort = new URL(base).port;
  const connection = await connect(`ws://127.0.0.1:${ticketPort}/exam-room`, {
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

  await stopWithSigterm();
  if (childOutput.split(MEMORY_WARNING).length - 1 !== 1) {
    fail("hosted in-memory start must print the lost-on-stop warning exactly once");
  }

  mongoContext = await createMongoMemoryTestContext();
  const mongoEnv = {
    OPENCLINXR_PERSISTENCE: "mongodb",
    MONGODB_URI: mongoContext.server.getUri(),
    OPENCLINXR_MONGODB_DB: "openclinxr",
  };

  const mongoBase = await startServer(mongoEnv);
  if (childOutput.includes(MEMORY_WARNING)) {
    fail("MongoDB start must not print the in-memory warning");
  }
  const created = await fetch(`${mongoBase}/exam-codes`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${mintToken({ sub: "host1b_smoke_faculty", role: "faculty" })}`,
    },
    body: JSON.stringify({ examFormId: "form_openclinxr_pilot_001", learnerLabel: "Seat 2" }),
  });
  if (created.status !== 201) {
    fail(`exam code create as faculty expected 201, got ${created.status}`);
  }
  const createdBody = await created.json() as { code?: string };
  if (typeof createdBody.code !== "string" || createdBody.code.length === 0) {
    fail("exam code create returned no code");
  }
  const examCode = createdBody.code;
  await stopWithSigterm();

  const restartedBase = await startServer(mongoEnv);
  const signIn = await fetch(`${restartedBase}/exam-codes/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: examCode }),
  });
  if (signIn.status !== 200) {
    fail(`exam code sign-in after restart expected 200, got ${signIn.status}`);
  }
  const signInBody = await signIn.json() as { accessToken?: string };
  if (typeof signInBody.accessToken !== "string" || signInBody.accessToken.length === 0) {
    fail("exam code sign-in after restart returned no token");
  }
  const afterRestart = await fetch(`${restartedBase}/providers/health`, {
    headers: { authorization: `Bearer ${signInBody.accessToken}` },
  });
  if (afterRestart.status !== 200) {
    fail(`signed-in learner expected 200 after restart, got ${afterRestart.status}`);
  }
  await stopWithSigterm();

  console.log("Azure App Service bundle smoke passed");
} finally {
  const running = currentChild();
  if (running !== null && running.exitCode === null) {
    running.kill("SIGKILL");
  }
  await mongoContext?.close().catch(() => undefined);
  await rm(copyDir, { recursive: true, force: true }).catch(() => undefined);
}
