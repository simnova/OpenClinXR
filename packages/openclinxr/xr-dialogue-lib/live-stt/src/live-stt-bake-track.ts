import { bakeLiveSttCueTrack, type SttWord } from "./live-stt-plan.js";

/** Bake a cue track from a JSON input document; returns the JSON result. */
export function bakeTrackFromJson(inputJson: string): string {
  const input = JSON.parse(inputJson) as {
    sampleRate: number;
    samplesB64: string;
    sttWords: SttWord[];
    transcript: string;
    pronunciations: Record<string, string[]>;
  };
  const bytes = Buffer.from(input.samplesB64, "base64");
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
  const result = bakeLiveSttCueTrack({
    samples,
    sampleRate: input.sampleRate,
    sttWords: input.sttWords,
    transcript: input.transcript,
    pronunciations: input.pronunciations,
  });
  return JSON.stringify(result);
}
