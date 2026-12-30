import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { containedReportPath, modelVettingDevServerPlugin } from "./dev-server-plugin.js";

const tempRoots: string[] = [];

function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("containedReportPath (batch-score sourceReportPath guard)", () => {
  it("accepts a relative report path inside the repo root", async () => {
    const repo = tempRoot("mvs-repo-");
    writeFileSync(join(repo, "report.json"), "{}");
    await expect(containedReportPath(repo, "report.json")).resolves.toBe(join(repo, "report.json"));
  });

  it("accepts an absolute path inside the repo root", async () => {
    const repo = tempRoot("mvs-repo-");
    const inside = join(repo, "docs", "report.json");
    mkdirSync(join(repo, "docs"), { recursive: true });
    writeFileSync(inside, "{}");
    await expect(containedReportPath(repo, inside)).resolves.toBe(inside);
  });

  it("refuses a lexical traversal out of the repo root", async () => {
    const repo = tempRoot("mvs-repo-");
    const outside = tempRoot("mvs-outside-");
    writeFileSync(join(outside, "secret.json"), "{}");
    await expect(containedReportPath(repo, join("..", "secret.json"))).resolves.toBeNull();
    await expect(containedReportPath(repo, join(outside, "secret.json"))).resolves.toBeNull();
  });

  it("refuses a symlink inside the repo that points outside it", async () => {
    const repo = tempRoot("mvs-repo-");
    const outside = tempRoot("mvs-outside-");
    const secret = join(outside, "secret.json");
    writeFileSync(secret, "{}");
    symlinkSync(secret, join(repo, "linked.json"));
    await expect(containedReportPath(repo, "linked.json")).resolves.toBeNull();
  });

  it("accepts a symlink inside the repo that stays inside it", async () => {
    const repo = tempRoot("mvs-repo-");
    writeFileSync(join(repo, "real.json"), "{}");
    symlinkSync(join(repo, "real.json"), join(repo, "linked.json"));
    await expect(containedReportPath(repo, "linked.json")).resolves.toBe(join(repo, "linked.json"));
  });
});

type Middleware = (req: unknown, res: unknown, next: () => void) => Promise<void>;

/** Send one request through the plugin's own dev-server handler. */
async function postBatchScore(body: unknown): Promise<{ status: number; body: unknown }> {
  const handlers: Middleware[] = [];
  const configure = modelVettingDevServerPlugin().configureServer;
  if (typeof configure !== "function") throw new Error("the plugin has no dev-server hook");
  await configure.call({} as never, { middlewares: { use: (added: Middleware) => handlers.push(added) } } as never);
  const handler = handlers[0];
  if (handler === undefined) throw new Error("the plugin registered no handler");
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: "POST", url: "/__batch-score" });
  let text = "";
  const res = { statusCode: 0, setHeader: () => undefined, end: (chunk: string) => { text = chunk; } };
  await handler(req, res, () => { throw new Error("the handler passed the request on"); });
  return { status: res.statusCode, body: JSON.parse(text) };
}

describe("POST /__batch-score", () => {
  it("refuses a report outside the repo root without reading it", async () => {
    const outside = join(tempRoot("mvs-outside-"), "scores.json");
    writeFileSync(outside, "not json: reading this would give a different error");
    await expect(postBatchScore({ sourceReportPath: outside })).resolves.toEqual({
      status: 400,
      body: { ok: false, error: "sourceReportPath escapes repo root" },
    });
  });

  it("says when a report inside the repo root cannot be read", async () => {
    const answer = await postBatchScore({ sourceReportPath: "docs/openclinxr/no-such-report.json" });
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ ok: false, error: expect.stringContaining("unable to read sourceReportPath") });
  });
});
