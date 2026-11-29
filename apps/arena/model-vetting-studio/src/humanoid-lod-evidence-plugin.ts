import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { humanoidLodEvidencePrefix } from "./humanoid-lod-evidence.js";

function evidenceContentType(path: string): string | undefined {
  if (path === "inspect.html") return "text/html; charset=utf-8";
  if (path === "results.json") return "application/json";
  if (path === "contact-sheet.png" || /^(w2|tara)\/[a-z0-9][a-z0-9_.-]*\.png$/i.test(path)) return "image/png";
  return undefined;
}

export function humanoidLodEvidencePlugin(): Plugin {
  return {
    name: "openclinxr-humanoid-lod-evidence",
    apply: "serve",
    configureServer(server) {
      const repoRoot = resolve(server.config.root, "../../..");
      server.middlewares.use(async (request, response, next) => {
        const url = request.url?.split("?")[0];
        if (!url?.startsWith(humanoidLodEvidencePrefix)) {
          next();
          return;
        }

        const file = url.slice(humanoidLodEvidencePrefix.length);
        const contentType = evidenceContentType(file);
        const address = request.socket.remoteAddress;
        const loopback = address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
        if (!contentType || !loopback || (request.method !== "GET" && request.method !== "HEAD")) {
          response.writeHead(404).end();
          return;
        }

        try {
          const expected = resolve(await realpath(repoRoot), ".openclinxr/evidence/humanoid-lod/verification", file);
          if (await realpath(expected) !== expected) {
            response.writeHead(404).end();
            return;
          }

          const body = await readFile(expected);
          response.setHeader("Content-Type", contentType);
          response.setHeader("Content-Length", body.length);
          response.setHeader("Cache-Control", "no-store");
          response.setHeader("X-Content-Type-Options", "nosniff");
          if (file === "inspect.html") {
            response.setHeader("Content-Security-Policy",
              "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:");
          }
          response.end(request.method === "HEAD" ? undefined : body);
        } catch {
          response.writeHead(404).end();
        }
      });
    },
  };
}
