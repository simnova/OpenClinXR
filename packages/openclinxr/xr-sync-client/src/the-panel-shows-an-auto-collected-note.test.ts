import { describe, expect, it } from "vitest";
import { type EncounterSyncEvidence, startEncounterSyncFromUrl } from "@openclinxr/xr-sync-client/headset";

// C45 RED: the panel sends the typed-but-unsubmitted note as a note-draft intent during the note phase (from render, one per changed text),
//   compares the text with the last ACKED draft (never the last sent), sends no second draft while one is in flight, backs off the same text after a
//   rate-limit or transport failure, and shows "Note auto-collected at time end, N characters" when the room's noteSource is "draft".
type Handler = (event: { preventDefault?: () => void }) => void;
class FakeElement {
  id = ""; value = ""; type = ""; placeholder = ""; disabled = false; hidden = false;
  children: FakeElement[] = [];
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  handlers = new Map<string, Handler[]>();
  private text: string | null = "";
  constructor(readonly tag: string) {}
  get textContent(): string | null { return this.text; }
  set textContent(value: string | null) { this.text = value; this.children = []; }
  appendChild(child: FakeElement): FakeElement { this.children.push(child); return child; }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  addEventListener(type: string, fn: Handler): void { this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]); }
  find(id: string): FakeElement | undefined { return this.id === id ? this : this.children.map((child) => child.find(id)).find((found) => found !== undefined); }
}
const fakeDoc = { createElement: (tag: string) => new FakeElement(tag) };
const flush = async (): Promise<void> => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const SNAP = {
  serverTick: 1, phase: "note", phaseRemainingS: 100, turnId: 0, turnOwner: "none", learners: {},
  actors: { p: { id: "p", displayName: "Robert Hayes", role: "patient" } },
  topicMenu: [], noteStatus: "none", noteChars: 0,
};
const NOTE = "Chest pressure for two hours, radiating to the left arm.";
type Reply = "ack" | "rate-limited" | "invalid" | "too-long" | "transport" | "pending";

async function joined(replyFor: (call: number, text: string) => Reply) {
  const parent = new FakeElement("div");
  const drafts: string[] = [];
  const otherKinds: string[] = [];
  const pendingResolvers: Array<(r: unknown) => void> = [];
  let now = 0;
  let stateListener: ((s: unknown) => void) | undefined;
  await startEncounterSyncFromUrl({
    search: "?encounterSync=ws://127.0.0.1:9",
    actorIds: () => ["p"],
    register: () => undefined,
    play: () => undefined,
    publish: (_e: EncounterSyncEvidence) => undefined,
    nowMs: () => now,
    utteranceBox: { doc: fakeDoc, parent },
    noteText: () => text,
    connectFn: async () => ({
      sessionId: "s",
      sendIntent: async (kind: string, payload: Record<string, unknown>) => {
        if (kind !== "note-draft") { otherKinds.push(kind); return { status: "ack", seq: 1, serverTs: 0, rttMs: 1 }; }
        const sent = String(payload["text"] ?? "");
        drafts.push(sent);
        const reply = replyFor(drafts.length, sent);
        if (reply === "transport") throw new Error("intent 1 timed out after 5000ms");
        if (reply === "pending") return new Promise((resolve) => { pendingResolvers.push(resolve); });
        if (reply === "rate-limited") return { status: "reject", reason: "draft-rate-limited", seq: 1 };
        if (reply === "too-long") return { status: "reject", reason: "note-too-long", seq: 1 };
        if (reply === "invalid") return { status: "reject", reason: "invalid-note", seq: 1 };
        return { status: "ack", seq: 1, serverTs: 0, rttMs: 1 };
      },
      onState: (fn: (s: unknown) => void) => { stateListener = fn; return () => undefined; },
      leave: async () => undefined,
    }) as never,
  } as never);
  const el = (id: string): FakeElement => parent.find(id) as FakeElement;
  const snapshot = async (s: unknown): Promise<void> => { stateListener?.(s); await flush(); };
  return { el, drafts, otherKinds, pendingResolvers, advance: (milliseconds: number) => { now += milliseconds; }, snapshot };
}
let text = "";

