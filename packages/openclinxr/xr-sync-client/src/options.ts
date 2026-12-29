/** The one plain line a refused join shows the person (internal: not a package export). */
export const EXAM_ROOM_AUTH_REFUSED_LINE = "You are not signed in for this exam." as const;

/** Options for joining the encounter room. All fields optional and backward compatible. */
export interface ConnectOptions {
  /**
   * Matchmaking options forwarded to joinOrCreate (reaching the room's
   * onCreate). Used by the C2 probe page to provision extra actors; defaults
   * to an empty object, preserving C1 behavior.
   */
  roomOptions?: Record<string, unknown>;
  /**
   * Returns a fresh exam-room ticket for this join. Called before every join
   * (initial join and the reconnect fallback; never for a Colyseus
   * reconnection-token reconnect or a server-issued rotation seat). The
   * ticket is handed to the SDK as `client.auth.token`: it travels as the
   * Authorization bearer on the matchmaking request and again as the
   * `_authToken` query parameter on the WebSocket URL the SDK builds. Return
   * undefined (or omit) to join without a ticket, which only a ticket-less
   * loopback server accepts.
   */
  getTicket?: () => Promise<string | undefined>;
}
