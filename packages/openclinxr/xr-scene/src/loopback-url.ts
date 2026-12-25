/**
 * K2-4: absolute http(s) URLs are accepted only on loopback hosts.
 *
 * The recipe stills capture serves its person GLB / strand index from this
 * machine's own capture file server (127.0.0.1); an absolute URL anywhere
 * else must never be fetched by the lab or the strand loader. Relative and
 * root-relative paths are unaffected (they resolve against the page's own
 * origin, as the shipped app paths always have).
 */

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/** True for `http://…`, `https://…` and protocol-relative `//…` URLs. */
export function isAbsoluteHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value) || value.startsWith("//");
}

/**
 * Parse an absolute http(s) URL and refuse any non-loopback host.
 * Protocol-relative input is parsed under http:. Returns the parsed URL.
 */
export function assertLoopbackAbsoluteUrl(value: string, what: string): URL {
  const candidate = value.startsWith("//") ? `http:${value}` : value;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`${what}: not a valid absolute URL — refusing: ${value}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${what}: refusing non-http(s) absolute URL — refusing: ${value}`);
  }
  if (!isLoopbackHostname(parsed.hostname)) {
    throw new Error(
      `${what}: refusing non-loopback absolute URL ${value} — only 127.0.0.1, localhost and [::1] hosts are accepted`,
    );
  }
  return parsed;
}
