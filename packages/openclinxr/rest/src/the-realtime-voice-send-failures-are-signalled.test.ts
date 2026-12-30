import { afterEach, describe, expect, it, vi } from "vitest";
import { createBunServerConfig } from "@openclinxr/rest";

/**
 * Bun client sockets return a byte count (-1 queued under backpressure,
 * 0 dropped, above 0 sent) and may throw; native backend WebSocket sends
 * return nothing and may throw. A client failure (throw or 0) logs once and
 * closes the client socket without signalling over it. A backend throw
 * signals backend.error to the client and closes the backend.
 */

type CollectedFrame = { json: Record<string, unknown> } | { binary: Uint8Array };
type BackendListener = (event: { data?: unknown; message?: string; error?: unknown }) => void;

type FakeBackendSocket = {
  readyState: number;
  sent: Array<string | Uint8Array>;
  closeCalls: number;
  listeners: Map<string, BackendListener>;
  send(frame: string | Uint8Array): void;
  close(): void;
  addEventListener(type: string, listener: BackendListener): void;
};

type FakeClientSocket = {
  frames: CollectedFrame[];
  attempts: Array<string | Uint8Array>;
  closeCalls: number;
  data?: {
    audioChunks: number;
    audioBytes: number;
    proxyMode: "local_echo" | "python_backend_proxy";
    backendSocket?: FakeBackendSocket;
    queuedBackendFrames: Array<string | Uint8Array>;
  };
  send(frame: string | Uint8Array): number;
  close(): void;
};

function jsonFrames(socket: FakeClientSocket, type: string): Record<string, unknown>[] {
  return socket.frames.flatMap((frame) => "json" in frame && frame.json["type"] === type ? [frame.json] : []);
}

function clientSocket(send: (frame: string | Uint8Array) => number): FakeClientSocket {
  const frames: CollectedFrame[] = [];
  const attempts: Array<string | Uint8Array> = [];
  const socket: FakeClientSocket = {
    frames,
    attempts,
    closeCalls: 0,
    send(frame: string | Uint8Array) {
      attempts.push(frame);
      const result = send(frame);
      if (result !== 0) {
        frames.push(typeof frame === "string" ? { json: JSON.parse(frame) as Record<string, unknown> } : { binary: frame });
      }
      return result;
    },
    close() {
      socket.closeCalls += 1;
    },
  };
  return socket;
}

function backendSocket(send: (frame: string | Uint8Array) => void, readyState = 1): FakeBackendSocket {
  const socket: FakeBackendSocket = {
    readyState,
    sent: [],
    closeCalls: 0,
    listeners: new Map(),
    send(frame: string | Uint8Array) {
      socket.sent.push(frame);
      send(frame);
    },
    close() {
      socket.closeCalls += 1;
      socket.readyState = 0;
    },
    addEventListener(type: string, listener: BackendListener) {
      socket.listeners.set(type, listener);
    },
  };
  return socket;
}


function proxyConfig(backend: FakeBackendSocket): ReturnType<typeof createBunServerConfig> {
  return createBunServerConfig(undefined, {
    pythonBackendWebSocketUrl: "ws://backend.test/voice",
    backendWebSocketFactory: () => backend,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("realtime voice send failures", () => {
  it("a client JSON send that throws closes the client socket after one log, with no second send", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const config = createBunServerConfig(undefined, {});
    const socket = clientSocket(() => {
      throw new Error("client gone");
    });
    config.websocket.open(socket);
    expect(socket.closeCalls).toBe(1);
    expect(socket.attempts).toHaveLength(1);
    expect(errorLog.mock.calls).toHaveLength(1);
    expect(errorLog.mock.calls.flat().join(" ")).toContain("client send failed");
  });

  it("a client send returning 0 (dropped) closes the client socket after one log, with no second send", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const config = createBunServerConfig(undefined, {});
    const socket = clientSocket(() => 0);
    config.websocket.open(socket);
    expect(socket.closeCalls).toBe(1);
    expect(socket.attempts).toHaveLength(1);
    expect(socket.frames).toEqual([]);
    expect(errorLog.mock.calls).toHaveLength(1);
    expect(errorLog.mock.calls.flat().join(" ")).toContain("dropped");
  });

  it("an empty frame returns 0 although Bun sent it, so the client stays connected", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const config = createBunServerConfig(undefined, {});
    const socket = clientSocket((frame) => frame.length);
    config.websocket.open(socket);
    config.websocket.message(socket, new Uint8Array(0));
    expect(socket.attempts.some((frame) => typeof frame !== "string" && frame.length === 0)).toBe(true);
    expect(socket.closeCalls).toBe(0);
    expect(errorLog.mock.calls).toEqual([]);
  });

  it("a client send returning -1 (queued under backpressure) is not a failure", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const config = createBunServerConfig(undefined, {});
    const socket = clientSocket(() => -1);
    config.websocket.open(socket);
    config.websocket.message(socket, JSON.stringify({ type: "voice.start", sessionId: "run-001" }));
    expect(socket.closeCalls).toBe(0);
    expect(errorLog.mock.calls).toEqual([]);
    expect(jsonFrames(socket, "gateway.ready")).toHaveLength(1);
    expect(jsonFrames(socket, "control.ack")).toHaveLength(1);
  });

  it("signals backend.error and closes the backend when a forwarded backend send throws", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const backend = backendSocket(() => {
      throw new Error("backend gone");
    });
    const config = proxyConfig(backend);
    const socket = clientSocket(() => 1);
    config.websocket.open(socket);
    config.websocket.message(socket, new Uint8Array([1, 2, 3]));
    const errors = jsonFrames(socket, "backend.error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ reason: "backend_send_failed" });
    expect(backend.closeCalls).toBe(1);
    expect(socket.closeCalls).toBe(0);
  });

  it("a client send that throws while forwarding a backend frame closes the client and signals nothing over it", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const backend = backendSocket(() => undefined);
    const config = proxyConfig(backend);
    const socket = clientSocket((frame) => {
      if (typeof frame === "string") {
        return 1;
      }
      throw new Error("client gone");
    });
    config.websocket.open(socket);
    backend.listeners.get("message")?.({ data: new Uint8Array([9]) });
    expect(socket.closeCalls).toBe(1);
    expect(socket.attempts).toHaveLength(2);
    expect(jsonFrames(socket, "backend.error")).toEqual([]);
    expect(errorLog.mock.calls).toHaveLength(1);
  });

  it("keeps queued frames queued when the flush backend send throws, and signals backend.error", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const backend = backendSocket(() => {
      throw new Error("backend gone");
    }, 0);
    const config = proxyConfig(backend);
    const socket = clientSocket(() => 1);
    config.websocket.open(socket);
    config.websocket.message(socket, "first-frame");
    config.websocket.message(socket, "second-frame");
    expect(socket.data?.queuedBackendFrames).toEqual(["first-frame", "second-frame"]);

    backend.readyState = 1;
    backend.listeners.get("open")?.({});

    const errors = jsonFrames(socket, "backend.error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ reason: "backend_send_failed" });
    expect(backend.closeCalls).toBe(1);
    expect(backend.sent).toEqual(["first-frame"]);
    expect(socket.data?.queuedBackendFrames).toEqual(["first-frame", "second-frame"]);
  });
});