describe("the panel sends the unsubmitted note as a draft and shows the auto-collected line (C45)", () => {
  it("sends one note-draft with the text in the note phase and none while the text is unchanged and acked", async () => {
    text = NOTE;
    const { drafts, snapshot } = await joined(() => "ack");
    await snapshot({ ...SNAP, phase: "encounter" });
    expect(drafts).toEqual([]);
    await snapshot(SNAP);
    expect(drafts).toEqual([NOTE]);
    await snapshot({ ...SNAP, phaseRemainingS: 99 });
    await snapshot({ ...SNAP, phaseRemainingS: 98 });
    expect(drafts).toEqual([NOTE]);
    text = `${NOTE} Denies nausea.`;
    await snapshot({ ...SNAP, phaseRemainingS: 97 });
    expect(drafts).toEqual([NOTE, `${NOTE} Denies nausea.`]);
  });

  it("sends nothing before the learner types and nothing outside the note phase", async () => {
    text = "";
    const { drafts, snapshot } = await joined(() => "ack");
    await snapshot(SNAP);
    expect(drafts).toEqual([]);
    text = NOTE;
    await snapshot({ ...SNAP, phase: "closed" });
    expect(drafts).toEqual([]);
  });

  it("backs the same rate-limited draft off for 2 s, then 4 s, and resets to 2 s after an ack", async () => {
    text = NOTE;
    const { advance, drafts, snapshot } = await joined((call) => ([1, 2, 4].includes(call) ? "rate-limited" : "ack"));
    await snapshot(SNAP);
    expect(drafts).toEqual([NOTE]);
    await snapshot({ ...SNAP, phaseRemainingS: 99 });
    advance(1_999);
    await snapshot({ ...SNAP, phaseRemainingS: 98 });
    expect(drafts).toEqual([NOTE]);
    advance(1);
    await snapshot({ ...SNAP, phaseRemainingS: 97 });
    expect(drafts).toEqual([NOTE, NOTE]);
    advance(3_999);
    await snapshot({ ...SNAP, phaseRemainingS: 96 });
    expect(drafts).toEqual([NOTE, NOTE]);
    advance(1);
    await snapshot({ ...SNAP, phaseRemainingS: 95 });
    expect(drafts).toEqual([NOTE, NOTE, NOTE]);

    await snapshot({ ...SNAP, stationId: "station-2", phaseRemainingS: 94 });
    expect(drafts).toEqual([NOTE, NOTE, NOTE, NOTE]);
    advance(1_999);
    await snapshot({ ...SNAP, stationId: "station-2", phaseRemainingS: 93 });
    expect(drafts).toEqual([NOTE, NOTE, NOTE, NOTE]);
    advance(1);
    await snapshot({ ...SNAP, stationId: "station-2", phaseRemainingS: 92 });
    expect(drafts).toEqual([NOTE, NOTE, NOTE, NOTE, NOTE]);
  });

  it("backs a same-text transport failure off for 2 s but sends changed text immediately", async () => {
    text = NOTE;
    const { advance, drafts, snapshot } = await joined((call) => (call === 1 ? "transport" : "ack"));
    await snapshot(SNAP);
    await snapshot({ ...SNAP, phaseRemainingS: 99 });
    advance(1_999);
    await snapshot({ ...SNAP, phaseRemainingS: 98 });
    expect(drafts).toEqual([NOTE]);
    text = `${NOTE} Denies nausea.`;
    await snapshot({ ...SNAP, phaseRemainingS: 97 });
    expect(drafts).toEqual([NOTE, `${NOTE} Denies nausea.`]);
  });

  it("caps repeated same-text retry delays at 30 s", async () => {
    text = NOTE;
    const { advance, drafts, snapshot } = await joined(() => "rate-limited");
    await snapshot(SNAP);
    for (const delay of [2_000, 4_000, 8_000, 16_000]) {
      advance(delay);
      await snapshot({ ...SNAP, phaseRemainingS: 99 });
    }
    expect(drafts).toHaveLength(5);
    advance(29_999);
    await snapshot({ ...SNAP, phaseRemainingS: 98 });
    expect(drafts).toHaveLength(5);
    advance(1);
    await snapshot({ ...SNAP, phaseRemainingS: 97 });
    expect(drafts).toHaveLength(6);
  });

  it("sends no second draft while one is in flight, then the settled result decides", async () => {
    text = NOTE;
    const { drafts, pendingResolvers, snapshot } = await joined((call) => (call === 1 ? "pending" : "ack"));
    await snapshot(SNAP);
    text = `${NOTE} More.`;
    await snapshot({ ...SNAP, phaseRemainingS: 99 });
    await snapshot({ ...SNAP, phaseRemainingS: 98 });
    expect(drafts).toEqual([NOTE]);
    pendingResolvers[0]?.({ status: "ack", seq: 1, serverTs: 0, rttMs: 1 });
    await flush();
    await snapshot({ ...SNAP, phaseRemainingS: 97 });
    expect(drafts).toEqual([NOTE, `${NOTE} More.`]);
  });

  it("text cleared (rejected, the room drops the held draft) and retyped identically is sent again", async () => {
    text = NOTE;
    const { drafts, snapshot } = await joined((_call, sent) => (sent === "" ? "invalid" : "ack"));
    await snapshot(SNAP);
    text = "";
    await snapshot({ ...SNAP, phaseRemainingS: 99 });
    text = NOTE;
    await snapshot({ ...SNAP, phaseRemainingS: 98 });
    expect(drafts).toEqual([NOTE, "", NOTE]);
  });

  it("a rejected or failed draft never shows a refusal line", async () => {
    text = NOTE;
    const { el, snapshot } = await joined((call) => (call === 1 ? "rate-limited" : "transport"));
    await snapshot(SNAP);
    expect(el("room-refusal").textContent).toBe("");
    await snapshot({ ...SNAP, phaseRemainingS: 99 });
    expect(el("room-refusal").textContent).toBe("");
  });

  it("shows 'Note auto-collected at time end, N characters' for source draft and the accepted line for explicit", async () => {
    text = NOTE;
    const { el, snapshot } = await joined(() => "ack");
    await snapshot({ ...SNAP, phase: "closed", noteStatus: "submitted", noteChars: NOTE.length, noteSource: "draft" });
    expect(el("room-note-status").textContent).toBe(`Note auto-collected at time end, ${NOTE.length} characters`);
    await snapshot({ ...SNAP, phase: "closed", noteStatus: "submitted", noteChars: 12, noteSource: "explicit" });
    expect(el("room-note-status").textContent).toBe("Note accepted, 12 characters");
    await snapshot({ ...SNAP, phase: "closed", noteStatus: "submitted", noteChars: 7 });
    expect(el("room-note-status").textContent).toBe("Note accepted, 7 characters");
    await snapshot({ ...SNAP, phase: "closed", noteStatus: "none", noteChars: 0, noteSource: "draft" });
    expect(el("room-note-status").textContent).toBe("");
  });

  it("tells the learner when only the last version that fitted was collected", async () => {
    const { el, snapshot } = await joined(() => "ack");
    await snapshot({ ...SNAP, phase: "closed", noteStatus: "submitted", noteChars: 40, noteSource: "draft-cut-short" });
    expect(el("room-note-status").textContent).toBe("Your last text was too long. The last version that fitted was collected, 40 characters");
  });

  it.each([
    { name: "no version has fitted", first: undefined, next: undefined },
    { name: "the version that fitted was deleted", first: "", next: undefined },
    { name: "the version that fitted belongs to the station before", first: undefined, next: { stationId: "next" } },
  ])("promises nothing when $name", async ({ first, next }) => {
    const long = NOTE.repeat(200);
    const { el, snapshot } = await joined((_call, sent) => {
      if (sent === long) return "too-long";
      return sent === "" ? "invalid" : "ack";
    });
    if (first !== undefined || next) {
      text = NOTE;
      await snapshot(SNAP);
    }
    if (first !== undefined) {
      text = first;
      await snapshot(SNAP);
    }
    text = long;
    await snapshot({ ...SNAP, ...next });
    expect(el("room-note-warning").textContent).toBe("Your note is too long to be auto-collected. Shorten it before time runs out.");
  });

  it("warns until the oversized draft is corrected, even after a valid draft", async () => {
    text = NOTE;
    const { drafts, el, snapshot } = await joined((call) => call === 2 ? "too-long" : "ack");
    await snapshot(SNAP);
    const warning = el("room-note-warning");
    expect(warning.textContent).toBe("");
    text = NOTE.repeat(200);
    await snapshot(SNAP);
    expect(warning.textContent).toBe("Your note is too long. Shorten it, or only the last version that fitted will be collected when time runs out.");
    await snapshot({ ...SNAP, phaseRemainingS: 99 });
    expect(warning.textContent).toContain("Shorten");
    expect(el("room-refusal").textContent).toBe("");
    expect(drafts).toEqual([NOTE, text]);
    text = NOTE;
    await snapshot(SNAP);
    expect(warning.textContent).toBe("");
    expect(drafts).toEqual([NOTE, NOTE.repeat(200), NOTE]);
  });

  it("keeps the warning up while the learner types past the limit, and shows it even if every reply is late", async () => {
    text = NOTE.repeat(200);
    const { el, pendingResolvers, snapshot } = await joined(() => "pending");
    const warning = el("room-note-warning");
    await snapshot(SNAP);
    for (let turn = 0; turn < 3; turn += 1) {
      text += " more";
      pendingResolvers[turn]?.({ status: "reject", reason: "note-too-long", seq: 1 });
      await flush();
      expect(warning.textContent).toContain("Shorten");
      await snapshot(SNAP);
      expect(warning.textContent).toContain("Shorten");
    }
  });

  it("warns only when the note is too long", async () => {
    text = NOTE;
    const { el, snapshot } = await joined(() => "invalid");
    await snapshot(SNAP);
    expect(el("room-note-warning").textContent).toBe("");
  });

  it("warns at the next station after an accepted note", async () => {
    text = NOTE.repeat(200);
    const { el, snapshot } = await joined(() => "too-long");
    await snapshot({ ...SNAP, noteStatus: "submitted", noteChars: 12 });
    expect(el("room-note-warning").textContent).toBe("");
    await snapshot({ ...SNAP, stationId: "next" });
    expect(el("room-note-warning").textContent).toContain("Shorten");
  });

  it.each(["edit", "submission", "phase exit", "station change"])("ignores a late oversized reply after %s", async (change) => {
    text = NOTE.repeat(200);
    const { el, pendingResolvers, snapshot } = await joined(() => "pending");
    await snapshot(SNAP);
    if (change === "edit") text = NOTE;
    if (change === "submission") await snapshot({ ...SNAP, noteStatus: "submitted", noteChars: 12 });
    if (change === "phase exit") {
      await snapshot({ ...SNAP, phase: "closed" });
      await snapshot(SNAP);
    }
    if (change === "station change") await snapshot({ ...SNAP, stationId: "next" });
    pendingResolvers[0]?.({ status: "reject", reason: "note-too-long", seq: 1 });
    await flush();
    expect(el("room-note-warning").textContent).toBe("");
    if (change === "submission") expect(el("room-note-status").textContent).toBe("Note accepted, 12 characters");
  });

  it("clears the warning on submission, phase exit or station change", async () => {
    for (const next of [{ noteStatus: "submitted" }, { phase: "closed" }, { stationId: "next" }]) {
      text = NOTE.repeat(200);
      const { el, snapshot } = await joined((call) => call === 1 ? "too-long" : "ack");
      await snapshot(SNAP);
      expect(el("room-note-warning").textContent).toContain("Shorten");
      await snapshot({ ...SNAP, ...next });
      expect(el("room-note-warning").textContent).toBe("");
    }
  });

  it("an invalid-note or note-too-long reject is final until the text changes: sent once, then not again on later snapshots (C45 fix)", async () => {
    for (const reply of ["invalid", "too-long"] as const) {
      text = NOTE;
      const { drafts, snapshot } = await joined((_call, sent) => (sent === NOTE ? reply : "ack"));
      await snapshot(SNAP);
      await snapshot({ ...SNAP, phaseRemainingS: 99 });
      await snapshot({ ...SNAP, phaseRemainingS: 98 });
      await snapshot({ ...SNAP, phaseRemainingS: 97 });
      expect(drafts).toEqual([NOTE]);
      text = `${NOTE} Shorter.`;
      await snapshot({ ...SNAP, phaseRemainingS: 96 });
      expect(drafts).toEqual([NOTE, `${NOTE} Shorter.`]);
      await snapshot({ ...SNAP, phaseRemainingS: 95 });
      expect(drafts).toEqual([NOTE, `${NOTE} Shorter.`]);
    }
  });

  it("a station rotation and a visit to the lobby each reset the acked draft: the same text is sent again in the next note phase (C45 fix)", async () => {
    text = NOTE;
    const { drafts, snapshot } = await joined(() => "ack");
    await snapshot({ ...SNAP, stationId: "station-1" });
    expect(drafts).toEqual([NOTE]);
    await snapshot({ ...SNAP, stationId: "station-1", phase: "closed", noteStatus: "submitted", noteChars: NOTE.length, noteSource: "draft" });
    await snapshot({ ...SNAP, stationId: "station-2", phase: "doorway" });
    await snapshot({ ...SNAP, stationId: "station-2" });
    expect(drafts).toEqual([NOTE, NOTE]);
    await snapshot({ ...SNAP, stationId: "station-2", phaseRemainingS: 99 });
    expect(drafts).toEqual([NOTE, NOTE]);
    await snapshot({ ...SNAP, stationId: "", phase: "" });
    await snapshot({ ...SNAP, stationId: "station-3" });
    expect(drafts).toEqual([NOTE, NOTE, NOTE]);
  });

  it("a station change inside the note phase (no intermediate phase seen) also resets the acked draft (C45 fix)", async () => {
    text = NOTE;
    const { drafts, snapshot } = await joined(() => "ack");
    await snapshot({ ...SNAP, stationId: "station-1" });
    await snapshot({ ...SNAP, stationId: "station-2" });
    expect(drafts).toEqual([NOTE, NOTE]);
  });
});
