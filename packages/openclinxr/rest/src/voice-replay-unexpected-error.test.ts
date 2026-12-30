import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBunServerConfig } from "@openclinxr/rest";

const VOICE = "ara";

const sha = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");
const ttsKey = (text: string): string =>
  sha(JSON.stringify({ kind: "tts", model: "x-ai/grok-voice-tts-1.0", voice: VOICE, response_format: "mp3", input: text }));
const sttKey = (audioSha256: string): string =>
  sha(
    JSON.stringify({
      kind: "stt",
      model: "x-ai/grok-stt-1.0",
      audioSha256,
      inputAudioFormat: "mp3",
      response_format: "verbose_json",
      timestamp_granularities: ["word"],
      language: "en",
    }),
  );

type CollectedFrame = { json: Record<string, unknown> } | { binary: Uint8Array };

type ReplaySocketHarness = {
  frames: CollectedFrame[];
  binaryAttempts: number;
  closeCalls: number;
  socket: {
    send(frame: string | Uint8Array): number;
    close(): void;
  };
};

function replaySocketHarness(send: (frame: string | Uint8Array) => number): ReplaySocketHarness {
  const harness: ReplaySocketHarness = {
    frames: [],
    binaryAttempts: 0,
    closeCalls: 0,
    socket: {
      send(frame: string | Uint8Array) {
        if (typeof frame !== "string") {
          harness.binaryAttempts += 1;
        }
        const result = send(frame);
        if (result !== 0) {
          harness.frames.push(
            typeof frame === "string"
              ? { json: JSON.parse(frame) as Record<string, unknown> }
              : { binary: frame instanceof Uint8Array ? frame : new Uint8Array(frame) },
          );
        }
        return result;
      },
      close() {
        harness.closeCalls += 1;
      },
    },
  };
  return harness;
}

function jsonFrames(harness: ReplaySocketHarness, type: string): Record<string, unknown>[] {
  return harness.frames.flatMap((frame) => "json" in frame && frame.json["type"] === type ? [frame.json] : []);
}

function seedReplayCache(dir: string, text: string): void {
  const words = [
    { word: "Give", start: 0.1, end: 0.3 },
    { word: "the", start: 0.32, end: 0.4 },
    { word: "albuterol", start: 0.42, end: 0.9 },
    { word: "now.", start: 0.92, end: 1.1 },
  ];
  const audio = new Uint8Array(Array.from({ length: 4096 }, (_, i) => (i * 7 + 3) % 251));
  const audioSha = sha(audio);
  const key = ttsKey(text);
  writeFileSync(path.join(dir, `${key}.mp3`), audio);
  writeFileSync(
    path.join(dir, `${key}.json`),
    JSON.stringify({ key, audioSha256: audioSha, bytes: audio.length, generationId: "gen-fixture", contentType: "audio/mpeg" }),
  );
  writeFileSync(
    path.join(dir, `${sttKey(audioSha)}.json`),
    JSON.stringify({ text: words.map((w) => w.word).join(" "), words, usage: {} }),
  );
}

