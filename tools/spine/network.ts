import { fail } from "./lib.js";

/** What scanners and registries print when the other end could not be reached or gave up. */
const UNREACHABLE_MARKS: readonly string[] = [
  "tls handshake timeout",
  "i/o timeout",
  "context deadline exceeded",
  "no such host",
  "connection refused",
  "connection reset",
  "socket hang up",
  "getaddrinfo",
  "fetch failed",
  "etimedout",
  "econnreset",
  "econnrefused",
  "enotfound",
  "eai_again",
  "bad gateway",
  "service unavailable",
  "gateway timeout",
  "gateway time-out",
  "timed out after",
  "err_pnpm_audit_bad_response",
];

/** The line that says the server was not reached, or undefined when the text says something else. */
export function unreachableReason(text: string): string | undefined {
  return text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => UNREACHABLE_MARKS.some((mark) => line.toLowerCase().includes(mark)))
    ?.slice(0, 300);
}

export const NOT_CHECKED = "NOT CHECKED";

export type RetryOptions = { waitsMs?: readonly number[]; giveUpAfterMs?: number };

/**
 * Run a scan that needs a server, again when the server was not reached. A scan
 * that never ran is neither a pass nor a code fault, so after the last try this
 * fails with a message that says so. A scan that did run is returned as it is,
 * whatever it found: findings are never retried.
 */
export async function scanWithRetry<T>(
  what: string,
  scan: () => Promise<T>,
  notReached: (result: T) => string | undefined,
  { waitsMs = [10_000, 30_000], giveUpAfterMs = 600_000 }: RetryOptions = {},
): Promise<T> {
  const start = Date.now();
  let tries = 0;
  for (;;) {
    let reason: string | undefined;
    try {
      const result = await scan();
      reason = notReached(result);
      if (reason === undefined) return result;
    } catch (error) {
      reason = unreachableReason(error instanceof Error ? error.message : String(error));
      if (reason === undefined) throw error;
    }
    const wait = waitsMs[tries];
    tries += 1;
    if (wait === undefined || Date.now() - start > giveUpAfterMs) {
      fail(`${NOT_CHECKED}: ${what} did not reach its server in ${tries} tries (${reason}). Nothing was judged and no code fault was found; run the check again.`);
    }
    console.log(`${what}: server not reached (${reason}); trying again in ${wait / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}
