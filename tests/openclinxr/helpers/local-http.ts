import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Minimal fetch-over-node:http server (no external dependency)
// ---------------------------------------------------------------------------

export async function serveFetchOnHttp(options: {
  port: number;
  fetch: (request: Request) => Promise<Response> | Response;
  readyLog?: string;
}): Promise<{ server: Server; port: number }> {
  const server = createServer((request, response) => {
    void handleIncoming(request, response, options.fetch);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : options.port;
  if (options.readyLog) {
    process.stdout.write(`${options.readyLog} ${boundPort}\n`);
  }
  return { server, port: boundPort };
}

async function handleIncoming(
  request: IncomingMessage,
  response: ServerResponse,
  appFetch: (request: Request) => Promise<Response> | Response,
): Promise<void> {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
    const body = await readRequestBody(request);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === "string") {
        headers[name] = value;
      }
    }
    const fetchRequest = new Request(url, {
      method: request.method ?? "GET",
      headers,
      ...(body.length > 0 ? { body: new Uint8Array(body) } : {}),
    });
    const appResponse = await appFetch(fetchRequest);
    const responseHeaders = Object.fromEntries(appResponse.headers.entries());
    response.writeHead(appResponse.status, responseHeaders);
    if (appResponse.body) {
      response.end(Buffer.from(await appResponse.arrayBuffer()));
    } else {
      response.end();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "harness_proxy_error";
    response.writeHead(502, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: message }));
  }
}

function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Built admin SPA with same-origin API proxy.
export async function serveAdminOnHttp({ uiPort, apiPort, distDir, packetAuthorization }: {
  uiPort: number;
  apiPort: number;
  distDir: string;
  packetAuthorization?: string;
}): Promise<{ server: Server; port: number }> {
  const apiTarget = `http://127.0.0.1:${apiPort}`;
  const proxiedPrefixes = [
    "/exam-room",
    "/exam-forms/rehearsal",
    "/exam-runs",
    "/sessions",
    "/runtime",
    "/voice",
    "/admin",
    "/scenario-bank",
    "/exam-blueprints",
    "/health",
    "/providers",
  ];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
    try {
      if (proxiedPrefixes.some((prefix) => url.pathname.startsWith(prefix))) {
        const body = await readRequestBody(request);
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(request.headers)) {
          if (typeof value === "string") {
            headers[name] = value;
          }
        }
        headers["host"] = `127.0.0.1:${apiPort}`;
        if (packetAuthorization && !headers["authorization"] && url.pathname.includes("/assembled-review-packet")) {
          headers["authorization"] = packetAuthorization;
        }
        const upstream = await fetch(`${apiTarget}${url.pathname}${url.search}`, {
          method: request.method ?? "GET",
          headers,
          ...(body.length > 0 ? { body: new Uint8Array(body) } : {}),
        });
        response.writeHead(upstream.status, Object.fromEntries(upstream.headers.entries()));
        response.end(Buffer.from(await upstream.arrayBuffer()));
        return;
      }
      serveStaticFile(distDir, url.pathname, response);
    } catch (error) {
      const message = error instanceof Error ? error.message : "admin-serve error";
      if (!response.headersSent) {
        response.writeHead(500, { "content-type": "text/plain" });
      }
      response.end(message);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(uiPort, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : uiPort;
  return { server, port: boundPort };
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

function serveStaticFile(distDir: string, pathname: string, response: ServerResponse): void {
  const safePath = pathname.split("?")[0] ?? "/";
  let file: string;
  if (safePath === "/" || safePath === "") {
    file = path.join(distDir, "index.html");
  } else {
    file = path.join(distDir, safePath.replace(/^\/+/, ""));
  }
  const resolved = path.resolve(file);
  const distRoot = path.resolve(distDir);
  const insideDist = resolved === distRoot || resolved.startsWith(`${distRoot}${path.sep}`);
  if (!insideDist || !existsSync(resolved)) {
    const wantsAsset = safePath.startsWith("/assets/");
    const indexFile = path.join(distDir, "index.html");
    if (!wantsAsset && existsSync(indexFile)) {
      response.writeHead(200, { "content-type": MIME_TYPES[".html"] ?? "text/html" });
      response.end(readFileSync(indexFile));
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
    return;
  }
  const extension = path.extname(resolved).toLowerCase();
  response.writeHead(200, { "content-type": MIME_TYPES[extension] ?? "application/octet-stream" });
  response.end(readFileSync(resolved));
}
