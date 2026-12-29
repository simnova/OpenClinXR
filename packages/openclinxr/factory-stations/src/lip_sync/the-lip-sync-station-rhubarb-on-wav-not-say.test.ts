import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stationRunners, writeLipSyncFixtureWav } from "@openclinxr/factory-stations";

/** The lip_sync registry run with the fields these tests assert on. */
type LipRunResult = {
  manifestArtifactPath: string;
  cueArtifactPath: string;
  cues: Array<{ start: number; end: number; value: string }>;
  tool: string;
  binary: string;
  speech?: { voice?: string } | undefined;
};
const runLipSync = (input: unknown, options: unknown): Promise<LipRunResult> =>
  stationRunners.lip_sync.run(input, options) as unknown as Promise<LipRunResult>;

/**
 * OBSERVABLE: runLipSync production path shells macOS `say` then afconvert then
 * Rhubarb. Direction 2026-09-02 DVA-4: Rhubarb runs on supplied wav / Grok unary
 * PCM; say is fixture-only.
 *
 * MEASURED 2026-09-02. lip_sync/run.ts:55 execFileAsync("say", ...).
 * LipSyncRunOptions is { utterance, outDir } with no wav path.
 *
 * Diagnosis header IMMUTABLE. Flip it.fails → it and append ## FIXED.
 *
 * ## FIXED (DVA-4)
 * runLipSync takes wavPath and runs Rhubarb only. macOS TTS is writeLipSyncFixtureWav.
 *
 * ## FIXED (S4)
 * A recorded single *.wav already in outDir resolves as { kind: "provided" }
 * via readdirSync in resolveLipSyncWavPath; empty outDir still throws.
 *
 * MEASURED S6 2026-09-19. runLipSyncStage has no wav producer: S4
 * resolveLipSyncWavPath consumes a recorded wav but nothing writes one
 * (no Grok TTS in tree). A deterministic PCM sine is the local unary
 * stand-in for CI/dark-factory, behind OPENCLINXR_LIP_SYNC_DETERMINISTIC_PCM=1.
 *
 * ## FIXED (S6)
 * With OPENCLINXR_LIP_SYNC_DETERMINISTIC_PCM=1, runLipSyncStage writes a
 * deterministic PCM sine wav into stageDir before resolving; without the
 * flag an empty outDir still throws. writeDeterministicLipSyncWav writes
 * 16-bit mono 22050 Hz RIFF/WAVE bytes and never shells say/afconvert.
 *
 * ## FIXED (S7)
 * runLipSyncStage and runLipSyncStation share one fallback helper
 * (resolveLipSyncWavPathAllowingDeterministicPcm): same S6 PCM sine write
 * then resolve; unflagged empty outDir still throws in both.
 *
 * Do not invoke runLipSync here — that would shell say on this machine.
 */

// Clauses (5) and (6) spawn the real rhubarb binary: 4-6 s alone on this machine, longer under
// load. The vitest 5 s default timed them out on every factory-stations push.
const RHUBARB_SPAWN_TIMEOUT_MS = 60_000;

/** Fake rhubarb binary that records its argv and writes one cue; returns its paths. */
function fakeRhubarbIn(dir: string): { fake: string; argvFile: string } {
  const argvFile = join(dir, "rhubarb-argv.json");
  const fake = join(dir, "rhubarb-fake");
  writeFileSync(fake, `#!${process.execPath}\nconst fs = require("node:fs");\nconst output = process.argv[process.argv.indexOf("-o") + 1];\nfs.writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv));\nfs.writeFileSync(output, JSON.stringify({ metadata: { duration: 1 }, mouthCues: [{ start: 0, end: 1, value: "X" }] }));\n`);
  chmodSync(fake, 0o755);
  return { fake, argvFile };
}

