import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..", "..", "..");
const ARENA = path.join(REPO, "apps", "arena", "viseme-audio-clock", "grok-voice");

/** Strip comments and collapse whitespace so copies compare by code, not layout. */
function normSrc(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/\/\/.*$/gmu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function expectSnippetInFile(label: string, file: string, snippet: string): void {
  const body = normSrc(readFileSync(file, "utf8"));
  expect(body.includes(normSrc(snippet)), `${label} missing in ${path.basename(file)}`).toBe(true);
}

describe("S2 port provenance (sync with arena e60c67ee1 or fail)", () => {
  const measure = path.join(ARENA, "measure.ts");
  const record = path.join(ARENA, "scripts", "record.ts");
  const port = path.join(HERE, "live-stt-plan.ts");

  it("phone-duration table copy matches the arena source text", () => {
    const snippets = [
      `const DIPHTHONG = new Set(["AY", "EY", "OY", "AW", "OW"]);`,
      `"AA", "AE", "AH", "AO", "AW", "AY", "EH", "ER", "EY", "IH", "IY", "OW", "OY", "UH", "UW", "AX", "IX", "UX", "AXR",`,
      `const FRICATIVE = new Set(["F", "V", "S", "Z", "TH", "DH", "HH"]);`,
      `const NASAL = new Set(["M", "N", "NG"]);`,
      `const LIQUID_GLIDE = new Set(["L", "R", "W", "Y", "EL"]);`,
      `const STOP = new Set(["P", "B", "T", "D", "K", "G"]);`,
      `if (base === "SIL" || base === "SP" || base === "SPN") return 0;
       if (base === "DX" || base === "Q") return 0.5;
       if (STOP.has(base)) return 0.6;
       if (base === "CH" || base === "JH") return 1.0;
       if (base === "SH" || base === "ZH") return 1.0;
       if (FRICATIVE.has(base)) return 0.9;
       if (NASAL.has(base)) return 0.8;
       if (base === "L" || base === "R") return 0.85;
       if (LIQUID_GLIDE.has(base)) return 0.7;`,
      `let w = DIPHTHONG.has(base) ? 1.5 : 1.15;
       if (stress === "1") w *= 1.1;
       else if (stress === "0") w *= 0.8;
       return w;`,
    ];
    for (const snippet of snippets) {
      expectSnippetInFile("phone-duration", measure, snippet);
      expectSnippetInFile("phone-duration", port, snippet);
    }
  });

  it("closure predicate copy matches the arena source text", () => {
    const snippet = `const BILABIAL = new Set(["P", "B", "M"]);`;
    expectSnippetInFile("closure-predicate", measure, snippet);
    expectSnippetInFile("closure-predicate", port, snippet);
    const emission = `for (const c of opts?.closures ?? []) {
      if (c.endS <= c.startS) continue;`;
    expectSnippetInFile("closure-emission", measure, emission);
    expectSnippetInFile("closure-emission", port, emission);
  });

  it("onset-snap copy matches the arena source text", () => {
    const snippets = [
      `export const SNAP_WINDOW_S = 0.15;`,
      `export const SNAP_QUIET_RUN_S = 0.09;`,
      `export const SNAP_ZCR_ON = 0.25;`,
      `export const SNAP_ZCR_FLOOR_DB = -55;`,
      `const FRICATIVE_ONSET = new Set(["F", "V", "S", "Z", "SH", "ZH", "TH", "DH", "HH"]);`,
      `const need = Math.max(1, Math.round(quietRunS / frameS));`,
      `const gapStart = i === 0 ? 0 : (sttWords[i - 1]?.end ?? 0);`,
      `if (d <= windowS + 1e-9 && d < bestDist - 1e-9) {`,
    ];
    for (const snippet of snippets) {
      expectSnippetInFile("onset-snap", measure, snippet);
      expectSnippetInFile("onset-snap", port, snippet);
    }
  });

  it("duration-weighted split copy matches the arena source text", () => {
    const snippet = `const weights =
        opts?.split === "duration" ? phones.map((ph) => Math.max(phoneWeight(ph), 1e-6)) : null;`;
    expectSnippetInFile("duration-split", measure, snippet);
    expectSnippetInFile("duration-split", port, snippet);
  });

  it("audio-anchor derivation matches the record script's arithmetic", () => {
    const snippets = [
      `if (k > i && (prev < 0) !== (v < 0)) cross += 1;`,
      `zcr.push(cross / per);`,
      `let onsetIdx = dbs.findIndex((v) => v >= ANCHOR_THRESHOLD_DB);`,
      `if (onsetIdx < 0) onsetIdx = 0;`,
      `if (dbs[f]! >= ANCHOR_THRESHOLD_DB) lastLoud = f;`,
      `const tQuiet = lastLoud < 0 ? gapStart : Math.min(Math.max((lastLoud + 1)`,
    ];
    for (const snippet of snippets) {
      expectSnippetInFile("audio-anchor", record, snippet);
      expectSnippetInFile("audio-anchor", port, snippet);
    }
    // Frame constant adapted: record.ts frames a fixed 16 kHz decode
    // (FRAME_S = 0.01); the port frames caller-supplied samples at any rate
    // (frameS = round(sr * 0.01) / sr, identical at 16 kHz).
    expectSnippetInFile("audio-anchor", record, `* FRAME_S, gapStart), gapEnd);`);
    expectSnippetInFile("audio-anchor", port, `* frameS, gapStart), gapEnd);`);
  });
});
