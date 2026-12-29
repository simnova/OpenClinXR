/**
 * Client-address key for per-address failure limits, shared by the exam-code
 * sign-in route and the exam-room ticket gate.
 *
 * Locally the first forwarded entry is kept (today's behaviour, where the
 * first hop is the direct caller). In hosted mode the front end appends the
 * entry it observed itself at the end of the chain and earlier entries may
 * be invented by the caller, so the last entry is the trusted one; its port,
 * when present, is dropped so one caller keeps one key.
 */
export function resolveClientAddressFromForwardedFor(forwardedFor: string | null | undefined, hosted: boolean): string | undefined {
  if (typeof forwardedFor !== "string") {
    return undefined;
  }
  const entries = forwardedFor.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  if (entries.length === 0) {
    return undefined;
  }
  const chosen = hosted ? entries[entries.length - 1] as string : entries[0] as string;
  return hosted ? stripForwardedPort(chosen) : chosen;
}

function stripForwardedPort(entry: string): string {
  if (entry.startsWith("[")) {
    const closing = entry.indexOf("]");
    return closing > 0 ? entry.slice(1, closing) : entry;
  }
  const singleColon = entry.indexOf(":");
  if (singleColon > 0 && singleColon === entry.lastIndexOf(":") && /^\d+$/.test(entry.slice(singleColon + 1))) {
    return entry.slice(0, singleColon);
  }
  return entry;
}
