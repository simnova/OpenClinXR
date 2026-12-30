import { describe, expect, it } from "vitest";
import { buildTryCaseInRoomUrl, isApprovedAndCompleteScenario } from "@ui-route-admin-lib/review-promotion";

describe("buildTryCaseInRoomUrl", () => {
  it("builds the room address with the case id encoded", () => {
    expect(buildTryCaseInRoomUrl("http://localhost:5173", "case_one_v1")).toBe(
      "http://localhost:5173/?scenarioId=case_one_v1",
    );
    expect(buildTryCaseInRoomUrl("https://rooms.example.org/xr/", "a b/c?d&e")).toBe(
      "https://rooms.example.org/xr/?scenarioId=a%20b%2Fc%3Fd%26e",
    );
    expect(buildTryCaseInRoomUrl("  https://rooms.example.org/xr  ", "case_one_v1")).toBe(
      "https://rooms.example.org/xr/?scenarioId=case_one_v1",
    );
  });

  it("carries only the case and a clean room address", () => {
    const base = "https://xr.example.org";
    const room = "wss://api.example.org:444/exam-room";
    const link = new URL(buildTryCaseInRoomUrl(base, "case&one", room) ?? "");
    expect([...link.searchParams]).toEqual([["scenarioId", "case&one"], ["encounterSync", room]]);
    for (const invalid of [null, "bad", "https://api.example.org/exam-room", "ws://user@host/exam-room", `${room}?key=x`, `${room}#fragment`, `${room}/other`]) {
      expect(buildTryCaseInRoomUrl(base, "case", invalid)).toBeNull();
    }
  });

  it("accepts only http and https room addresses", () => {
    expect(buildTryCaseInRoomUrl(undefined, "case_one_v1")).toBeNull();
    expect(buildTryCaseInRoomUrl("", "case_one_v1")).toBeNull();
    expect(buildTryCaseInRoomUrl("   ", "case_one_v1")).toBeNull();
    expect(buildTryCaseInRoomUrl("ftp://rooms.example.org", "case_one_v1")).toBeNull();
    expect(buildTryCaseInRoomUrl("javascript:alert(1)", "case_one_v1")).toBeNull();
    expect(buildTryCaseInRoomUrl("//rooms.example.org/xr", "case_one_v1")).toBeNull();
    expect(buildTryCaseInRoomUrl("rooms.example.org/xr", "case_one_v1")).toBeNull();
    expect(buildTryCaseInRoomUrl("not a url", "case_one_v1")).toBeNull();
  });

  it("never puts credentials, a query or a token into the room address", () => {
    expect(buildTryCaseInRoomUrl("https://user:secret@rooms.example.org", "case_one_v1")).toBeNull();
    expect(buildTryCaseInRoomUrl("https://rooms.example.org/?token=abc", "case_one_v1")).toBeNull();
    expect(buildTryCaseInRoomUrl("https://rooms.example.org/#frag", "case_one_v1")).toBeNull();
    const url = buildTryCaseInRoomUrl("https://rooms.example.org/xr", "case_one_v1");
    expect(url).not.toContain("token");
    expect(url).not.toContain("secret");
  });

  it("needs a case id", () => {
    expect(buildTryCaseInRoomUrl("https://rooms.example.org", "")).toBeNull();
    expect(buildTryCaseInRoomUrl("https://rooms.example.org", "   ")).toBeNull();
  });
});

describe("isApprovedAndCompleteScenario", () => {
  it("is true only for an approved case with all four decisions approved", () => {
    const review = { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" };
    expect(isApprovedAndCompleteScenario({ status: "approved", review })).toBe(true);
    expect(isApprovedAndCompleteScenario({ status: "draft", review })).toBe(false);
    expect(
      isApprovedAndCompleteScenario({
        status: "approved",
        review: { ...review, legal: "draft" },
      }),
    ).toBe(false);
  });
});
