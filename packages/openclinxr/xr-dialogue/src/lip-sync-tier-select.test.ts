import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ActorTurnPlan } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  type ActorTurnExecutionArtifacts,
  digestActorTurnPlan,
  playIdentityBoundActorTurn,
} from "@openclinxr/xr-dialogue";import {
  bakeLiveSttCueTrack,
} from "@xr-dialogue-lib/live-stt";
import type { SttWord } from "@xr-dialogue-lib/live-stt";

/**
 * Two-tier lip sync seam (MADR 0062, card tsk_edba82577ad9cc4a, live tier
 * card tsk_7d54a1bae1509307).
 * A turn carrying a baked track plays that track's cue times verbatim.
 * GREEN: the player accepts baker "mfa-baked" (actor-turn-player.ts) and maps
 * its ARPABET values through the baked intake; the S2 live builder port lives
 * in live-stt-plan.ts (module-internal, no new public export).
 */

const PLAN_ID = "plan_two_tier_baked_001";
const TURN_ID = "turn_two_tier_baked_001";
const ACTOR_ID = "patient_maya_johnson_v1";
const SPOKEN = "The inhaler is in my backpack.";
const AUDIO_URI = "bundle://encounter/turn_two_tier_baked_001.wav";
const AUDIO_DURATION_MS = 1_200;

/** Baked MFA-aligned cue times the exam must reproduce verbatim. */
const BAKED_AT_SECONDS = [0.12, 0.28, 0.45] as const;
const BAKED_PHONEMES = ["PP", "aa", "SS"] as const;

const ADAPTERS = {
  startAudio: () => true,
  startViseme: () => true,
  startGaze: () => true,
  startEmotion: () => true,
};

function samplePlan(): ActorTurnPlan {
  return {
    planId: PLAN_ID,
    planVersion: 1,
    turnId: TURN_ID,
    stationRunId: "run_peds",
    actorId: ACTOR_ID,
    respondingActorId: ACTOR_ID,
    turnIndex: 0,
    spokenText: SPOKEN,
    spokenTextForTts: SPOKEN,
    dialogueEmotionFrom: "neutral",
    dialogueEmotionTo: "neutral",
    somaticEmotion: null,
    eventKind: "learner_clinical_question",
    eventKindSource: "classifier",
    intensityBucket: "mid",
    ageBand: "child",
    performancePlanId: "perf_neutral_child_mid",
    facePresetId: "face.neutral",
    posePresetId: "pose_upright_child",
    gestureClipIds: [],
    prosody: { wrapTags: [], inlineTags: [], speed: 1, droppedTags: [] },
    voiceId: "mock-maya-johnson",
    languageProvenance: { fallbackUsed: false, providerId: "mock-model" },
    claimScope: "simulated_actor_behavior",
    notEvidenceFor: ["clinical_affect_inference", "empathy_score", "licensure"],
  };
}

