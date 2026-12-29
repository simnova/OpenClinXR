import { describe, expect, it } from "vitest";
import { validateActorMovementResponse } from "@xr-station-lib/actor-movement";

const frames = 90;
function clipResponse(overrides: Record<string, unknown> = {}) {
  return {
    movementId: "raise-right-arm",
    state: "live",
    clip: {
      frames,
      fps: 30,
      tracks: {
        "upperarm01.R": Array.from({ length: frames * 3 }, () => 0),
        "wrist.R": Array.from({ length: frames * 3 }, () => 0),
      },
      checks: { passed: true, failed: [] },
    },
    ...overrides,
  };
}

describe("validateActorMovementResponse (PHY10 client receipt check)", () => {
  it("accepts a checked live clip and summarises it", () => {
    const result = validateActorMovementResponse(clipResponse());
    expect(result.summary).toMatchObject({
      movementId: "raise-right-arm",
      state: "live",
      frames,
      fps: 30,
      boneCount: 2,
      checksPassed: true,
    });
    expect(result.clip?.tracks["wrist.R"]).toHaveLength(frames * 3);
  });
  it("pending and none pass through with their reason", () => {
    expect(validateActorMovementResponse({ movementId: "wave", state: "pending" }).summary).toEqual({
      movementId: "wave",
      state: "pending",
    });
    expect(
      validateActorMovementResponse({ movementId: null, state: "none", reason: "not_an_exam_request" }).summary,
    ).toEqual({ movementId: null, state: "none", reason: "not_an_exam_request" });
  });
  it("rejects failing checks on live, bad shapes, oversize and non-finite tracks", () => {
    const failing = clipResponse();
    (failing.clip as Record<string, unknown>)["checks"] = { passed: false, failed: ["step"] };
    expect(validateActorMovementResponse(failing).summary).toMatchObject({ state: "invalid", reason: "checks_not_passed" });

    const noChecks = clipResponse();
    delete (noChecks.clip as Record<string, unknown>)["checks"];
    expect(validateActorMovementResponse(noChecks).summary.reason).toBe("checks_not_passed");

    const badTrack = clipResponse();
    (badTrack.clip.tracks as Record<string, unknown>)["wrist.R"] = [0, 0];
    expect(validateActorMovementResponse(badTrack).summary.reason).toBe("track_length_mismatch");

    const nanTrack = clipResponse();
    (nanTrack.clip.tracks as Record<string, unknown>)["wrist.R"] = Array.from({ length: frames * 3 }, () => Number.NaN);
    // JSON transport turns NaN into null; either way it is not a finite number.
    expect(validateActorMovementResponse(nanTrack).summary.state).toBe("invalid");

    expect(validateActorMovementResponse({ ...clipResponse(), pad: "x".repeat(1_000_001) }).summary).toMatchObject({
      state: "invalid",
      reason: "clip_too_large",
    });
    expect(validateActorMovementResponse("nope").summary.state).toBe("invalid");
    expect(validateActorMovementResponse({ movementId: "wave", state: "weird" }).summary.reason).toBe("state_unrecognized");
  });
  it("PHY14: a bounded translation track passes through; over-bound is invalid", () => {
    const flat = (v: number) => Array.from({ length: frames * 3 }, (_, i) => (i % 3 === 0 ? v : 0));
    const withTranslations = clipResponse();
    (withTranslations.clip as Record<string, unknown>)["translations"] = { spine03: flat(0.03) };
    const ok = validateActorMovementResponse(withTranslations);
    expect(ok.summary.state).toBe("live");
    expect(ok.clip?.translations?.["spine03"]).toHaveLength(frames * 3);
    expect(validateActorMovementResponse(clipResponse()).clip?.translations).toBeUndefined();

    const overBound = clipResponse();
    (overBound.clip as Record<string, unknown>)["translations"] = { spine03: flat(0.2) };
    expect(validateActorMovementResponse(overBound).summary).toMatchObject({
      state: "invalid",
      reason: "translation_out_of_bounds",
    });
  });
  it("accepts a saved fallback clip without checks, rejects one with failing checks", () => {
    const saved = clipResponse({ state: "fallback" });
    delete (saved.clip as Record<string, unknown>)["checks"];
    const result = validateActorMovementResponse(saved);
    expect(result.summary).toMatchObject({ state: "fallback" });

    const badSaved = clipResponse({ state: "fallback" });
    (badSaved.clip as Record<string, unknown>)["checks"] = { passed: false };
    expect(validateActorMovementResponse(badSaved).summary.reason).toBe("checks_not_passed");
  });
});
