import { describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => {
  type MessageHandler = (message: unknown) => void;
  type LifecycleHandler = (code: number, reason?: string) => void;

  class FakeRoom {
    readonly sessionId = "learner-session";
    readonly reconnectionToken = "learner-reconnect-token";
    readonly state = { toJSON: () => ({}) };
    private readonly messages = new Map<string, MessageHandler>();
    private readonly dropHandlers: LifecycleHandler[] = [];
    private readonly errorHandlers: LifecycleHandler[] = [];
    private readonly leaveHandlers: LifecycleHandler[] = [];
    private readonly reconnectHandlers: Array<() => void> = [];

    send(): void { /* the pending intent deliberately receives no reply */ }
    onMessage(type: string, handler: MessageHandler): void { this.messages.set(type, handler); }
    onStateChange(): void { /* no snapshot needed */ }
    onDrop(handler: LifecycleHandler): void { this.dropHandlers.push(handler); }
    onError(handler: LifecycleHandler): void { this.errorHandlers.push(handler); }
    onReconnect(handler: () => void): void { this.reconnectHandlers.push(handler); }
    onLeave(handler: LifecycleHandler): void { this.leaveHandlers.push(handler); }
    async leave(): Promise<void> { this.emitLeave(1000, "client leave"); }
    emitDrop(code = 1006, reason = "server stopped"): void {
      for (const handler of this.dropHandlers) handler(code, reason);
    }
    emitReconnect(): void {
      for (const handler of this.reconnectHandlers) handler();
    }
    emitMessage(type: string, message: unknown): void {
      this.messages.get(type)?.(message);
    }
    emitLeave(code = 1001, reason = "server shutdown"): void {
      for (const handler of this.leaveHandlers) handler(code, reason);
    }
  }

  const initialRoom = new FakeRoom();
  const reconnectedRoom = new FakeRoom();
  class FakeClient {
    async joinOrCreate(): Promise<FakeRoom> { return initialRoom; }
    async reconnect(): Promise<FakeRoom> { return reconnectedRoom; }
  }

  return { FakeClient, initialRoom };
});

vi.mock("@colyseus/sdk", () => ({ Client: sdk.FakeClient }));

import { connect, SyncDisconnectedError } from "@openclinxr/xr-sync-client";

describe("intent disconnect handling", () => {
  it("rejects an in-flight and a new intent immediately when the active transport closes", async () => {
    const connection = await connect("ws://sync.test");
    const pending = connection.sendIntent("pose", { x: 1 });
    const startedAt = performance.now();

    sdk.initialRoom.emitDrop();

    const error = await Promise.race([
      pending.catch((reason: unknown) => reason),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error("pending intent was not rejected within 500ms")), 500);
      }),
    ]);
    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(error).toBeInstanceOf(SyncDisconnectedError);
    expect(error).toMatchObject({ code: "disconnected" });
    await expect(connection.sendIntent("pose", { x: 2 })).rejects.toMatchObject({
      name: "SyncDisconnectedError",
      code: "disconnected",
    });

    sdk.initialRoom.emitReconnect();
    const afterReconnect = connection.sendIntent("pose", { x: 3 });
    sdk.initialRoom.emitMessage("ack", { seq: 2, serverTs: 10 });
    await expect(afterReconnect).resolves.toMatchObject({ status: "ack", seq: 2 });
  });
});
