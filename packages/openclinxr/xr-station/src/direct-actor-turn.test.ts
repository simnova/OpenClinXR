import { describe, expect, it, vi } from "vitest";
import type { StationApiClient } from "./api-client.js";
import { sendDirectActorUtterance } from "./direct-actor-turn.js";

const frames = 90;
function liveMovementResponse() {
  return {
    movementId: "raise-right-arm",
    state: "live",
    clip: {
      frames,
      fps: 30,
      tracks: { "wrist.R": Array.from({ length: frames * 3 }, () => 0) },
      checks: { passed: true, failed: [] },
    },
  };
}

function fakeClient(overrides: Partial<StationApiClient> = {}): Pick<StationApiClient, "requestActorResponse" | "getActorMovement"> {
  return {
    requestActorResponse: vi.fn(async () => ({
      response: { text: "Of course, like this." },
      movement: { id: "raise-right-arm", refId: "mv_1", state: "pending" },
    })),
    getActorMovement: vi.fn(async () => liveMovementResponse()),
    ...overrides,
  } as Pick<StationApiClient, "requestActorResponse" | "getActorMovement">;
}

describe("sendDirectActorUtterance (PHY10)", () => {
  it("speaks the reply before fetching the movement, then checks the clip", async () => {
    const order: string[] = [];
    const client = fakeClient({
      getActorMovement: vi.fn(async () => {
        order.push("fetch-movement");
        return liveMovementResponse();
      }) as never,
    });
    const result = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      speak: async ({ caption }) => {
        order.push(`speak:${caption}`);
      },
    });
    expect(order).toEqual(["speak:Of course, like this.", "fetch-movement"]);
    expect(result.caption).toBe("Of course, like this.");
    expect(result.movement).toMatchObject({ movementId: "raise-right-arm", state: "live", checksPassed: true });
    expect(result.movementStatusLine).toContain("Movement raise-right-arm: live");
    expect(result.movementStatusLine).toContain("checks passed");
  });

  it("the movement fetch waits for a slow speak path (reply never waits on movement)", async () => {
    let releaseSpeak: (() => void) | undefined;
    const speakGate = new Promise<void>((resolve) => {
      releaseSpeak = resolve;
    });
    const getActorMovement = vi.fn(async () => liveMovementResponse());
    const client = fakeClient({ getActorMovement: getActorMovement as never });
    const pending = sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      speak: () => speakGate,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getActorMovement).not.toHaveBeenCalled();
    releaseSpeak?.();
    const result = await pending;
    expect(getActorMovement).toHaveBeenCalledTimes(1);
    expect(result.movement.state).toBe("live");
  });

  it("normal question: no ref, no fetch, movement none with reason", async () => {
    const getActorMovement = vi.fn(async () => liveMovementResponse());
    const client = fakeClient({
      requestActorResponse: vi.fn(async () => ({
        response: { text: "It started this morning." },
        movement: { id: null, refId: null, state: "none", reason: "not_an_exam_request" },
      })) as never,
      getActorMovement: getActorMovement as never,
    });
    const result = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "when did the pain start?",
      atSecond: 12,
      speak: () => undefined,
    });
    expect(getActorMovement).not.toHaveBeenCalled();
    expect(result.movement).toEqual({ movementId: null, state: "none", reason: "not_an_exam_request" });
    expect(result.movementStatusLine).toBe("Movement none: none (not_an_exam_request)");
  });

  it("fetch failure and invalid clip are summarised, not thrown", async () => {
    const client = fakeClient({
      getActorMovement: vi.fn(async () => {
        throw new Error("network down");
      }) as never,
    });
    const failed = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      speak: () => undefined,
    });
    expect(failed.movement).toMatchObject({ state: "invalid", reason: "movement_fetch_failed" });

    const badClient = fakeClient({
      getActorMovement: vi.fn(async () => ({ movementId: "raise-right-arm", state: "live", clip: { frames: 1 } })) as never,
    });
    const invalid = await sendDirectActorUtterance({
      client: badClient,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      speak: () => undefined,
    });
    expect(invalid.movement.state).toBe("invalid");
  });
});
