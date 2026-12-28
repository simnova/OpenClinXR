import { realtimeVoiceProtocol } from "@openclinxr/voice-gateway";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import {
  createRealtimeVoiceGatewayPosture,
  startPythonCompatibleVoiceBackendFixture,
  startRealtimeVoiceGatewayServer,
} from "./index.js";

type StoppableServer = Awaited<ReturnType<typeof startRealtimeVoiceGatewayServer>>;

const startedServers: StoppableServer[] = [];

afterEach(async () => {
  await Promise.all(startedServers.splice(0).reverse().map((server) => server.stop()));
});

describe("realtime voice gateway spike", () => {
  it("keeps Bun HTTP/3 and Python inference claims blocked until the local runtimes are installed", () => {
    const posture = createRealtimeVoiceGatewayPosture({
      bunAvailable: false,
      pythonBackendDependenciesInstalled: false,
      pythonInferenceRuntimeInstalled: false,
    });

    expect(posture.policy).toEqual({
      cloudApisUsed: false,
      paidApisUsed: false,
      modelDownloadsPerformed: false,
      productionUseAllowed: false,
    });
    expect(posture.transports.websocket.status).toBe("working_spike_transport");
    expect(posture.transports.webTransport.status).toBe("blocked_pending_runtime_support");
    expect(posture.gatewayRuntime).toMatchObject({
      target: "bun-hono-http3",
      localVerifiedFallback: "node-hono-ws",
      blockers: ["bun_not_installed", "http3_webtransport_not_verified"],
    });
    expect(posture.backends.pythonFastApi.status).toBe("source_present_not_executed");
    expect(posture.backends.inferenceCandidates.map((candidate) => candidate.id)).toEqual(["moshi-mlx", "qwen3-tts"]);
  });

  it("proxies bidirectional control and binary audio frames through the gateway to a Python-compatible backend contract", async () => {
    const backend = await startPythonCompatibleVoiceBackendFixture({ port: 0, artificialDelayMs: 1 });
    startedServers.push(backend);
    const gateway = await startRealtimeVoiceGatewayServer({ port: 0, backendUrl: backend.wsUrl });
    startedServers.push(gateway);

    const audioChunks = [
      Buffer.from([0x4f, 0x70, 0x75, 0x73, 0x00, 0x01]),
      Buffer.from([0x4f, 0x70, 0x75, 0x73, 0x00, 0x02]),
    ];
    const startedAt = performance.now();
    const result = await new Promise<{
      receivedEventTypes: string[];
      transcriptEventsReceived: number;
      audioChunkMetadataSamples: Array<{
        chunkIndex: number;
        byteLength: number | null;
        clientSentAtMsEchoed: boolean;
        backendObservedAtMsObserved: boolean;
      }>;
      binaryAudioChunksReceived: number;
      audioChunkIndexesReceived: number[];
      frameLatencySamplesMs: number[];
      roundTripLatencyMs: number;
    }>((resolve, reject) => {
      const socket = new WebSocket(gateway.wsUrl);
      const receivedEventTypes: string[] = [];
      const audioChunkMetadataSamples: Array<{
        chunkIndex: number;
        byteLength: number | null;
        clientSentAtMsEchoed: boolean;
        backendObservedAtMsObserved: boolean;
      }> = [];
      const audioChunkIndexesReceived: number[] = [];
      const frameLatencySamplesMs: number[] = [];
      let transcriptEventsReceived = 0;
      let binaryAudioChunksReceived = 0;
      const timeout = setTimeout(() => reject(new Error("timed out waiting for gateway proxy frames")), 5_000);
      socket.on("open", () => {
        socket.send(JSON.stringify({
          type: realtimeVoiceProtocol.clientControlFrames.start,
          sessionId: "voice-spike-session-001",
          codec: realtimeVoiceProtocol.codec,
          sampleRateHz: realtimeVoiceProtocol.sampleRateHz,
          targetBackend: "moshi-mlx",
        }));
        audioChunks.forEach((chunk, chunkIndex) => {
          socket.send(JSON.stringify({
            type: realtimeVoiceProtocol.clientControlFrames.audioMetadata,
            chunkIndex,
            byteLength: chunk.byteLength,
            codec: realtimeVoiceProtocol.codec,
            clientSentAtMs: Number(performance.now().toFixed(2)),
          }));
          socket.send(chunk, { binary: true });
        });
        socket.send(JSON.stringify({ type: realtimeVoiceProtocol.clientControlFrames.stop }));
      });
      socket.on("message", (data: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary) {
          binaryAudioChunksReceived += 1;
          return;
        }
        const message = JSON.parse(data.toString()) as {
          type?: string;
          chunkIndex?: number;
          byteLength?: number;
          clientSentAtMs?: number;
          backendObservedAtMs?: number;
        };
        if (!message.type) return;
        receivedEventTypes.push(message.type);
        if (
          message.type === realtimeVoiceProtocol.serverEvents.transcriptPartial
          || message.type === realtimeVoiceProtocol.serverEvents.transcriptFinal
        ) {
          transcriptEventsReceived += 1;
        }
        if (message.type === realtimeVoiceProtocol.serverEvents.audioChunk) {
          if (typeof message.chunkIndex === "number") audioChunkIndexesReceived.push(message.chunkIndex);
          audioChunkMetadataSamples.push({
            chunkIndex: typeof message.chunkIndex === "number" ? message.chunkIndex : -1,
            byteLength: typeof message.byteLength === "number" ? message.byteLength : null,
            clientSentAtMsEchoed: typeof message.clientSentAtMs === "number",
            backendObservedAtMsObserved: typeof message.backendObservedAtMs === "number",
          });
          if (typeof message.clientSentAtMs === "number") {
            frameLatencySamplesMs.push(Number((performance.now() - message.clientSentAtMs).toFixed(2)));
          }
        }
        if (
          message.type === realtimeVoiceProtocol.serverEvents.voiceStopped
          && binaryAudioChunksReceived >= audioChunks.length
          && audioChunkMetadataSamples.length >= audioChunks.length
        ) {
          clearTimeout(timeout);
          socket.close();
          resolve({
            receivedEventTypes,
            transcriptEventsReceived,
            audioChunkMetadataSamples,
            binaryAudioChunksReceived,
            audioChunkIndexesReceived,
            frameLatencySamplesMs,
            roundTripLatencyMs: Number((performance.now() - startedAt).toFixed(2)),
          });
        }
      });
      socket.on("error", reject);
    });

    expect(result.transcriptEventsReceived).toBe(2);
    expect(result.audioChunkMetadataSamples).toHaveLength(2);
    expect(result.binaryAudioChunksReceived).toBe(2);
    expect(result).toMatchObject({
      audioChunkMetadataSamples: [
        {
          chunkIndex: 0,
          byteLength: 6,
          clientSentAtMsEchoed: true,
          backendObservedAtMsObserved: true,
        },
        {
          chunkIndex: 1,
          byteLength: 6,
          clientSentAtMsEchoed: true,
          backendObservedAtMsObserved: true,
        },
      ],
    });
    expect(result.roundTripLatencyMs).toBeGreaterThanOrEqual(0);
    expect(result.roundTripLatencyMs).toBeLessThan(1_000);
    expect(result.frameLatencySamplesMs).toHaveLength(2);
    for (const latencyMs of result.frameLatencySamplesMs) {
      expect(latencyMs).toBeGreaterThanOrEqual(0);
      expect(latencyMs).toBeLessThan(1_000);
    }
    expect(result.audioChunkIndexesReceived).toEqual([0, 1]);
    expect(result.receivedEventTypes).toEqual([
      realtimeVoiceProtocol.serverEvents.backendReady,
      realtimeVoiceProtocol.serverEvents.voiceStarted,
      realtimeVoiceProtocol.serverEvents.transcriptPartial,
      realtimeVoiceProtocol.serverEvents.transcriptFinal,
      realtimeVoiceProtocol.serverEvents.audioChunk,
      realtimeVoiceProtocol.serverEvents.audioChunk,
      realtimeVoiceProtocol.serverEvents.voiceStopped,
    ]);
  });

  it("serves Hono HTTP posture routes alongside the websocket upgrade path", async () => {
    const backend = await startPythonCompatibleVoiceBackendFixture({ port: 0 });
    startedServers.push(backend);
    const gateway = await startRealtimeVoiceGatewayServer({ port: 0, backendUrl: backend.wsUrl });
    startedServers.push(gateway);

    const health = await fetch(`${gateway.httpUrl}/health`);
    const posture = await fetch(`${gateway.httpUrl}/voice/realtime/posture`);

    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      ok: true,
      service: "openclinxr-realtime-voice-gateway",
    });
    expect(posture.status).toBe(200);
    expect(await posture.json()).toMatchObject({
      transports: {
        websocket: { status: "working_spike_transport" },
      },
    });
  });
});
