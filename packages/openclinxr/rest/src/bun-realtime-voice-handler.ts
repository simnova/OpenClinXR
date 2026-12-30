import { supportedRealtimeVoiceControlTypes } from "./protocol-posture-readers.js";
import { parsePort } from "./port.js";
/**
 * Bun realtime voice WebSocket handler and server config (moved from apps/api composition root).
 *
 * This module contains the Bun-specific WebSocket handling logic for the realtime voice gateway.
 */

import { apiServerHostname } from "./api-auth-posture.js";
import type {
  BunServerConfigOptions,
  BunRealtimeVoiceWebSocket,
  BunRealtimeVoiceBackendWebSocket,
  BunRealtimeVoiceBackendWebSocketFactory,
  BunRealtimeVoiceWebSocketHandler,
  StartedOpenClinXrApi,
  BunServerConfig,
} from "./api-types.js";
import { isRealtimeVoiceWebSocketUpgradeRequest } from "./protocol-posture-validation.js";
import { createOpenClinXrApiProtocolPosture } from "./protocol-support.js";
import {
  isSupportedRealtimeVoiceControlType,
  isRecord,
} from "./protocol-posture-validation.js";
import { realtimeVoiceProtocol } from "@openclinxr/voice-gateway";
import {
  isActorTurnRequestControlType,
  resolveBunRealtimeVoiceReplayOptions,
  serveGrokVoiceReplayTurn,
  type ResolvedBunRealtimeVoiceReplayOptions,
} from "./bun-realtime-voice-replay.js";
import { sendFrameToVoiceClient } from "./bun-realtime-voice-send.js";

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sendBunWebSocketJson(socket: BunRealtimeVoiceWebSocket, payload: Record<string, unknown>): void {
  sendFrameToVoiceClient(socket, JSON.stringify(payload));
}

function handleBackendSendFailure(
  socket: BunRealtimeVoiceWebSocket,
  backendSocket: BunRealtimeVoiceBackendWebSocket,
  error: unknown,
): void {
  console.error("[voice] backend send failed:", errorMessageOf(error));
  sendBunWebSocketJson(socket, {
    type: "backend.error",
    reason: "backend_send_failed",
    message: errorMessageOf(error),
  });
  try {
    backendSocket.close();
  } catch (closeError) {
    console.error("[voice] closing backend socket after a send failure failed:", errorMessageOf(closeError));
  }
}

function sendFrameToBackend(
  socket: BunRealtimeVoiceWebSocket,
  backendSocket: BunRealtimeVoiceBackendWebSocket,
  frame: string | Uint8Array,
): void {
  try {
    backendSocket.send(frame);
  } catch (error) {
    handleBackendSendFailure(socket, backendSocket, error);
  }
}

function toUint8Array(message: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (message instanceof Uint8Array) {
    return message;
  }
  if (ArrayBuffer.isView(message)) {
    return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
  }
  return new Uint8Array(message);
}

function sanitizeBunRealtimeVoiceControlFrame(control: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(control)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) {
      sanitized[key] = value;
      continue;
    }
    if (Array.isArray(value)) {
      sanitized[key] = `list[${value.length}]`;
      continue;
    }
    if (isRecord(value)) {
      sanitized[key] = `object[${Object.keys(value).length}]`;
      continue;
    }
    sanitized[key] = typeof value;
  }
  return sanitized;
}

function defaultBunRealtimeVoiceBackendWebSocketFactory(): BunRealtimeVoiceBackendWebSocketFactory | undefined {
  const WebSocketCtor = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket;
  return WebSocketCtor ? (url) => new WebSocketCtor(url) as BunRealtimeVoiceBackendWebSocket : undefined;
}

function flushQueuedBackendFrames(socket: BunRealtimeVoiceWebSocket): void {
  const data = socket.data;
  const backendSocket = data?.backendSocket;
  if (data === undefined || backendSocket === undefined || backendSocket.readyState !== 1) {
    return;
  }
  // A frame leaves the queue only after its send returns, so a failed send
  // keeps its frame (and everything behind it) queued instead of losing it.
  while (data.queuedBackendFrames.length > 0) {
    const frame = data.queuedBackendFrames[0];
    if (frame === undefined) {
      return;
    }
    try {
      backendSocket.send(frame);
    } catch (error) {
      handleBackendSendFailure(socket, backendSocket, error);
      return;
    }
    data.queuedBackendFrames.shift();
  }
}

