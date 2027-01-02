/**
 * Normalize learner text or an authored phrase: NFKC, case fold (upper then lower, so ss/SS and sigma forms meet),
 * strip Latin combining accents, every run of non-letter/non-number to one space, trim. Letters of any script survive.
 */
export function normalizeUtterance(text: string): string {
  return text
    .normalize("NFKC")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * @GP-R3 True when a playable line quotes one of the scenario's hidden facts:
 * both normalized the way the room normalizes learner text, then
 * whole-word containment, so a line that is the fact or embeds it is refused.
 */
export function quotesHiddenFact(line: string, hiddenFacts: readonly string[]): boolean {
  const normalizedLine = ` ${normalizeUtterance(line)} `;
  return hiddenFacts.some((fact) => {
    const normalizedFact = normalizeUtterance(fact);
    return normalizedFact !== "" && normalizedLine.includes(` ${normalizedFact} `);
  });
}
