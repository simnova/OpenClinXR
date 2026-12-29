import { describe, expect, it } from "vitest";
import { addressTermsForRole, vocativeActorId } from "@xr-sync-client-lib/addressed-actor";

// Vocative addressee, ported from OpenCloudXR's clinical-exam-demo (llm-actor.mjs explicitAddressee):
// a role word said AS an address ("Nurse, ...", "... nurse?", "hey nurse what ...") picks that actor even
// when the learner faces someone else. A mid-sentence mention is discussion, not address, and picks nobody.
const cast = [
  { actorId: "pt", terms: addressTermsForRole("patient") },
  { actorId: "rn", terms: addressTermsForRole("nurse") },
  { actorId: "mom", terms: addressTermsForRole("parent") },
];

describe("vocativeActorId", () => {
  it.each([
    ["Nurse, what is his blood pressure?", "rn"],
    ["hey nurse: can you get vitals", "rn"],
    ["excuse me nurse - is he allergic to anything", "rn"],
    ["what are his vitals nurse", "rn"],
    ["what are his vitals, nurse?", "rn"],
    ["nurse what are his vitals", "rn"],
    ["Mom, when did the cough start?", "mom"],
  ])("%s -> %s", (text, actorId) => {
    expect(vocativeActorId(text, cast)).toBe(actorId);
  });

  it.each([
    "what did the nurse say about my pain",
    "has the nurse checked your oxygen today",
    "when did the pain start",
    "",
  ])("no address in %j", (text) => {
    expect(vocativeActorId(text, cast)).toBeUndefined();
  });

  it("a term two actors share addresses nobody", () => {
    const twoNurses = [{ actorId: "rn1", terms: addressTermsForRole("nurse") }, { actorId: "rn2", terms: addressTermsForRole("nurse_observer") }];
    expect(vocativeActorId("Nurse, can you help", twoNurses)).toBeUndefined();
  });

  it("matches whole words only", () => {
    expect(vocativeActorId("nursery rhymes help him sleep", cast)).toBeUndefined();
    expect(vocativeActorId("Momentarily, I will examine you", cast)).toBeUndefined();
  });
});