describe("two-tier lip sync baked seam", () => {
  it("a turn carrying a baked track plays that track's cue times verbatim", () => {
    const plan = samplePlan();
    const id = { actorId: plan.actorId, turnId: plan.turnId, planDigest: digestActorTurnPlan(plan) };
    const artifacts = {
      audio: { ...id, audioUri: AUDIO_URI, durationMs: AUDIO_DURATION_MS },
      visemeCues: {
        ...id,
        baker: "mfa-baked",
        contentHash: "sha256:two-tier-baked-fixture",
        mouthCues: [
          { start: 0.12, end: 0.28, value: "P" },
          { start: 0.28, end: 0.45, value: "AA" },
          { start: 0.45, end: 0.6, value: "S" },
        ],
      },
      gaze: { ...id, gazeTargetKind: "learner_camera", gazeTargetActorId: null },
      emotion: { ...id, from: plan.dialogueEmotionFrom, to: plan.dialogueEmotionTo },
    } as unknown as ActorTurnExecutionArtifacts;
    const result = playIdentityBoundActorTurn(plan, artifacts, { adapters: ADAPTERS });
    expect(result.status).toBe("playing");
    if (result.status === "playing") {
      expect(result.viseme.cues.map((cue) => cue.atSecond)).toEqual([...BAKED_AT_SECONDS]);
      expect(result.viseme.cues.map((cue) => cue.phoneme)).toEqual([...BAKED_PHONEMES]);
    }
  });

  it("a baked track with stress-marked phones plays verbatim", () => {
    const plan = samplePlan();
    const id = { actorId: plan.actorId, turnId: plan.turnId, planDigest: digestActorTurnPlan(plan) };
    const artifacts = {
      audio: { ...id, audioUri: AUDIO_URI, durationMs: AUDIO_DURATION_MS },
      visemeCues: {
        ...id,
        baker: "mfa-baked",
        mouthCues: [
          { start: 0.1, end: 0.2, value: "F" },
          { start: 0.2, end: 0.35, value: "AE1" },
          { start: 0.35, end: 0.45, value: "T" },
        ],
      },
      gaze: { ...id, gazeTargetKind: "learner_camera", gazeTargetActorId: null },
      emotion: { ...id, from: plan.dialogueEmotionFrom, to: plan.dialogueEmotionTo },
    } as unknown as ActorTurnExecutionArtifacts;
    const result = playIdentityBoundActorTurn(plan, artifacts, { adapters: ADAPTERS });
    expect(result.status).toBe("playing");
    if (result.status === "playing") {
      expect(result.viseme.cues.map((cue) => cue.phoneme)).toEqual(["FF", "aa", "DD"]);
      expect(result.viseme.cues.map((cue) => cue.atSecond)).toEqual([0.1, 0.2, 0.35]);
    }
  });

  it("the rhubarb baker still plays its shapes verbatim", () => {
    const plan = samplePlan();
    const id = { actorId: plan.actorId, turnId: plan.turnId, planDigest: digestActorTurnPlan(plan) };
    const artifacts = {
      audio: { ...id, audioUri: AUDIO_URI, durationMs: AUDIO_DURATION_MS },
      visemeCues: {
        ...id,
        baker: "rhubarb",
        mouthCues: [{ start: 0.1, end: 0.3, value: "A" }],
      },
      gaze: { ...id, gazeTargetKind: "learner_camera", gazeTargetActorId: null },
      emotion: { ...id, from: plan.dialogueEmotionFrom, to: plan.dialogueEmotionTo },
    } as unknown as ActorTurnExecutionArtifacts;
    const result = playIdentityBoundActorTurn(plan, artifacts, { adapters: ADAPTERS });
    expect(result.status).toBe("playing");
    if (result.status === "playing") {
      expect(result.viseme.cues.map((cue) => cue.phoneme)).toEqual(["PP"]);
    }
  });
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..", "..");
const ARENA = path.join(REPO, "apps", "arena", "viseme-audio-clock", "grok-voice");

const CACHE_DIR = path.join(homedir(), ".openclinxr-cache", "grok-voice");
const HALF_FRAME_S = 0.5 / 30;

type ClipFixture = {
  clip: string;
  text: string;
  audioSha256: string;
  mp3Path: string;
  sttWords: SttWord[];
};

function loadClipFixtures(): { clips: ClipFixture[]; skippedReason: string | null } {
  if (!existsSync(CACHE_DIR)) {
    return { clips: [], skippedReason: `cache dir absent: ${CACHE_DIR}` };
  }
  const manifestPath = path.join(ARENA, "cache-manifest.json");
  const anchorsPath = path.join(ARENA, "audio-anchors.json");
  const phonesPath = path.join(ARENA, "phone-plans.json");
  if (!existsSync(manifestPath) || !existsSync(anchorsPath) || !existsSync(phonesPath)) {
    return { clips: [], skippedReason: "arena committed fixtures absent" };
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Array<{
    kind?: string; clip?: string; key?: string; text?: string; audioSha256?: string;
  }>;
  const anchors = JSON.parse(readFileSync(anchorsPath, "utf8")) as Record<string, unknown>;
  const sttByText = new Map<string, SttWord[]>();
  for (const file of readdirSync(CACHE_DIR)) {
    if (!file.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(readFileSync(path.join(CACHE_DIR, file), "utf8")) as {
        words?: Array<{ word?: string; start?: number; end?: number }>;
        text?: string;
      };
      if (parsed && Array.isArray(parsed.words) && typeof parsed.text === "string") {
        sttByText.set(
          parsed.text,
          parsed.words.map((w) => ({ word: String(w.word ?? ""), start: Number(w.start), end: Number(w.end) })),
        );
      }
    } catch {
      // Unparseable cache sidecar: no words to record, keep scanning.
    }
  }
  const clips: ClipFixture[] = [];
  for (const entry of manifest) {
    if (entry.kind !== "tts" || !entry.clip || !entry.key || !entry.text || !entry.audioSha256) continue;
    if (!(entry.clip in anchors)) continue;
    const mp3Path = path.join(CACHE_DIR, `${entry.key}.mp3`);
    if (!existsSync(mp3Path)) continue;
    const sttEntry = manifest.find(
      (m) => m.kind === "stt" && m.audioSha256 === entry.audioSha256 && typeof m.text === "string",
    );
    const sttWords = (sttEntry?.text !== undefined ? sttByText.get(sttEntry.text) : undefined)
      ?? sttByText.get(entry.text);
    if (!sttWords || sttWords.length === 0) continue;
    clips.push({ clip: entry.clip, text: entry.text, audioSha256: entry.audioSha256, mp3Path, sttWords });
  }
  if (clips.length === 0) return { clips, skippedReason: "no cached clips decoded" };
  return { clips, skippedReason: null };
}

function decodeMp3Mono16k(mp3Path: string): Float32Array {
  const raw: Buffer = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", mp3Path, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", "-f", "s16le", "-"],
    { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
  );
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const n = Math.floor(bytes.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = bytes.readInt16LE(i * 2) / 32768;
  return out;
}

describe("S2 parity counterweight (cached Grok voice fixtures, no network)", () => {
  const { clips, skippedReason } = loadClipFixtures();
  const phonesAll = JSON.parse(
    readFileSync(path.join(ARENA, "phone-plans.json"), "utf8"),
  ) as Record<string, { phones: string[] }>;
  const pronMap: Record<string, string[]> = Object.fromEntries(
    Object.entries(phonesAll).map(([k, v]) => [k, v.phones]),
  );
  const anchorsAll = JSON.parse(
    readFileSync(path.join(ARENA, "audio-anchors.json"), "utf8"),
  ) as Record<
    string,
    { closures: Array<{ wordIndex: number; phone: "P"; startS: number; endS: number }>; firstWordStartS: number; snappedStarts: number[]; energyOnsetS: number }
  >;

const GOLDEN_BAKE_CUES: Record<string, Array<[string, number, number]>> = {
  "pangram": [["DH", 0.14, 0.207314], ["AH0", 0.207314, 0.276124], ["T", 0.276124, 0.321], ["K", 0.421, 0.477872], ["W", 0.477872, 0.544223], ["IH1", 0.544223, 0.664128], ["K", 0.664128, 0.721], ["P", 0.721, 0.75], ["P", 0.75, 0.862], ["B", 0.862, 0.924769], ["EY1", 0.924769, 1.097385], ["ZH", 1.097385, 1.202], ["F", 1.282, 1.351004], ["AA1", 1.351004, 1.447993], ["K", 1.447993, 1.493996], ["S", 1.493996, 1.563], ["JH", 1.823, 1.888885], ["AH1", 1.888885, 1.97223], ["M", 1.97223, 2.024938], ["P", 2.024938, 2.064469], ["T", 2.064469, 2.124], ["IH0", 2.124, 2.176093], ["N", 2.176093, 2.214], ["DH", 2.214, 2.26356], ["AH0", 2.26356, 2.304], ["EH1", 2.425, 2.508735], ["R", 2.508735, 2.565], ["OW1", 2.725, 2.820101], ["V", 2.820101, 2.871974], ["ER0", 2.871974, 2.925], ["IY1", 3.046, 3.1577], ["CH", 3.1577, 3.246], ["TH", 3.326, 3.387012], ["IH1", 3.387012, 3.472767], ["N", 3.472767, 3.527], ["D", 3.627, 3.70489], ["AO1", 3.70489, 3.86911], ["G", 3.86911, 3.947], ["L", 4.43, 4.492302], ["UH1", 4.492302, 4.585022], ["K", 4.585022, 4.679], ["AW1", 4.679, 4.889], ["AY1", 4.96, 5.0795], ["SH", 5.0795, 5.200769], ["AW1", 5.200769, 5.383538], ["T", 5.383538, 5.45], ["F", 5.77, 5.849615], ["ER0", 5.849615, 5.951], ["HH", 5.951, 6.017982], ["IY1", 6.017982, 6.084018], ["Z", 6.084018, 6.131], ["F", 6.232, 6.313], ["OY1", 6.313, 6.4615], ["L", 6.4615, 6.538], ["D", 6.538, 6.612], ["Y", 6.612, 6.66798], ["UW1", 6.66798, 6.753], ["AH0", 6.753, 6.849987], ["G", 6.849987, 6.900197], ["EH1", 6.900197, 7.006054], ["N", 7.006054, 7.073], ["K", 7.33, 7.375899], ["R", 7.375899, 7.440923], ["IY0", 7.440923, 7.511301], ["EY1", 7.511301, 7.637524], ["T", 7.637524, 7.683423], ["IH0", 7.683423, 7.753801], ["NG", 7.753801, 7.835], ["K", 7.835, 7.922813], ["EY1", 7.922813, 8.1093], ["AA0", 8.1093, 8.21328], ["S", 8.21328, 8.315]],
  "viseme-words": [["P", 0, 0.1], ["P", 0.1, 0.177212], ["UH1", 0.177212, 0.34], ["F", 0.62, 0.786697], ["AE1", 0.786697, 1.021], ["TH", 1.25, 1.354011], ["IH1", 1.354011, 1.500205], ["NG", 1.500205, 1.592659], ["K", 1.592659, 1.662], ["T", 2.022, 2.080418], ["IH1", 2.080418, 2.203582], ["P", 2.203582, 2.262], ["K", 2.6, 2.671381], ["AO1", 2.671381, 2.821877], ["L", 2.821877, 2.923], ["CH", 3.2, 3.297592], ["EH1", 3.297592, 3.421047], ["R", 3.421047, 3.504], ["S", 3.77, 3.917159], ["ER1", 3.917159, 4.124], ["L", 4.41, 4.552671], ["AO1", 4.552671, 4.765], ["R", 5.13, 5.265035], ["EH1", 5.265035, 5.466], ["K", 5.686, 5.756718], ["AA1", 5.756718, 5.905816], ["R", 5.905816, 6.048], ["P", 6.048, 6.287], ["B", 6.287, 6.350286], ["EH1", 6.350286, 6.483714], ["D", 6.483714, 6.547], ["T", 6.82, 6.9072], ["OW1", 6.9072, 7.1585], ["P", 7.1585, 7.348], ["B", 7.348, 7.40155], ["UH1", 7.40155, 7.51445], ["K", 7.51445, 7.568]],
  "pain": [["AY1", 0.14, 0.256], ["F", 0.256, 0.35209], ["IY1", 0.35209, 0.467471], ["L", 0.467471, 0.565], ["DH", 0.565, 0.625055], ["AH0", 0.625055, 0.673], ["P", 0.673, 0.726], ["P", 0.726, 0.793475], ["EY1", 0.793475, 0.979033], ["N", 0.979033, 1.1195], ["IH1", 1.1195, 1.229014], ["Z", 1.229014, 1.3005], ["P", 1.3005, 1.372], ["B", 1.372, 1.414895], ["EH1", 1.414895, 1.505332], ["T", 1.505332, 1.548227], ["ER0", 1.548227, 1.6545], ["N", 1.6545, 1.77402], ["AW1", 1.77402, 1.937]],
  "oov": [["G", 0.161, 0.200494], ["IH1", 0.200494, 0.283759], ["V", 0.283759, 0.353], ["DH", 0.353, 0.403055], ["AH0", 0.403055, 0.5045], ["AE2", 0.5045, 0.656502], ["L", 0.656502, 0.724134], ["B", 0.724134, 0.771875], ["Y", 0.771875, 0.827572], ["UW1", 0.827572, 0.928224], ["T", 0.928224, 0.975964], ["ER0", 0.975964, 1.049166], ["AO0", 1.049166, 1.122368], ["L", 1.122368, 1.2305], ["N", 1.2305, 1.356551], ["AW1", 1.356551, 1.533]],
  "clin-01": [["SH", 0.1, 0.179912], ["IY1", 0.179912, 0.281], ["T", 0.361, 0.4058], ["EY1", 0.4058, 0.529], ["K", 0.529, 0.5738], ["S", 0.5738, 0.641], ["T", 0.762, 0.819909], ["UW1", 0.819909, 0.961], ["P", 0.961, 1.022], ["P", 1.022, 1.074551], ["AH1", 1.074551, 1.185347], ["F", 1.185347, 1.264173], ["S", 1.264173, 1.363], ["AH1", 1.363, 1.418058], ["V", 1.418058, 1.493], ["AE2", 1.493, 1.631135], ["L", 1.631135, 1.696278], ["B", 1.696278, 1.742262], ["Y", 1.742262, 1.795909], ["UW1", 1.795909, 1.892857], ["T", 1.892857, 1.938841], ["ER0", 1.938841, 2.009349], ["AO0", 2.009349, 2.079857], ["L", 2.079857, 2.145], ["EH1", 2.265, 2.329295], ["V", 2.329295, 2.375038], ["R", 2.375038, 2.41824], ["IY0", 2.41824, 2.4925], ["F", 2.4925, 2.611343], ["AO1", 2.611343, 2.739731], ["R", 2.739731, 2.826], ["AW1", 2.926, 3.135697], ["ER0", 3.135697, 3.25262], ["Z", 3.25262, 3.367]],
  "clin-02": [["P", 0, 0.15], ["M", 0.15, 0.193102], ["AY1", 0.193102, 0.282], ["CH", 0.363, 0.459149], ["EH1", 0.459149, 0.580777], ["S", 0.580777, 0.667311], ["T", 0.667311, 0.725], ["F", 0.806, 0.86623], ["IY1", 0.86623, 0.950886], ["L", 0.950886, 1.00777], ["Z", 1.00777, 1.068], ["T", 1.148, 1.216], ["AY1", 1.216, 1.403], ["T", 1.403, 1.471], ["HH", 1.511, 1.535802], ["W", 1.535802, 1.555093], ["IH1", 1.555093, 1.589954], ["N", 1.589954, 1.662], ["AY1", 1.662, 1.773], ["R", 1.773, 1.859947], ["AH1", 1.859947, 1.929815], ["N", 1.929815, 2.007], ["F", 2.007, 2.162292], ["AE1", 2.162292, 2.33418], ["S", 2.33418, 2.456472], ["T", 2.456472, 2.538]],
  "clin-03": [["DH", 0.18, 0.220055], ["AH0", 0.220055, 0.2655], ["F", 0.2655, 0.358532], ["IY1", 0.358532, 0.482969], ["V", 0.482969, 0.571501], ["ER0", 0.571501, 0.671], ["S", 0.671, 0.739948], ["T", 0.739948, 0.779913], ["AA1", 0.779913, 0.864173], ["R", 0.864173, 0.92079], ["T", 0.92079, 0.960755], ["IH0", 0.960755, 1.022035], ["D", 1.022035, 1.062], ["TH", 1.163, 1.234642], ["R", 1.234642, 1.302303], ["IY1", 1.302303, 1.433], ["N", 1.433, 1.519911], ["AY1", 1.519911, 1.637291], ["T", 1.637291, 1.679975], ["S", 1.679975, 1.754], ["AH0", 1.754, 1.804631], ["G", 1.804631, 1.831129], ["OW1", 1.831129, 1.904], ["AE1", 2.105, 2.159263], ["T", 2.159263, 2.185], ["W", 2.325, 2.355633], ["AH1", 2.355633, 2.410991], ["N", 2.410991, 2.466], ["HH", 2.466, 2.542814], ["AH1", 2.542814, 2.62267], ["N", 2.62267, 2.673171], ["D", 2.673171, 2.711047], ["ER0", 2.711047, 2.769124], ["D", 2.769124, 2.867], ["W", 2.867, 2.97257], ["AH1", 2.97257, 3.05492], ["N", 3.05492, 3.107]],
  "clin-04": [["AY1", 0.1, 0.2155], ["F", 0.2155, 0.299552], ["IY1", 0.299552, 0.397312], ["L", 0.397312, 0.5015], ["P", 0.5015, 0.544], ["B", 0.544, 0.586718], ["EH1", 0.586718, 0.676781], ["T", 0.676781, 0.719499], ["ER0", 0.719499, 0.8355], ["AE1", 0.8355, 0.969075], ["F", 0.969075, 1.028179], ["T", 1.028179, 1.067582], ["ER0", 1.067582, 1.148], ["DH", 1.148, 1.20756], ["AH0", 1.20756, 1.248], ["P", 1.248, 1.289], ["P", 1.289, 1.344685], ["AH1", 1.344685, 1.462088], ["F", 1.462088, 1.545616], ["ER0", 1.545616, 1.6755], ["P", 1.6755, 1.852], ["B", 1.852, 1.890928], ["AH1", 1.890928, 1.983], ["IH0", 1.983, 2.074], ["K", 2.114, 2.158095], ["AH1", 2.158095, 2.251063], ["M", 2.251063, 2.309857], ["Z", 2.309857, 2.383], ["P", 2.383, 2.436], ["B", 2.436, 2.509509], ["AE1", 2.509509, 2.664491], ["K", 2.664491, 2.738]],
  "clin-05": [["W", 0.08, 0.125628], ["AH0", 0.125628, 0.185595], ["L", 0.185595, 0.2515], ["DH", 0.2515, 0.30156], ["AH0", 0.30156, 0.3825], ["S", 0.3825, 0.497537], ["T", 0.497537, 0.547228], ["EH1", 0.547228, 0.651994], ["R", 0.651994, 0.72239], ["OY0", 0.72239, 0.821772], ["D", 0.821772, 0.871463], ["Z", 0.871463, 0.963], ["P", 0.963, 0.986], ["M", 0.986, 1.033475], ["EY1", 1.033475, 1.131393], ["K", 1.131393, 1.177], ["HH", 1.177, 1.236945], ["ER0", 1.236945, 1.294], ["SH", 1.294, 1.393525], ["EY1", 1.393525, 1.547842], ["K", 1.547842, 1.603957], ["IY0", 1.603957, 1.7305], ["AE1", 1.7305, 1.818467], ["N", 1.818467, 1.848486], ["D", 1.848486, 1.9015], ["HH", 1.9015, 1.986321], ["AH1", 1.986321, 2.062671], ["NG", 2.062671, 2.110956], ["G", 2.110956, 2.14717], ["R", 2.14717, 2.198472], ["IY0", 2.198472, 2.254]],
  "clin-06": [["AY1", 0.14, 0.241], ["K", 0.301, 0.368935], ["AO1", 0.368935, 0.512163], ["F", 0.512163, 0.614065], ["T", 0.614065, 0.782], ["S", 0.782, 0.926447], ["IH1", 0.926447, 0.988921], ["K", 0.988921, 1.018553], ["S", 1.018553, 1.063], ["T", 1.203, 1.254797], ["AY1", 1.254797, 1.397241], ["M", 1.397241, 1.466304], ["Z", 1.466304, 1.574], ["L", 1.574, 1.655964], ["AE1", 1.655964, 1.733299], ["S", 1.733299, 1.78832], ["T", 1.78832, 1.825], ["N", 1.885, 1.956837], ["AY1", 1.956837, 2.105], ["AE1", 2.28, 2.330315], ["N", 2.330315, 2.362135], ["D", 2.362135, 2.393], ["S", 2.393, 2.499928], ["AE1", 2.499928, 2.640382], ["T", 2.640382, 2.737], ["AH1", 2.737, 2.86196], ["P", 2.86196, 2.907]],
  "clin-07": [["SH", 0.08, 0.142252], ["IY1", 0.142252, 0.2505], ["F", 0.2505, 0.346126], ["IH1", 0.346126, 0.439069], ["N", 0.439069, 0.497848], ["IH0", 0.497848, 0.565443], ["SH", 0.565443, 0.638916], ["T", 0.638916, 0.693], ["DH", 0.693, 0.743055], ["AH0", 0.743055, 0.804], ["IH0", 0.804, 0.894371], ["N", 0.894371, 0.955563], ["HH", 0.955563, 1.024404], ["EY1", 1.024404, 1.150613], ["L", 1.150613, 1.215629], ["ER0", 1.215629, 1.286], ["T", 1.367, 1.426377], ["W", 1.426377, 1.495649], ["AY1", 1.495649, 1.658935], ["S", 1.658935, 1.748], ["D", 1.789, 1.83094], ["EY1", 1.83094, 1.946276], ["L", 1.946276, 2.005692], ["IY0", 2.005692, 2.1], ["F", 2.1, 2.199725], ["ER0", 2.199725, 2.2755], ["S", 2.2755, 2.350157], ["EH1", 2.350157, 2.448766], ["V", 2.448766, 2.518923], ["AH0", 2.518923, 2.590638], ["N", 2.590638, 2.683], ["D", 2.683, 2.774333], ["EY1", 2.774333, 2.943], ["Z", 2.943, 3.035]],
  "clin-08": [["P", 0, 0.15], ["M", 0.15, 0.193102], ["AY1", 0.193102, 0.282], ["TH", 0.4, 0.486029], ["R", 0.486029, 0.567279], ["OW1", 0.567279, 0.7655], ["HH", 0.7655, 0.894895], ["ER1", 0.894895, 1.019842], ["T", 1.019842, 1.079105], ["S", 1.079105, 1.168], ["AE1", 1.269, 1.316942], ["N", 1.316942, 1.347261], ["D", 1.347261, 1.38], ["M", 1.38, 1.42298], ["AY1", 1.42298, 1.5515], ["N", 1.5515, 1.679343], ["OW1", 1.679343, 1.818239], ["Z", 1.818239, 1.924], ["IH1", 1.924, 2.001328], ["Z", 2.001328, 2.065], ["S", 2.065, 2.158402], ["T", 2.158402, 2.200671], ["AH1", 2.200671, 2.289786], ["F", 2.289786, 2.353189], ["IY0", 2.353189, 2.418]],
  "clin-09": [["T", 0.14, 0.190737], ["EY1", 0.190737, 0.330263], ["K", 0.330263, 0.431], ["S", 0.431, 0.555382], ["L", 0.555382, 0.625632], ["OW1", 0.625632, 0.811], ["P", 0.811, 0.862], ["B", 0.862, 0.915289], ["R", 0.915289, 0.990782], ["EH1", 0.990782, 1.103133], ["TH", 1.103133, 1.183066], ["S", 1.183066, 1.263], ["W", 1.323, 1.352564], ["IH1", 1.352564, 1.40599], ["TH", 1.40599, 1.454], ["DH", 1.454, 1.50356], ["AH0", 1.50356, 1.564], ["S", 1.564, 1.663859], ["P", 1.663859, 1.717099], ["EY1", 1.717099, 1.863507], ["S", 1.863507, 1.943366], ["ER0", 1.943366, 2.025], ["EH1", 2.206, 2.289583], ["V", 2.289583, 2.34905], ["R", 2.34905, 2.405212], ["IY0", 2.405212, 2.503], ["P", 2.503, 2.546], ["M", 2.546, 2.602081], ["AO1", 2.602081, 2.690759], ["R", 2.690759, 2.750345], ["N", 2.750345, 2.806426], ["IH0", 2.806426, 2.870919], ["NG", 2.870919, 2.927]],
  "clin-10": [["K", 0.06, 0.091745], ["AE1", 0.091745, 0.158674], ["N", 0.158674, 0.2515], ["AY1", 0.2515, 0.336], ["S", 0.336, 0.408257], ["T", 0.408257, 0.447095], ["IH1", 0.447095, 0.528979], ["L", 0.528979, 0.592], ["P", 0.592, 0.624], ["P", 0.624, 0.659032], ["L", 0.659032, 0.708661], ["EY1", 0.708661, 0.8075], ["S", 0.8075, 0.91209], ["AA1", 0.91209, 1.055582], ["K", 1.055582, 1.123642], ["ER0", 1.123642, 1.2485], ["AE1", 1.2485, 1.323263], ["T", 1.323263, 1.379], ["S", 1.379, 1.474228], ["K", 1.474228, 1.517714], ["UW1", 1.517714, 1.609396], ["L", 1.609396, 1.671], ["T", 1.712, 1.756721], ["AH0", 1.756721, 1.825294], ["D", 1.825294, 1.870016], ["EY1", 1.870016, 1.993]],
};

  if (skippedReason !== null || clips.length === 0) {
    it(`SKIPPED parity: ${skippedReason ?? "no cached clips"} (clean-clone CI stays green)`, () => {
      expect(skippedReason ?? "no cached clips").toBeTruthy();
    });
    return;
  }

  it(`derives committed anchors from cached audio (${clips.length} clips)`, () => {
    expect(clips.length).toBeGreaterThan(0);
    for (const { clip, text, sttWords, mp3Path } of clips) {
      const committed = anchorsAll[clip]!;
      const { anchors } = bakeLiveSttCueTrack({
        samples: decodeMp3Mono16k(mp3Path),
        sampleRate: 16000,
        sttWords,
        transcript: text,
        pronunciations: pronMap,
      });
      expect(anchors.thresholdDb).toBe(-40);
      expect(anchors.energyOnsetS).toBe(committed.energyOnsetS);
      expect(anchors.firstWordStartS).toBeCloseTo(committed.firstWordStartS, 3);
      expect(anchors.snappedStarts).toHaveLength(committed.snappedStarts.length);
      anchors.snappedStarts.forEach((s, i) => {
        expect(s, `${clip} word ${i}`).toBeCloseTo(committed.snappedStarts[i]!, 3);
      });
      expect(anchors.closures).toEqual(committed.closures);
    }
  });

  it("per-phone onsets match the golden bake within 0.5 frame", () => {
    // Golden cues captured from bakeLiveSttCueTrack itself (which builds its
    // plan through the now-unpublished buildPhonePlan): phones and onsets
    // are pinned against the golden, and word anchors against the committed
    // anchors in the case above.
    for (const { clip, text, sttWords, mp3Path } of clips) {
      const decoded = decodeMp3Mono16k(mp3Path);
      const actual = bakeLiveSttCueTrack({
        samples: decoded,
        sampleRate: 16000,
        sttWords,
        transcript: text,
        pronunciations: pronMap,
      });
      expect(actual.mismatches, `${clip} live mismatches`).toEqual([]);
      expect(actual.oovWords, `${clip} live oov`).toEqual([]);
      const golden = GOLDEN_BAKE_CUES[clip]!;
      expect(actual.cues, `${clip} cue count`).toHaveLength(golden.length);
      actual.cues.forEach((cue, i) => {
        const [phone, startS, endS] = golden[i]!;
        expect(cue.phone, `${clip} phone ${i}`).toBe(phone);
        expect(Math.abs(cue.startS - startS!), `${clip} onset ${i}`).toBeLessThanOrEqual(HALF_FRAME_S);
        expect(Math.abs(cue.endS - endS!), `${clip} end ${i}`).toBeLessThanOrEqual(HALF_FRAME_S);
      });
    }
  });
});