function backendEventDataToFrame(data: unknown): string | Uint8Array | null {
  if (typeof data === "string") {
    return data;
  }
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return toUint8Array(data);
  }
  return null;
}

function connectPythonVoiceBackend(
  socket: BunRealtimeVoiceWebSocket,
  backendUrl: string,
  backendWebSocketFactory: BunRealtimeVoiceBackendWebSocketFactory | undefined,
): void {
  const factory = backendWebSocketFactory ?? defaultBunRealtimeVoiceBackendWebSocketFactory();
  if (!factory) {
    sendBunWebSocketJson(socket, {
      type: "backend.error",
      reason: "backend_websocket_client_unavailable",
    });
    return;
  }

  try {
    const backendSocket = factory(backendUrl);
    if (!socket.data) {
      backendSocket.close();
      return;
    }
    socket.data.backendSocket = backendSocket;
    backendSocket.addEventListener("open", () => flushQueuedBackendFrames(socket));
    backendSocket.addEventListener("message", (event) => {
      const frame = backendEventDataToFrame(event.data);
      if (frame) {
        sendFrameToVoiceClient(socket, frame);
      }
    });
    backendSocket.addEventListener("close", () => {
      sendBunWebSocketJson(socket, { type: "backend.closed" });
    });
    backendSocket.addEventListener("error", (event) => {
      sendBunWebSocketJson(socket, {
        type: "backend.error",
        reason: "backend_websocket_error",
        message: event.message ?? (event.error instanceof Error ? event.error.message : "unknown"),
      });
    });
  } catch (error) {
    sendBunWebSocketJson(socket, {
      type: "backend.error",
      reason: "backend_websocket_connect_failed",
      message: error instanceof Error ? error.message : "unknown",
    });
  }
}

function forwardRealtimeVoiceFrameToBackend(
  socket: BunRealtimeVoiceWebSocket,
  message: string | ArrayBuffer | ArrayBufferView,
): void {
  const frame = typeof message === "string" ? message : toUint8Array(message);
  const data = socket.data;
  if (!data?.backendSocket) {
    sendBunWebSocketJson(socket, {
      type: "backend.error",
      reason: "backend_websocket_not_connected",
    });
    return;
  }
  if (data.backendSocket.readyState === 1) {
    sendFrameToBackend(socket, data.backendSocket, frame);
    return;
  }
  data.queuedBackendFrames.push(frame);
}

function acknowledgeRealtimeVoiceControlFrame(
  socket: BunRealtimeVoiceWebSocket,
  payload: string,
  replay?: ResolvedBunRealtimeVoiceReplayOptions,
): void {
  let control: Record<string, unknown>;
  try {
    const parsed = JSON.parse(payload) as unknown;
    control = isRecord(parsed) ? parsed : { type: "control", value: parsed };
  } catch (error) {
    sendBunWebSocketJson(socket, {
      type: "error",
      reason: "invalid_json_control_frame",
      detail: error instanceof Error ? error.message : "unknown",
    });
    return;
  }

  const controlType = typeof control["type"] === "string" ? control["type"] : "control";
  if (replay && isActorTurnRequestControlType(controlType)) {
    sendBunWebSocketJson(socket, {
      type: "control.ack",
      controlType,
      received: sanitizeBunRealtimeVoiceControlFrame(control),
    });
    serveGrokVoiceReplayTurn(socket, control, replay);
    return;
  }
  if (!isSupportedRealtimeVoiceControlType(controlType)) {
    sendBunWebSocketJson(socket, {
      type: "error",
      reason: "unsupported_control_type",
      controlType,
      supportedControlTypes: supportedRealtimeVoiceControlTypes(),
    });
    return;
  }

  sendBunWebSocketJson(socket, {
    type: "control.ack",
    controlType,
    received: sanitizeBunRealtimeVoiceControlFrame(control),
  });
  if (
    controlType === realtimeVoiceProtocol.clientControlFrames.start ||
    controlType === "start" ||
    controlType === "commit" ||
    controlType === "flush"
  ) {
    sendBunWebSocketJson(socket, {
      type: "transcript.metadata",
      status: "ready",
      controlType,
    });
  }
}

