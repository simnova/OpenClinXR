import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Ability } from "@serenity-js/core";
import { connect, type SyncConnection, type EncounterSnapshot } from "@openclinxr/xr-sync-client";
import { learnerAuthHeader } from "../../../../tests/openclinxr/helpers/local-auth.js";
import { CallTheApi } from "../support/cast.js";

export class AttendExam extends Ability {
  private connection?: SyncConnection;
  private history: unknown[] = [];
  private latest?: EncounterSnapshot;
  private patient = "";

  async join(origin: string, station: number, id: string, name: string) {
    const api = new CallTheApi(origin, learnerAuthHeader("Lee"));
    const read = async <T>(path: string, init?: RequestInit) => {
      const response = await api.request(path, init);
      const body = await response.json() as T;
      this.history.push(body);
      assert(response.ok, path + " failed");
      return body;
    };
    const { scenario } = await read<{ scenario: { scenarioId: string; actors: { role: string; actorId: string }[] } }>("/scenarios/" + id);
    assert.equal(scenario.scenarioId, id);
    const patient = scenario.actors.find(actor => actor.role === "patient");
    assert(patient);
    this.patient = patient.actorId;
    this.connection = await connect(origin.replace("http:", "ws:") + "/exam-room", {
      getTicket: async () => {
        const result = await read<{ ticket: string }>("/exam-room/tickets", { method: "POST", body: JSON.stringify({ purpose: "learner", room: "encounter" }) });
        assert(result.ticket, "Missing Lee's ticket");
        return result.ticket;
      },
    });
    this.connection.onState(snapshot => {
      this.latest = structuredClone(snapshot);
      this.history.push(this.latest);
    });
    this.connection.onRotationFailed(info => this.history.push(info));
    this.connection.onConnectionState?.(state => this.history.push(state));
    this.connection.sendReady();
    const current = await this.waitFor(s => Boolean(s.scenarioId));
    assert.equal(current.stationIndex, station - 1);
    assert.equal(current.scenarioId, id);
    assert.equal(current.scenarioTitle, name);
    assert(current.actors[this.patient]);
    assert(current.stationId);
    return current.stationId;
  }

  async waitFor(test: (snapshot: EncounterSnapshot) => boolean, timeout = 8000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (this.latest && test(this.latest)) return this.latest;
      await delay(30);
    }
    throw new Error("Timed out in " + this.latest?.phase);
  }

  async say(text: string) {
    const room = this.connection;
    assert(room);
    const before = await this.waitFor(s => s.phase === "encounter" && !s.actors[this.patient]?.speaking, 70000);
    let seq = 0;
    for (const [kind, payload] of [
      ["select-actor", { actorId: this.patient }],
      ["utterance-start", {}],
      ["utterance-end", { text, modality: "typed" }],
    ] as const) {
      const result = await room.sendIntent(kind, payload);
      this.history.push(result);
      seq = result.seq;
      assert.equal(result.status, "ack", kind);
    }
    const reply = await this.waitFor(s => s.turnId > before.turnId && Boolean(s.actors[this.patient]?.speaking));
    const actor = reply.actors[this.patient];
    // A caption can change while the patient speaks, so Lee listens to the end.
    await this.waitFor(s => s.turnId !== reply.turnId || !s.actors[this.patient]?.speaking, 30_000);
    return { seq, actor };
  }

  check(facts: string[]) {
    const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    assert(facts.length);
    // Normalize decoded strings before serialization so even escaped whitespace
    // or quotes inside the fact disappear.
    const received = this.history.map(item => normalize(JSON.stringify(item, (_key, value) =>
      typeof value === "string" ? normalize(value) : value)));
    for (const fact of facts) {
      const secret = normalize(fact);
      assert(secret && !received.some(item => item.includes(secret)), "Lee received a hidden fact");
    }
  }

  async leave() {
    const connection = this.connection;
    delete this.connection;
    await connection?.leave();
  }
}
