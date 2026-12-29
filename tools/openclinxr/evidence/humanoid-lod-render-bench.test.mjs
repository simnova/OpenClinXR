import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createBenchServer } from "../../../packages/openclinxr/stations/humanoid-lod/bench/render-bench.mjs";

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

describe("render-bench static server path safety", () => {
  it("serves a good catalog GLB and refuses traversal out of the catalog and three folders", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "render-bench-scan1-"));
    const catalog = join(tmp, "catalog");
    mkdirSync(join(catalog, "tiers"), { recursive: true });
    writeFileSync(join(catalog, "tiers", "full.glb"), "catalog-glb-bytes");
    writeFileSync(join(tmp, "outside-secret.txt"), "outside-secret");
    const { server } = createBenchServer([catalog]);
    const port = await new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));
    try {
      const good = await rawGet(port, "/catalog/0/tiers/full.glb");
      expect(good.status).toBe(200);
      expect(good.body).toBe("catalog-glb-bytes");

      for (const badPath of [
        "/catalog/0/%2e%2e%2f%2e%2e%2foutside-secret.txt",
        "/catalog/0/..%5c..%5coutside-secret.txt",
        "/catalog/0/%2e%2e%5coutside-secret.txt",
        "/catalog/0//etc/hosts",
        "/catalog/0/tiers/%00.glb",
        "/three/%2e%2e%2fpackage.json",
        "/catalog/9/tiers/full.glb",
      ]) {
        const res = await rawGet(port, badPath);
        expect(res.status, badPath).not.toBe(200);
        expect(res.body).not.toContain("outside-secret");
        expect(res.body).not.toContain("root:");
      }
    } finally {
      server.close();
    }
  });
});