export function createBunRealtimeVoiceWebSocketHandler(
  options: {
    pythonBackendWebSocketUrl?: string;
    backendWebSocketFactory?: BunRealtimeVoiceBackendWebSocketFactory;
    grokVoiceReplay?: import("./bun-realtime-voice-replay.js").BunRealtimeVoiceReplayOptions;
  } = {},
): BunRealtimeVoiceWebSocketHandler {
  // Replay is holder-scoped (closure), never per-socket: python proxy wins, else replay, else echo.
  const replay =
    options.pythonBackendWebSocketUrl === undefined
      ? resolveBunRealtimeVoiceReplayOptions(options.grokVoiceReplay, process.env)
      : undefined;
  return {
    open(socket) {
      socket.data = {
        audioChunks: 0,
        audioBytes: 0,
        proxyMode: options.pythonBackendWebSocketUrl ? "python_backend_proxy" : "local_echo",
        queuedBackendFrames: [],
      };
      sendBunWebSocketJson(socket, {
        type: "gateway.ready",
        protocol: options.pythonBackendWebSocketUrl
          ? "bun-native-python-backend-proxy"
          : replay !== undefined
            ? "bun-native-grok-voice-replay"
            : "bun-native-json-control-and-binary-audio-echo",
        backendUrlConfigured: Boolean(options.pythonBackendWebSocketUrl),
        readyForLiveDialog: false,
        ...(replay !== undefined ? { voiceReplay: "grok-voice-replay" } : {}),
      });
      if (options.pythonBackendWebSocketUrl) {
        connectPythonVoiceBackend(socket, options.pythonBackendWebSocketUrl, options.backendWebSocketFactory);
      }
    },
    message(socket, message) {
      if (socket.data?.proxyMode === "python_backend_proxy") {
        forwardRealtimeVoiceFrameToBackend(socket, message);
        return;
      }

      if (typeof message === "string") {
        acknowledgeRealtimeVoiceControlFrame(socket, message, replay);
        return;
      }

      if (replay !== undefined) {
        sendBunWebSocketJson(socket, {
          type: "error",
          reason: "binary_learner_audio_not_supported_in_replay",
        });
        return;
      }

      const chunk = toUint8Array(message);
      const data = socket.data ?? {
        audioChunks: 0,
        audioBytes: 0,
        proxyMode: "local_echo" as const,
        queuedBackendFrames: [],
      };
      data.audioChunks += 1;
      data.audioBytes += chunk.byteLength;
      socket.data = data;
      sendBunWebSocketJson(socket, {
        type: "audio.metadata",
        chunkIndex: data.audioChunks,
        chunkBytes: chunk.byteLength,
        totalBytes: data.audioBytes,
        format: "opaque-binary",
      });
      sendBunWebSocketJson(socket, {
        type: "transcript.delta",
        text: "",
        isFinal: false,
        sourceChunkIndex: data.audioChunks,
      });
      sendFrameToVoiceClient(socket, chunk);
    },
    close(socket) {
      socket.data?.backendSocket?.close();
      delete socket.data;
    },
  };
}

function createDefaultOpenClinXrApiStartup(): StartedOpenClinXrApi {
  return {
    fetch: async () => new Response("OK"),
    handlerSpecs: [],
    infrastructureServiceIds: [],
    primaryRuntimeTarget: "bun-hono",
    localFallbackRuntimeTarget: "node-hono",
    protocolSupport: createOpenClinXrApiProtocolPosture({}).protocols,
  };
}

export function createBunServerConfig(
  startup: StartedOpenClinXrApi = createDefaultOpenClinXrApiStartup(),
  options: BunServerConfigOptions & {
    grokVoiceReplay?: import("./bun-realtime-voice-replay.js").BunRealtimeVoiceReplayOptions;
  } = {},
): BunServerConfig {
  const websocketOptions = {
    ...(options.pythonBackendWebSocketUrl ? { pythonBackendWebSocketUrl: options.pythonBackendWebSocketUrl } : {}),
    ...(options.backendWebSocketFactory ? { backendWebSocketFactory: options.backendWebSocketFactory } : {}),
    ...(options.grokVoiceReplay ? { grokVoiceReplay: options.grokVoiceReplay } : {}),
  };

  return {
    runtime: "bun-hono",
    fetch: startup.fetch,
    port: options.port ?? parsePort(),
    hostname: apiServerHostname(process.env),
    websocketPath: "/voice/realtime/ws",
    canUpgradeWebSocketRequest: isRealtimeVoiceWebSocketUpgradeRequest,
    websocket: createBunRealtimeVoiceWebSocketHandler(websocketOptions),
    protocolSupport: startup.protocolSupport,
  };
}
