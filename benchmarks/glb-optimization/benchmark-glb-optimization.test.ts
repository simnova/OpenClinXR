import { request } from "node:http";
import { basename } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveServableFile, startStaticServer } from "./benchmark-glb-optimization.js";

function rawGet(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET" }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("glb optimization benchmark static server path safety", () => {
  it("refuses a sibling folder whose name begins with the repo root name", () => {
    const sibling = `/${"../"}${basename(process.cwd())}-evil/secret.txt`;
    expect(resolveServableFile(sibling)).toBeNull();
    expect(resolveServableFile("/package.json")).toContain("package.json");
  });

  it("serves a good repo file and refuses traversal requests", async () => {
    const server = await startStaticServer(0);
    const address = server.address();
    if (address === null || typeof address !== "object") throw new Error("benchmark server has no port");
    const port = address.port;
    try {
      const good = await rawGet(port, "/package.json");
      expect(good.status).toBe(200);
      expect(good.body).toContain('"name"');

      const evil = basename(process.cwd());
      for (const badPath of [
        `/%2e%2e%2f${evil}-evil%2fsecret.txt`,
        "/%2e%2e%2f%2e%2e%2fetc%2fhosts",
        "/..%5c..%5cetc%5chosts",
        "/%00package.json",
      ]) {
        const res = await rawGet(port, badPath);
        expect(res.status, badPath).toBe(403);
        expect(res.body).not.toContain("root:");
      }
    } finally {
      server.close();
    }
  });
});