describe("the lip_sync station rhubarb on wav not say", () => {
  it("(0) COUNTERWEIGHT: planLipSync still names rhubarb as the baker", () => {
    const planned = stationRunners.lip_sync.plan({ actorId: "actor_a", visemeBank: "mpfb_phonemes" });
    expect(planned).toMatchObject({ plan: { bakerId: "rhubarb", tool: "rhubarb" } });
    expect(typeof runLipSync).toBe("function");
    expect(runLipSync.toString().length).toBeGreaterThan(40);
  });

  it("(1) production runLipSync spawns rhubarb on the wav and never say", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "lip-sync-spawn-"));
    const { fake, argvFile } = fakeRhubarbIn(outDir);
    const wavPath = writeLipSyncFixtureWav("hello", outDir, { mode: "deterministic-pcm" });
    vi.stubEnv("OPENCLINXR_RHUBARB_BIN", fake);
    try {
      const result = await runLipSync({ actorId: "lip_sync", visemeBank: "mpfb_phonemes" }, { utterance: "hello", outDir, wavPath });
      expect(result.tool).toBe("rhubarb");
    } finally {
      vi.unstubAllEnvs();
    }
    const argv = JSON.parse(readFileSync(argvFile, "utf8")) as string[];
    expect(argv).toContain(wavPath);
    expect(argv).not.toContain("say");
    expect(argv).not.toContain("afconvert");
  });

  it("(2) LipSyncRunOptions accepts a wav path for the baker input", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "lip-sync-wavpath-"));
    const { fake } = fakeRhubarbIn(outDir);
    vi.stubEnv("OPENCLINXR_RHUBARB_BIN", fake);
    try {
      const result = await runLipSync(
        { actorId: "lip_sync", visemeBank: "mpfb_phonemes" },
        { utterance: "hello", outDir, wavPath: "provided/voice.wav" },
      );
      expect(JSON.parse(readFileSync(result.manifestArtifactPath, "utf8"))).toMatchObject({ wavPath: "provided/voice.wav" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("(3) runLipSync with wavPath never defaults to the fixture bake", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "lip-sync-fixture-flag-"));
    const { fake } = fakeRhubarbIn(outDir);
    vi.stubEnv("OPENCLINXR_RHUBARB_BIN", fake);
    vi.stubEnv("OPENCLINXR_LIP_SYNC_FIXTURE", "1");
    try {
      const result = await runLipSync(
        { actorId: "lip_sync", visemeBank: "mpfb_phonemes" },
        { utterance: "hello", outDir, wavPath: "provided/voice.wav" },
      );
      expect(JSON.parse(readFileSync(result.manifestArtifactPath, "utf8"))).toMatchObject({ wavPath: "provided/voice.wav" });
      const emptyDir = await mkdtemp(join(tmpdir(), "lip-sync-fixture-flag-empty-"));
      await expect(
        runLipSync({ actorId: "lip_sync", visemeBank: "mpfb_phonemes" }, { utterance: "hi", outDir: emptyDir }),
      ).rejects.toThrow(/needs wavPath/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("(5) recorded *.wav already in outDir resolves as provided", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "lip-sync-outdir-wav-"));
    const dummy = await writeLipSyncFixtureWav("hello", outDir);
    delete process.env["OPENCLINXR_LIP_SYNC_FIXTURE"];
    const result = await runLipSync({ actorId: "lip_sync", visemeBank: "mpfb_phonemes" }, { utterance: "hello", outDir });
    expect(JSON.parse(readFileSync(result.manifestArtifactPath, "utf8"))).toMatchObject({ wavPath: dummy });
  }, RHUBARB_SPAWN_TIMEOUT_MS);

  it("(4) missing wavPath without fixture flag throws", async () => {
    delete process.env["OPENCLINXR_LIP_SYNC_FIXTURE"];
    delete process.env["OPENCLINXR_LIP_SYNC_DETERMINISTIC_PCM"];
    await expect(
      runLipSync({ actorId: "actor_a", visemeBank: "mpfb_phonemes" }, { utterance: "hi", outDir: "out", wavPath: "" }),
    ).rejects.toThrow(/wavPath/);
    await expect(
      runLipSync({ actorId: "actor_a", visemeBank: "mpfb_phonemes" }, { utterance: "hi", outDir: "out", fixtureWavPath: "" }),
    ).rejects.toThrow(/wavPath is required/);
  });

  it("(6) PCM flag writes a RIFF/WAVE sine so resolve finds it; unflagged still throws", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "lip-sync-pcm-"));
    const wavPath = writeLipSyncFixtureWav("hello", outDir, { mode: "deterministic-pcm" });
    // Deterministic mode returns synchronously, so it cannot shell say/afconvert.
    expect(typeof wavPath).toBe("string");
    expect(wavPath.endsWith(".wav")).toBe(true);
    expect(readFileSync(wavPath, "utf8").slice(0, 4)).toBe("RIFF");
    expect(readFileSync(wavPath, "utf8").slice(8, 12)).toBe("WAVE");
    delete process.env["OPENCLINXR_LIP_SYNC_FIXTURE"];
    const result = await runLipSync({ actorId: "lip_sync", visemeBank: "mpfb_phonemes" }, { utterance: "hello", outDir });
    expect(JSON.parse(readFileSync(result.manifestArtifactPath, "utf8"))).toMatchObject({ wavPath });
    // The deterministic-PCM flag makes an empty outDir resolve to the stand-in.
    const flagDir = await mkdtemp(join(tmpdir(), "lip-sync-pcm-flag-"));
    const { fake } = fakeRhubarbIn(flagDir);
    vi.stubEnv("OPENCLINXR_RHUBARB_BIN", fake);
    vi.stubEnv("OPENCLINXR_LIP_SYNC_DETERMINISTIC_PCM", "1");
    try {
      const flagged = await runLipSync({ actorId: "lip_sync", visemeBank: "mpfb_phonemes" }, { utterance: "hello", outDir: flagDir });
      const flaggedManifest = JSON.parse(readFileSync(flagged.manifestArtifactPath, "utf8")) as { wavPath?: string };
      expect(flaggedManifest.wavPath?.endsWith(".wav")).toBe(true);
      expect(readFileSync(flaggedManifest.wavPath as string, "utf8").slice(0, 4)).toBe("RIFF");
    } finally {
      vi.unstubAllEnvs();
    }
    // Unflagged path: empty outDir still throws.
    delete process.env["OPENCLINXR_LIP_SYNC_DETERMINISTIC_PCM"];
    const emptyDir = await mkdtemp(join(tmpdir(), "lip-sync-pcm-empty-"));
    await expect(runLipSync({ actorId: "lip_sync", visemeBank: "mpfb_phonemes" }, { utterance: "hi", outDir: emptyDir })).rejects.toThrow(/needs wavPath/);
  }, RHUBARB_SPAWN_TIMEOUT_MS);

  it("(7) PCM flag + empty outDir runs the real Rhubarb binary end to end", { timeout: 60000 }, async () => {
    // MEASURED S7 2026-09-19. Deterministic 440 Hz sine (~1.0 s) through
    // ~/.openclinxr-tools/rhubarb/rhubarb --exportFormat json returns
    // duration 1.00 s with 3 cues (X/C/X). No richness assertion.
    delete process.env["OPENCLINXR_LIP_SYNC_FIXTURE"];
    process.env["OPENCLINXR_LIP_SYNC_DETERMINISTIC_PCM"] = "1";
    try {
      const outDir = await mkdtemp(join(tmpdir(), "lip-sync-s7-e2e-"));
      const result = await runLipSync({ actorId: "lip_sync", visemeBank: "mpfb_phonemes" }, { utterance: "hello", outDir });
      expect(existsSync(result.cueArtifactPath)).toBe(true);
      expect(existsSync(result.manifestArtifactPath)).toBe(true);
      expect(Array.isArray(result.cues)).toBe(true);
      expect(result.cues.length).toBeGreaterThan(0);
    } finally {
      delete process.env["OPENCLINXR_LIP_SYNC_DETERMINISTIC_PCM"];
    }
  });

  it("(8) explicit deterministic-pcm mode returns PCM bytes synchronously; default stays async system speech", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "lip-sync-fixture-mode-"));
    const wavPath: string = writeLipSyncFixtureWav("hello", outDir, { mode: "deterministic-pcm" });
    expect(typeof wavPath).toBe("string");
    expect(wavPath).toContain("deterministic-");
    expect(wavPath.endsWith(".wav")).toBe(true);
    expect(readFileSync(wavPath, "utf8").slice(0, 4)).toBe("RIFF");
    const again = writeLipSyncFixtureWav("hello", outDir, { mode: "deterministic-pcm" });
    expect(again).toBe(wavPath);
    const flag: { mode?: "deterministic-pcm" } = { mode: "deterministic-pcm" };
    const either: string | Promise<string> = writeLipSyncFixtureWav("hello", outDir, flag);
    expect(typeof either).toBe("string");
    const blocker = join(outDir, "blocker");
    await writeFile(blocker, "fixture-mode-blocker");
    const pending: Promise<string> = writeLipSyncFixtureWav("hello", blocker);
    expect(pending instanceof Promise).toBe(true);
    await expect(pending).rejects.toThrow();
  });
});
