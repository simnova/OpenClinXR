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

function authorization(role: "learner" | "faculty") {
  const token = signAuthToken({ identity: { subject: "someone", role, learnerId: "someone" }, secret: DEFAULT_DEV_AUTH_SECRET });
  return { authorization: `Bearer ${token}` };
}

async function graphql(query: string, role: "learner" | "faculty") {
  const headers = { "content-type": "application/json", ...authorization(role) };
  return (await app.request("/admin/graphql", { method: "POST", headers, body: JSON.stringify({ query }) })).status;
}

async function send(write: string, role: "learner" | "faculty") {
  const [method = "", path = ""] = write.split(" ");
  const response = await app.request(path.replace(/:\w+/g, "x"), {
    method,
    headers: { "content-type": "application/json", ...authorization(role) },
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

  it("refuses a learner every GraphQL write in the schema, under any operation name", async () => {
    const schema = await (await app.request("/admin/graphql/schema", { headers: authorization("faculty") })).text();
    const fields = [...(/type Mutation \{([^}]*)\}/.exec(schema)?.[1] ?? "").matchAll(/^\s*(\w+)\(/gm)].map((match) => match[1] ?? "");
    expect(fields).toContain("createStationRunQueueSnapshot");
    for (const field of fields) {
      const query = `mutation Harmless { ${field} { __typename } }`;
      expect([field, await graphql(query, "learner"), await graphql(query, "faculty")]).toEqual([field, 403, 200]);
    }
    expect(await graphql("query Mine { scenarios { scenarioId } }", "learner")).toBe(200);
  });

  it("lists only learner writes that exist", () => {
    const paths = new Set(writes.map((write) => write.split(" ")[1]));
    expect([...LEARNER_WRITES].filter((path) => !paths.has(path))).toEqual([]);
  });
});
