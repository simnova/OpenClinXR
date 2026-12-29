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

/** Socket whose first binary (audio bytes) send throws: an unexpected mid-stream failure. */
function flakyBinarySocket() {
  const frames: CollectedFrame[] = [];
  let binaryFailed = false;
  return {
    frames,
    socket: {
      send(frame: string | Uint8Array): number {
        if (typeof frame !== "string" && !binaryFailed) {
          binaryFailed = true;
          throw new Error("socket blew up mid-stream");
        }
        if (typeof frame === "string") {
          frames.push({ json: JSON.parse(frame) as Record<string, unknown> });
        } else {
          frames.push({ binary: frame instanceof Uint8Array ? frame : new Uint8Array(frame) });
        }
        return 1;
      },
    },
  };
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("voice replay unexpected mid-stream failure", () => {
  it("an unexpected throw still ends the turn with a voice.error frame, never silence", async () => {
    vi.stubGlobal(
      "fetch",
      (async () => {
        throw new Error("network-call-in-replay");
      }) as unknown as typeof fetch,
    );
    const dir = mkdtempSync(path.join(tmpdir(), "realtime-grok-replay-flaky-"));
    const text = "Give the albuterol now.";
    seedReplayCache(dir, text);

    const { frames, socket } = flakyBinarySocket();
    const config = createBunServerConfig(undefined, {
      grokVoiceReplay: { cacheDir: dir, voice: VOICE, emulateLatency: false },
    });
    config.websocket.open(socket);
    config.websocket.message(
      socket,
      JSON.stringify({ type: "actor.turn.request", text, stationRunId: "run_001", actorId: "patient_maya_johnson_v1", voiceId: VOICE }),
    );

    const start = Date.now();
    for (;;) {
      const hasError = frames.some((frame) => "json" in frame && frame.json["type"] === "voice.error");
      if (hasError) break;
      if (Date.now() - start > 10_000) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const errors = frames.flatMap((frame) => ("json" in frame) && frame.json["type"] === "voice.error" ? [frame.json] : []);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ providerId: "grok-voice", mode: "replay" });
    expect(errors[0]).toHaveProperty("requestId");
  });
});
