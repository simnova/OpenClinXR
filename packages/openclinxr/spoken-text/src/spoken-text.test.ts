import { normalizeUtterance, quotesHiddenFact } from "@openclinxr/spoken-text";
import { expect, it } from "vitest";

it("compares words, not capitals, accents or punctuation", () => {
  expect(normalizeUtterance("  Où est-ce?  ")).toBe("ou est ce");
  expect(normalizeUtterance("???")).toBe("");
});

it("finds a whole hidden fact inside a line, and nothing for part of a word or a blank fact", () => {
  expect(quotesHiddenFact("Well, my FATHER had a heart-attack.", ["father had a heart attack"])).toBe(true);
  expect(quotesHiddenFact("I am a nonsmoker.", ["smoker", " "])).toBe(false);
});
