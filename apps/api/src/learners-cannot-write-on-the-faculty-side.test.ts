import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { describe, expect, it } from "vitest";
import { signAuthToken } from "../test/test-auth-token.js";
import { createApiApp } from "./app.js";

const app = createApiApp();

/** Writes a learner makes while sitting an exam. Any other write must refuse a learner. */
const LEARNER_WRITES = new Set([
  "/exam-codes/sign-in",
  "/exam-room/tickets",
  "/sessions",
  "/sessions/:stationRunId/start-encounter",
  "/sessions/:stationRunId/events",
  "/sessions/:stationRunId/clinical-actions",
  "/sessions/:stationRunId/actor-interaction-route",
  "/sessions/:stationRunId/actor-response",
  "/sessions/:stationRunId/voice-synthesis",
  "/sessions/:stationRunId/note",
  "/exam-runs",
  "/exam-runs/:examRunId/phase-events",
  "/sessions/:stationRunId/end-encounter",
  "/sessions/:stationRunId/start-note",
  // Decides per operation, and answers a learner's own reads.
  "/admin/graphql",
]);

const writes = [...new Set(app.routes.filter((route) => !["GET", "ALL"].includes(route.method)).map((route) => `${route.method} ${route.path}`))];
const facultyWrites = writes.filter((write) => !LEARNER_WRITES.has(write.split(" ")[1] ?? ""));

async function send(write: string, role: "learner" | "faculty") {
  const [method = "", path = ""] = write.split(" ");
  const token = signAuthToken({ identity: { subject: "someone", role, learnerId: "someone" }, secret: DEFAULT_DEV_AUTH_SECRET });
  const response = await app.request(path.replace(/:\w+/g, "x"), {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: "{}",
  });
  return response.status;
}

describe("writes on the faculty side", () => {
  it.each(facultyWrites)("%s refuses a learner", async (write) => {
    expect(await send(write, "learner")).toBe(403);
  });

  it("does not refuse faculty, so the refusals above come from the role", async () => {
    const refused = [];
    for (const write of facultyWrites) if ((await send(write, "faculty")) === 403) refused.push(write);
    expect(refused).toEqual([]);
  });

  it("lists only learner writes that exist", () => {
    const paths = new Set(writes.map((write) => write.split(" ")[1]));
    expect([...LEARNER_WRITES].filter((path) => !paths.has(path))).toEqual([]);
  });
});
