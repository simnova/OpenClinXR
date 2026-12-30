import type { IncomingHttpHeaders } from "node:http";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopback(url: string): boolean {
  try {
    return LOOPBACK.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Why a request to a local tool server is refused, or undefined. Listening on
 * 127.0.0.1 does not stop a website open in this machine's browser: it can post
 * here (its Origin or Sec-Fetch-Site gives it away) or point its own name at 127.0.0.1 (its Host does).
 */
export function refusedLocalRequest(headers: Pick<IncomingHttpHeaders, "host" | "origin" | "sec-fetch-site">): string | undefined {
  if (headers.host !== undefined && (/[@/?#]/u.test(headers.host) || !isLoopback(`http://${headers.host}`))) return "this server answers requests to localhost only";
  if (headers["sec-fetch-site"] === "cross-site" || (headers.origin !== undefined && !isLoopback(headers.origin))) return "this server answers pages opened from localhost only";
  return undefined;
}
