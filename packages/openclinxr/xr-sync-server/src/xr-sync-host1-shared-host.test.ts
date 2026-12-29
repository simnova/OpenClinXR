import { mkdtempSync, existsSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signExamRoomTicket, type AuthIdentity } from "@openclinxr/auth";
import { connect, type EncounterSnapshot, type SyncConnection } from "@openclinxr/xr-sync-client";
import { afterEach, describe, expect, it } from "vitest";
import { createEncounterServer, type EncounterServer } from "@openclinxr/xr-sync-server";

// HOST1: the shared exam room runs inside a host HTTP server it does not own.
// Matchmaking and WebSocket joins live under /exam-room, API routes (even
// under the same prefix) and other upgrades stay with the host, close()
// leaves the host listening, and a checkpoint folder kept across a restart
// resumes the learner.

const SECRET = "host1-shared-host-test-secret-0123456789ab";
const PLAIN_LINE = "You are not signed in for this exam.";
const ALICE: AuthIdentity = { subject: "alice", role: "learner", learnerId: "learner-alice" };

function mint(identity: AuthIdentity = ALICE): string {
  return signExamRoomTicket({
    secret: SECRET,
    identity,
    purpose: "learner",
    room: "encounter",
    learnerId: identity.learnerId ?? identity.subject,
  }).ticket;
}

const servers: EncounterServer[] = [];
const hosts: HttpServer[] = [];
const clients: SyncConnection[] = [];

afterEach(async () => {
  await Promise.allSettled(clients.splice(0).map((client) => client.leave()));
  await Promise.allSettled(servers.splice(0).map((server) => server.close()));
  await Promise.allSettled(hosts.splice(0).map((host) => new Promise<void>((resolve) => {
    if (!host.listening) { resolve(); return; }
    host.close(() => resolve());
  })));
});

function listen(server: HttpServer): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

/** A host in the apps/api shape: its own handler first, skipping the room's matchmaking paths. */
async function bootSharedHost(): Promise<{ host: HttpServer; port: number; room: EncounterServer }> {
  const host = createServer((request, response) => {
    const pathname = (request.url ?? "/").split("?")[0] ?? "/";
    if (pathname.startsWith("/exam-room/matchmake/")) {
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ host: true, path: pathname }));
  });
  host.on("upgrade", (request, socket) => {
    const pathname = (request.url ?? "/").split("?")[0] ?? "/";
    if (/^\/exam-room\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/u.test(pathname)) {
      return;
    }
    socket.write("HTTP/1.1 426 Upgrade Required\r\n\r\n");
    socket.end();
  });
  hosts.push(host);
  const port = await listen(host);
  const room = await createEncounterServer({
    httpServer: host,
    pathPrefix: "/exam-room",
    authSecret: SECRET,
    hosted: true,
  });
  servers.push(room);
  return { host, port, room };
}

async function waitFor(condition: () => boolean, label: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function matchmake(port: number, ticket: string | undefined, forwardedFor?: string): Promise<{ status: number; text: string; elapsedMs: number }> {
  const started = Date.now();
  const response = await fetch(`http://127.0.0.1:${port}/exam-room/matchmake/joinOrCreate/encounter`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(ticket === undefined ? {} : { authorization: `Bearer ${ticket}` }),
      ...(forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor }),
    },
    body: "{}",
  });
  return { status: response.status, text: await response.text(), elapsedMs: Date.now() - started };
}

describe("HOST1 shared HTTP host", () => {
  it("lets a ticket join under the prefix, keeps host routes untouched, refuses without a ticket, and leaves the host up on close", async () => {
    const { port, room } = await bootSharedHost();
    expect(room.url).toBe(`ws://127.0.0.1:${port}/exam-room`);

    const connection = await connect(room.url, {
      roomOptions: { actors: ["a1"] },
      getTicket: async () => mint(),
    });
    clients.push(connection);
    let latest: EncounterSnapshot | undefined;
    connection.onState((snapshot) => { latest = snapshot; });
    await waitFor(() => latest !== undefined && Object.keys(latest.learners).includes("learner-alice"), "first state with the learner seated");

    const apiUnderPrefix = await fetch(`http://127.0.0.1:${port}/exam-room/tickets`, { method: "POST" });
    await expect(apiUnderPrefix.json()).resolves.toEqual({ host: true, path: "/exam-room/tickets" });
    const otherRoute = await fetch(`http://127.0.0.1:${port}/health`);
    await expect(otherRoute.json()).resolves.toEqual({ host: true, path: "/health" });

    const refused = await matchmake(port, undefined);
    expect(refused.status).not.toBe(200);
    expect(refused.text).toContain(PLAIN_LINE);

    await room.close();
    servers.splice(servers.indexOf(room), 1);
    const afterClose = await fetch(`http://127.0.0.1:${port}/health`);
    expect(afterClose.status).toBe(200);
    await expect(afterClose.json()).resolves.toEqual({ host: true, path: "/health" });
  });

  it("hosted: wrong tickets are slowed by the last forwarded entry even when the first is invented anew each time", async () => {
    const { port } = await bootSharedHost();
    const attempts: Array<{ status: number; elapsedMs: number; text: string }> = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      attempts.push(await matchmake(port, "bad.bad.bad", `203.0.113.${attempt + 1}, 198.51.100.77:54321`));
    }
    for (const attempt of attempts) {
      expect(attempt.status).not.toBe(200);
      expect(attempt.text).toContain(PLAIN_LINE);
      expect(attempt.text).not.toContain("bad.bad.bad");
    }
    expect(attempts[5]?.elapsedMs).toBeGreaterThanOrEqual(200);

    const valid = await matchmake(port, mint(), "203.0.113.250, 198.51.100.77:9999");
    expect(valid.status).toBe(200);
  });

  it("a kept checkpoint folder resumes the learner after a restart", async () => {
    const checkpointDir = mkdtempSync(join(tmpdir(), "xr-sync-host1-checkpoint-"));
    const timing = { doorwaySeconds: 0, encounterSeconds: 30, noteSeconds: 30, readyTimeoutSeconds: 0 };
    const first = await createEncounterServer({ timing, checkpointDir });
    servers.push(first);
    const options = { roomOptions: { resumeKey: "host1-restart-001" } };
    const learner = await connect(first.url, options);
    clients.push(learner);
    let latest: EncounterSnapshot | undefined;
    learner.onState((snapshot) => { latest = snapshot; });
    const learnerId = learner.sessionId;
    await learner.sendIntent("pose", { x: 1.25, y: 1.6, z: -0.2 });
    await waitFor(() => latest?.learners[learnerId]?.headX === 1.25, "pose applied before restart");

    await first.close();
    servers.splice(servers.indexOf(first), 1);
    expect(existsSync(join(checkpointDir, "active-encounter-checkpoints.json"))).toBe(true);

    const second = await createEncounterServer({ port: first.port, timing, checkpointDir });
    servers.push(second);
    await learner.reconnect();
    await waitFor(() => latest?.learners[learnerId]?.headX === 1.25, "pose resumed after restart");
  });
});
