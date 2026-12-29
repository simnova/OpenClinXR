import { describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => {
  type LifecycleHandler = (code: number, reason?: string) => void;

  class FakeRoom {
    readonly sessionId = "learner-session";
    readonly reconnectionToken = "learner-reconnect-token";
    readonly state = { toJSON: () => ({}) };
    private readonly dropHandlers: LifecycleHandler[] = [];
    private readonly errorHandlers: LifecycleHandler[] = [];
    private readonly leaveHandlers: LifecycleHandler[] = [];
    private readonly reconnectHandlers: Array<() => void> = [];

    send(): void { /* no intent traffic needed */ }
    onMessage(): void { /* no server messages needed */ }
    onStateChange(): void { /* no snapshot needed */ }
    onDrop(handler: LifecycleHandler): void { this.dropHandlers.push(handler); }
    onError(handler: LifecycleHandler): void { this.errorHandlers.push(handler); }
    onReconnect(handler: () => void): void { this.reconnectHandlers.push(handler); }
    onLeave(handler: LifecycleHandler): void { this.leaveHandlers.push(handler); }
    async leave(): Promise<void> { this.emitLeave(1000, "client leave"); }
    emitDrop(code = 1006, reason = "server stopped"): void {
      for (const handler of this.dropHandlers) handler(code, reason);
    }
    emitError(code = 1011, message = "transport failed"): void {
      for (const handler of this.errorHandlers) handler(code, message);
    }
    emitReconnect(): void {
      for (const handler of this.reconnectHandlers) handler();
    }
    emitLeave(code = 1001, reason = "server shutdown"): void {
      for (const handler of this.leaveHandlers) handler(code, reason);
    }
  }

  const rooms: FakeRoom[] = [];
  const control = { refuseAll: false };
  class FakeClient {
    async joinOrCreate(): Promise<FakeRoom> {
      if (control.refuseAll) throw new Error("join refused");
      const room = new FakeRoom();
      rooms.push(room);
      return room;
    }
    async reconnect(): Promise<FakeRoom> {
      if (control.refuseAll) throw new Error("reconnect refused");
      const room = new FakeRoom();
      rooms.push(room);
      return room;
    }
  }

  return { FakeClient, rooms, control };
});

vi.mock("@colyseus/sdk", () => ({ Client: sdk.FakeClient }));

import { connect } from "@openclinxr/xr-sync-client";

describe("sync connection state events", () => {
  it("emits disconnected then reconnecting on drop, and connected when the room reconnects", async () => {
    const connection = await connect("ws://sync.test");
    const states: string[] = [];
    const unsubscribe = connection.onConnectionState?.((state) => { states.push(state); });
    expect(states).toEqual([]);

    const room = sdk.rooms[sdk.rooms.length - 1];
    room?.emitDrop();
    expect(states).toEqual(["disconnected", "reconnecting"]);

    room?.emitReconnect();
    expect(states).toEqual(["disconnected", "reconnecting", "connected"]);

    unsubscribe?.();
    room?.emitDrop();
    expect(states).toEqual(["disconnected", "reconnecting", "connected"]);
  });

  it("emits reconnecting for a manual attempt and connected when it joins", async () => {
    const connection = await connect("ws://sync.test");
    const states: string[] = [];
    connection.onConnectionState?.((state) => { states.push(state); });

    await connection.reconnect();
    expect(states).toEqual(["reconnecting", "connected"]);
  });

  it("a refused manual attempt ends disconnected, never connected", async () => {
    const connection = await connect("ws://sync.test");
    const states: string[] = [];
    connection.onConnectionState?.((state) => { states.push(state); });

    sdk.control.refuseAll = true;
    try {
      await expect(connection.reconnect()).rejects.toThrow(/resume join failed after reconnect refusal/u);
      expect(states).toEqual(["reconnecting", "disconnected"]);
      expect(states).not.toContain("connected");
    } finally {
      sdk.control.refuseAll = false;
    }
  });

  it("a terminal leave emits disconnected without reconnecting", async () => {
    const connection = await connect("ws://sync.test");
    const states: string[] = [];
    connection.onConnectionState?.((state) => { states.push(state); });

    const room = sdk.rooms[sdk.rooms.length - 1];
    room?.emitLeave();
    expect(states).toEqual(["disconnected"]);
  });

  it("says disconnected when the automatic retries after a drop give up", async () => {
    const connection = await connect("ws://sync.test");
    const states: string[] = [];
    connection.onConnectionState?.((state) => { states.push(state); });

    const room = sdk.rooms[sdk.rooms.length - 1];
    room?.emitDrop();
    room?.emitLeave();
    expect(states).toEqual(["disconnected", "reconnecting", "disconnected"]);
  });

  it("says nothing when the learner leaves on purpose", async () => {
    const connection = await connect("ws://sync.test");
    const states: string[] = [];
    connection.onConnectionState?.((state) => { states.push(state); });

    const left = connection.leave();
    sdk.rooms[sdk.rooms.length - 1]?.emitLeave();
    await left;
    expect(states).toEqual([]);
  });
});
