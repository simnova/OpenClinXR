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

describe("player baked intake", () => {
  const player = path.join(HERE, "actor-turn-player.ts");
  it("player baked intake carries the ARPABET table rows", () => {
    const rows = [
      `P: "PP", B: "PP", M: "PP",`,
      `F: "FF", V: "FF",`,
      `TH: "TH", DH: "TH",`,
      `T: "DD", D: "DD",`,
      `K: "kk", G: "kk", NG: "kk",`,
      `CH: "CH", JH: "CH", SH: "CH", ZH: "CH",`,
      `S: "SS", Z: "SS",`,
      `N: "nn", L: "nn",`,
      `R: "RR", ER: "RR",`,
      `EH: "E", EY: "E",`,
      `IH: "I", IY: "I", Y: "I",`,
      `AO: "O", OW: "O", OY: "O",`,
      `UH: "U", UW: "U", W: "U",`,
    ];
    for (const row of rows) {
      expectSnippetInFile("arpabet-row", player, row);
    }
  });
});

