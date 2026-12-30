import type { BunRealtimeVoiceWebSocket } from "./api-types.js";

/**
 * Send one frame to the Bun client socket. Bun returns -1 when queued under
 * backpressure (not a failure), 0 when dropped, else the byte count. A throw
 * or 0 means closing/closed: log once, close, return false so callers stop.
 * An empty frame also returns 0 when it was sent, so 0 says nothing there.
 */
export function sendFrameToVoiceClient(socket: BunRealtimeVoiceWebSocket, frame: string | Uint8Array): boolean {
  let sent: number;
  try {
    sent = socket.send(frame);
  } catch (error) {
    console.error(
      "[voice] client send failed; closing client socket:",
      error instanceof Error ? error.message : String(error),
    );
    closeVoiceClientSocket(socket);
    return false;
  }
  if (sent === 0 && frame.length > 0) {
    console.error("[voice] client send dropped (0 bytes sent); closing client socket");
    closeVoiceClientSocket(socket);
    return false;
  }
  return true;
}

function closeVoiceClientSocket(socket: BunRealtimeVoiceWebSocket): void {
  try {
    socket.close?.();
  } catch {
    // The socket is already closing; nothing left to close.
  }
}
