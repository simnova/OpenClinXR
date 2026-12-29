/**
 * Rhubarb mouth-shape letters → runtime tokens. Meanings quoted from the Rhubarb README
 * (~/.openclinxr-tools/rhubarb/README.adoc, "Mouth shapes"): A = "Closed mouth for the P,
 * B, and M sounds" (PP); B = "Slightly open mouth with clenched teeth ... K, S, T ... EE
 * sound in bee" (SS — the teeth-together sibilant, not kk); C = "Open mouth ... EH/AE"
 * (E); D = "Wide open mouth ... AA" (AA); E = "Slightly rounded mouth ... AO/ER" (OH);
 * F = "Puckered lips ... UW/OW/W" (OU); G = "Upper teeth touching the lower lip for F/V"
 * (FV); H = "long L sounds, with the tongue raised behind the upper teeth" (L); X = idle
 * (sil). The previous table (A=AA ... H=OU) encoded the misread Rhubarb table. Copied here
 * so this package does not import ui-xr.
 */
const RHUBARB_VALUE_TO_VISEME: Record<string, string> = {
  A: "PP",
  B: "SS",
  C: "E",
  D: "AA",
  E: "OH",
  F: "OU",
  G: "FV",
  H: "L",
  X: "sil",
};

const VISEME_OPENNESS: Record<string, number> = {
  rest: 0,
  sil: 0,
  closed: 0.08,
  PP: 0.08,
  teeth: 0.2,
  SS: 0.2,
  FV: 0.2,
  rounded: 0.34,
  OU: 0.34,
  wide: 0.46,
  E: 0.46,
  IH: 0.46,
  mid: 0.52,
  L: 0.52,
  open: 0.78,
  AA: 0.78,
  OH: 0.78,
};

export function phonemeSequenceForDialogue(text: string): string[] {
  const spoken = text.replace(/^[^:]+:\s*/u, "").toLowerCase();
  const sequence: string[] = [];
  for (const char of spoken) {
    if (/[aeiou]/u.test(char)) sequence.push(char);
    else if (/[bmp]/u.test(char)) sequence.push("m");
    else if (/[fv]/u.test(char)) sequence.push("f");
    else if (/[tdnlsz]/u.test(char)) sequence.push("t");
    else if (/[kgqcr]/u.test(char)) sequence.push("k");
    else if (/[wy]/u.test(char)) sequence.push("w");
    else if (/[.!?]/u.test(char)) sequence.push("sil");
  }
  return sequence.length > 0 ? sequence.slice(0, 48) : ["sil"];
}

export function visemeForPhoneme(phoneme: string): string {
  if (phoneme === "sil") return "rest";
  if (phoneme === "m") return "closed";
  if (phoneme === "f") return "teeth";
  if (phoneme === "w") return "rounded";
  if (phoneme === "a" || phoneme === "o") return "open";
  if (phoneme === "e" || phoneme === "i") return "wide";
  return "mid";
}

export function visemeForRhubarbValue(value: string): string {
  return RHUBARB_VALUE_TO_VISEME[value.toUpperCase()] ?? "sil";
}

export function visemeOpenness(viseme: string): number {
  return VISEME_OPENNESS[viseme] ?? 0.35;
}
