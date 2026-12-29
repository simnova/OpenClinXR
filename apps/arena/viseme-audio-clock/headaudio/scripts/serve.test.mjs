import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { startServer } from "./serve.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

function rawGet(port, path) {
  return new Promise((resolvePromise, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET" }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolvePromise({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("headaudio static server path safety", () => {
  it("refuses traversal out of its served folders and still serves good files", async () => {
    const clipsDir = join(ROOT, "cache", "clips");
    mkdirSync(clipsDir, { recursive: true });
    const probe = join(clipsDir, "scan1-probe.wav");
    writeFileSync(probe, "probe-wav-bytes");
    const server = await startServer(0);
    const port = server.address().port;
    try {
      const good = await rawGet(port, "/clips/scan1-probe.wav");
      expect(good.status).toBe(200);
      expect(good.body).toBe("probe-wav-bytes");

      const harness = await rawGet(port, "/harness.html");
      expect(harness.status).toBe(200);

      for (const badPath of [
        "/clips/%2e%2e%2f%2e%2e%2fscripts/serve.mjs",
        "/clips/..%2f..%2fharness.html",
        "/ha-modules/..%5c..%5csomething.js",
        "/clips/%00.wav",
        "/clips//etc/hosts",
        "/ha-dist/%2e%2e%2f%2e%2e%2fserver.mjs",
      ]) {
        const res = await rawGet(port, badPath);
        expect(res.status, badPath).not.toBe(200);
        expect(res.body).not.toContain("createServer");
        expect(res.body).not.toContain("root:");
      }
    } finally {
      server.close();
      rmSync(probe, { force: true });
    }
  });
});