async function runReplayTurn(harness: ReplaySocketHarness): Promise<void> {
  vi.stubGlobal(
    "fetch",
    (async () => {
      throw new Error("network-call-in-replay");
    }) as unknown as typeof fetch,
  );
  const dir = mkdtempSync(path.join(tmpdir(), "realtime-grok-replay-failure-"));
  const text = "Give the albuterol now.";
  seedReplayCache(dir, text);
  const config = createBunServerConfig(undefined, {
    grokVoiceReplay: { cacheDir: dir, voice: VOICE, emulateLatency: false },
  });
  config.websocket.open(harness.socket);
  config.websocket.message(
    harness.socket,
    JSON.stringify({ type: "actor.turn.request", text, stationRunId: "run_001", actorId: "patient_maya_johnson_v1", voiceId: VOICE }),
  );
  const start = Date.now();
  for (;;) {
    const ended =
      harness.closeCalls > 0 || jsonFrames(harness, "voice.stopped").length > 0 || jsonFrames(harness, "voice.error").length > 0;
    if (ended) break;
    if (Date.now() - start > 10_000) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await new Promise((resolve) => setTimeout(resolve, 30));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("voice replay client send failures", () => {
  it("a binary send that throws stops the turn, closes the socket, and signals nothing over it", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let failed = false;
    const harness = replaySocketHarness((frame) => {
      if (typeof frame !== "string" && !failed) {
        failed = true;
        throw new Error("socket blew up mid-stream");
      }
      return 1;
    });
    await runReplayTurn(harness);
    expect(harness.closeCalls).toBe(1);
    expect(harness.binaryAttempts).toBe(1);
    expect(jsonFrames(harness, "voice.started")).toHaveLength(1);
    expect(jsonFrames(harness, "audio.chunk")).toHaveLength(1);
    expect(jsonFrames(harness, "voice.error")).toEqual([]);
    expect(jsonFrames(harness, "voice.stopped")).toEqual([]);
    expect(jsonFrames(harness, "transcript.partial")).toEqual([]);
    expect(errorLog.mock.calls).toHaveLength(1);
    expect(errorLog.mock.calls.flat().join(" ")).toContain("client send failed");
  });

  it("a binary send returning 0 (dropped) stops the turn, closes the socket, and signals nothing over it", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const harness = replaySocketHarness((frame) => (typeof frame === "string" ? 1 : 0));
    await runReplayTurn(harness);
    expect(harness.closeCalls).toBe(1);
    expect(harness.binaryAttempts).toBe(1);
    expect(jsonFrames(harness, "audio.chunk")).toHaveLength(1);
    expect(jsonFrames(harness, "voice.error")).toEqual([]);
    expect(jsonFrames(harness, "voice.stopped")).toEqual([]);
    expect(jsonFrames(harness, "transcript.partial")).toEqual([]);
    expect(errorLog.mock.calls).toHaveLength(1);
    expect(errorLog.mock.calls.flat().join(" ")).toContain("dropped");
  });

  it("a voice.started send returning 0 (dropped) stops the turn before any chunk, and closes the socket", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const harness = replaySocketHarness((frame) =>
      typeof frame === "string" && (JSON.parse(frame) as Record<string, unknown>)["type"] === "voice.started" ? 0 : 1,
    );
    await runReplayTurn(harness);
    expect(harness.closeCalls).toBe(1);
    expect(harness.binaryAttempts).toBe(0);
    expect(jsonFrames(harness, "voice.started")).toEqual([]);
    expect(jsonFrames(harness, "audio.chunk")).toEqual([]);
    expect(jsonFrames(harness, "voice.error")).toEqual([]);
    expect(jsonFrames(harness, "voice.stopped")).toEqual([]);
    expect(errorLog.mock.calls).toHaveLength(1);
    expect(errorLog.mock.calls.flat().join(" ")).toContain("dropped");
  });

  it.each(["audio.chunk", "transcript.partial", "transcript.final"])("nothing follows a dropped %s message", async (dropped) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let sentAfterDrop = 0;
    let isDropped = false;
    const harness = replaySocketHarness((frame) => {
      if (isDropped) sentAfterDrop += 1;
      if (typeof frame !== "string" || (JSON.parse(frame) as Record<string, unknown>)["type"] !== dropped) return 1;
      isDropped = true;
      return 0;
    });
    await runReplayTurn(harness);
    expect(isDropped).toBe(true);
    expect(sentAfterDrop).toBe(0);
    expect(harness.closeCalls).toBe(1);
  });

  it("a binary send returning -1 (queued) is not a failure: the turn completes", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const harness = replaySocketHarness((frame) => (typeof frame === "string" ? 1 : -1));
    await runReplayTurn(harness);
    expect(harness.closeCalls).toBe(0);
    expect(harness.binaryAttempts).toBe(4);
    expect(jsonFrames(harness, "voice.error")).toEqual([]);
    expect(jsonFrames(harness, "voice.stopped")).toHaveLength(1);
    expect(errorLog.mock.calls).toEqual([]);
  });
});
