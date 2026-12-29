import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { startEncounterSyncFromUrl } from "@openclinxr/xr-sync-client/headset";
import { describe, expect, it } from "vitest";
import { createEncounterConnectionStatusHandler } from "./encounter-connection-status.js";

// The station status strip carries the synced connection's own line: the
// xr-sync-client forwards its room transitions (disconnected /
// reconnecting / connected) and the shell's handler feeds them into the
// session-recovery diagnostics and writes "Connection lost" / "Trying
// again" / "Back". main.ts cannot be imported (it boots the page): its
// wiring (the empty span in .status-strip, the element const, the
// onConnectionState prop) is pinned by source below, line-neutral.
const SRC = fileURLToPath(new URL(".", import.meta.url));
const MAIN = readFileSync(SRC + "main.ts", "utf8");
const MAIN_LINES_AT_BASE = 4417;
const SYNC = "?encounterSync=ws://127.0.0.1:9";
const flush = async (): Promise<void> => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

async function driveWithFakeConnection(search: string): Promise<{ el: { textContent: string | null }; emit: (state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere") => void; joined: unknown }> {
  const el: { textContent: string | null } = { textContent: "" };
  let emitState: ((state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere") => void) | undefined;
  const joined = await startEncounterSyncFromUrl({
    search,
    actorIds: () => [],
    register: () => undefined,
    play: () => undefined,
    publish: () => undefined,
    nowMs: () => 1,
    onConnectionState: createEncounterConnectionStatusHandler(el),
    connectFn: async () => ({
      sessionId: "s",
      sendIntent: async () => ({ status: "ack" }),
      onState: () => () => undefined,
      onConnectionState: (fn: (state: "connected" | "disconnected" | "reconnecting" | "signed-in-elsewhere") => void) => { emitState = fn; return () => undefined; },
      leave: async () => undefined,
    }) as never,
  });
  await flush();
  return { el, emit: (state) => { emitState?.(state); }, joined };
}

describe("the connection status follows the sync connection", () => {
  it("drop writes Connection lost, a reconnect attempt writes Trying again, recovery writes Back", async () => {
    const { el, emit } = await driveWithFakeConnection(SYNC);
    expect(el.textContent).toBe("");

    emit("disconnected");
    expect(el.textContent).toBe("Connection lost");

    emit("reconnecting");
    expect(el.textContent).toBe("Trying again");

    emit("connected");
    expect(el.textContent).toBe("Back");
  });

  it("SIGN3: a learner replaced by a newer sign-in sees the plain other-device line", async () => {
    const { el, emit } = await driveWithFakeConnection(SYNC);
    emit("signed-in-elsewhere");
    expect(el.textContent).toBe("You are signed in on another device.");
  });

  it("a connected event with no preceding outage writes nothing (no spurious Back)", async () => {
    const { el, emit } = await driveWithFakeConnection(SYNC);
    emit("connected");
    expect(el.textContent).toBe("");

    emit("disconnected");
    emit("connected");
    expect(el.textContent).toBe("Back");
  });

  it("without the encounterSync flag nothing joins and the status line stays empty", async () => {
    const { el, emit, joined } = await driveWithFakeConnection("?other=1");
    expect(joined).toBeNull();
    emit("disconnected");
    expect(el.textContent).toBe("");
  });

  it("main.ts wires the handler into the existing status strip, line-neutral", () => {
    expect(MAIN).toContain('<span id="sync-connection-status"></span>');
    expect(MAIN).toContain('requireElement<HTMLElement>("#sync-connection-status")');
    expect(MAIN).toContain("onConnectionState: createEncounterConnectionStatusHandler(syncConnectionStatus)");
    expect(MAIN).toContain('import { createEncounterConnectionStatusHandler } from "./encounter-connection-status.js";');
    expect(MAIN.split("\n").length - (MAIN.endsWith("\n") ? 1 : 0)).toBeLessThanOrEqual(MAIN_LINES_AT_BASE);
  });
});
