import { request } from "node:http";
import { describe, expect, it } from "vitest";

import { startStatic } from "./lash-sheet-capture.js";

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

describe("lash sheet static server path safety", () => {
  it("serves the page and a good three file, and refuses traversal out of the three folder", async () => {
    const { server, port } = await startStatic();
    try {
      const page = await rawGet(port, "/");
      expect(page.status).toBe(200);
      expect(page.body).toContain("<canvas");

      const good = await rawGet(port, "/three/build/three.module.js");
      expect(good.status).toBe(200);
      expect(good.body.length).toBeGreaterThan(0);

      for (const badPath of [
        "/three/%2e%2e%2f%2e%2e%2fpackage.json",
        "/three/..%5c..%5cpackage.json",
        "/three/%2e%2e%5cpackage.json",
        "/three//etc/hosts",
        "/three/%00.js",
      ]) {
        const res = await rawGet(port, badPath);
        expect(res.status, badPath).not.toBe(200);
        expect(res.body).not.toContain("openclinxr");
      }
    } finally {
      server.close();
    }
  });
});
