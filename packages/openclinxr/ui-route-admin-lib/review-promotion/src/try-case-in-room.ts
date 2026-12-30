/**
 * U10: the room address an approved case can be tried at.
 *
 * The address setting itself is read only by the app shell
 * (apps/ui-admin) and passed down as a prop; this module only checks
 * the value it is handed and builds the link. Only http/https room
 * addresses are accepted, credentials or query/fragment parts make
 * the address unusable, and the case id is encoded — no token or
 * secret ever goes into the address.
 */
export function buildTryCaseInRoomUrl(xrBaseUrl: string | undefined, scenarioId: string, wsUrl?: string | null): string | null {
  const base = xrBaseUrl?.trim() ?? "";
  const id = scenarioId.trim();
  if (base.length === 0 || id.length === 0) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }
  if (url.username.length > 0 || url.password.length > 0 || url.search.length > 0 || url.hash.length > 0) {
    return null;
  }
  if (!url.pathname.endsWith("/")) {
    url.pathname = `${url.pathname}/`;
  }
  const link = `${url.origin}${url.pathname}?scenarioId=${encodeURIComponent(id)}`;
  if (wsUrl === undefined) return link;
  if (!wsUrl || !URL.canParse(wsUrl)) return null;
  const room = new URL(wsUrl);
  if ((room.protocol !== "ws:" && room.protocol !== "wss:") || room.username || room.password ||
      room.search || room.hash || room.pathname !== "/exam-room") return null;
  return `${link}&encounterSync=${encodeURIComponent(room.href)}`;
}

/** An approved case whose four review decisions are all approved. */
export function isApprovedAndCompleteScenario(scenario: {
  status: string;
  review: Record<string, string>;
}): boolean {
  return (
    scenario.status === "approved" &&
    ["clinical", "psychometric", "legal", "simulationQa"].every((dimension) => scenario.review[dimension] === "approved")
  );
}
