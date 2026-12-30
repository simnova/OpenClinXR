import { scenarioBank, scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { createReplayCaptionBank } from "@xr-sync-server-lib/conversation-trace";
import { connect, type SyncConnection } from "@openclinxr/xr-sync-client";
import { afterEach, describe, expect, it } from "vitest";
import { createEncounterServer, type EncounterServer } from "@openclinxr/xr-sync-server";

const PEDS = scenarioBank.find((scenario) => scenario.scenarioId === "peds_asthma_parent_anxiety_v1");
if (!PEDS) throw new Error("pediatric asthma fixture missing from the scenario bank");
const CAST_PEDS = { ...PEDS, status: "approved" };
const PARENT = "parent_tara_johnson_v1";
const PATIENT = "patient_maya_johnson_v1";
const GENERIC_LINE = "I am really worried about Maya's breathing.";
const LOCKED_LINE = "Her rescue inhaler ran out yesterday.";

function blueprint(): Record<string, unknown> {
  return {
    blueprintId: "bp-fixture-locked-topic",
    title: "Locked topic fixture",
    stationSlots: [
      { slotId: "slot-a", order: 1, label: "Fixture label A", requiredEnvironmentIds: [], requiredTraceTags: [] },
    ],
    timing: { doorwaySeconds: 1, encounterSeconds: 60, noteSeconds: 1, breakAfterStationOrders: [] },
    requiredTraceTags: [],
    requiredSafetyCriticalTraceTags: [],
  };
}

const servers: EncounterServer[] = [];
const leavers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (leavers.length > 0) await leavers.pop()?.().catch(() => undefined);
  while (servers.length > 0) await servers.pop()?.close().catch(() => undefined);
});

const bootServer = createEncounterServer as (o: Record<string, unknown>) => Promise<EncounterServer>;
async function waitFor(condition: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
type LiveState = { phase: string; actors: Record<string, { speaking: boolean; replyId: string; cueId: string; caption: string }> };

type CheckpointStoreArg = NonNullable<NonNullable<Parameters<typeof createEncounterServer>[0]>["checkpointStore"]>;
type CheckpointArg = Parameters<NonNullable<CheckpointStoreArg>["save"]>[0];

class MemoryCheckpointStore implements NonNullable<CheckpointStoreArg> {
  private readonly checkpoints = new Map<string, CheckpointArg>();

  async load(resumeKey: string): Promise<CheckpointArg | null> {
    const checkpoint = this.checkpoints.get(resumeKey);
    return checkpoint === undefined ? null : structuredClone(checkpoint);
  }

  async save(checkpoint: CheckpointArg): Promise<void> {
    this.checkpoints.set(checkpoint.resumeKey, structuredClone(checkpoint));
  }
}
const live = (server: EncounterServer): LiveState => JSON.parse(server.getStateJSON()) as LiveState;

async function sayTo(
  server: EncounterServer,
  learner: SyncConnection,
  actorId: string,
  payload: Record<string, unknown>,
): Promise<{ replyId: string; cueId: string; caption: string }> {
  expect(await learner.sendIntent("select-actor", { actorId })).toMatchObject({ status: "ack" });
  expect(await learner.sendIntent("utterance-start", {})).toMatchObject({ status: "ack" });
  expect(await learner.sendIntent("utterance-end", { actorId, ...payload })).toMatchObject({ status: "ack" });
  await waitFor(() => live(server).actors[actorId]?.speaking === true, 3000, "reply");
  const reply = live(server).actors[actorId];
  return { replyId: reply?.replyId ?? "", cueId: reply?.cueId ?? "", caption: reply?.caption ?? "" };
}

describe("the locked topic answer in the live room", () => {
  it("speaks the generic answer while locked, then the locked line after the earning topic", async () => {
    const server = await bootServer({
      examBlueprint: blueprint(),
      scenarios: [CAST_PEDS],
      dialogueSeeds: scenarioDialogueSeedBank,
    });
    servers.push(server);
    const learner = await connect(server.url, { roomOptions: { actors: ["a1", "a2"] } });
    leavers.push(() => learner.leave());
    await waitFor(() => live(server).phase === "encounter", 5000, "encounter");

    await sayTo(server, learner, PARENT, {}); // opening turn
    const locked = await sayTo(server, learner, PARENT, { topicTag: "trigger_history" });
    expect(locked.caption).toContain(GENERIC_LINE);
    expect(locked.caption).not.toContain("rescue inhaler ran out");
    expect(server.getStateJSON()).not.toContain("rescue inhaler ran out");

    await sayTo(server, learner, PATIENT, {}); // opening turn
    const earning = await sayTo(server, learner, PATIENT, { topicTag: "work_of_breathing_assessment" });
    expect(earning.caption).toContain("It feels tight when I breathe.");

    const unlocked = await sayTo(server, learner, PARENT, { topicTag: "trigger_history" });
    expect(unlocked.caption).toContain(LOCKED_LINE);
    expect(unlocked.replyId).toBe(`${PARENT}:seed:peds_parent_inhaler_history`);
  }, 60000);

  it("replays the generic caption while locked and the locked caption after the earning tag", () => {
    const bank = createReplayCaptionBank([CAST_PEDS], scenarioDialogueSeedBank);
    const replyId = `${PARENT}:seed:peds_parent_inhaler_history`;
    expect(bank.resolve(CAST_PEDS.scenarioId, PARENT, replyId, "exact", new Set())).toContain(GENERIC_LINE);
    expect(bank.resolve(CAST_PEDS.scenarioId, PARENT, replyId, "exact", new Set())).not.toContain("rescue inhaler ran out");
    expect(bank.resolve(CAST_PEDS.scenarioId, PARENT, replyId, "exact", new Set(["work_of_breathing_assessment"]))).toContain(
      LOCKED_LINE,
    );
  });

  it("refuses boot when a lock names a tag no line in the scenario produces", async () => {
    const badBank = scenarioDialogueSeedBank.map((entry) =>
      entry.scenarioId !== CAST_PEDS.scenarioId
        ? entry
        : {
            ...entry,
            seeds: entry.seeds.map((seed) =>
              seed.seedId === "peds_parent_inhaler_history" ? { ...seed, lockedUntilTag: "no_such_action_tag" } : seed,
            ),
          },
    );
    await expect(
      bootServer({ examBlueprint: blueprint(), scenarios: [CAST_PEDS], dialogueSeeds: badBank }),
    ).rejects.toThrow(/lockedUntilTag no_such_action_tag is not produced by any line/);
  }, 30000);

  it("does not carry the locked line reply id while its fallback is spoken", async () => {
    const bankNoGeneric = scenarioDialogueSeedBank.map((entry) =>
      entry.scenarioId !== CAST_PEDS.scenarioId
        ? entry
        : { ...entry, seeds: entry.seeds.filter((seed) => seed.seedId !== "peds_parent_trigger_history") },
    );
    const server = await bootServer({
      examBlueprint: blueprint(),
      scenarios: [CAST_PEDS],
      dialogueSeeds: bankNoGeneric,
    });
    servers.push(server);
    const learner = await connect(server.url, { roomOptions: { actors: ["a1", "a2"] } });
    leavers.push(() => learner.leave());
    await waitFor(() => live(server).phase === "encounter", 5000, "encounter");

    await sayTo(server, learner, PARENT, {}); // opening turn
    const locked = await sayTo(server, learner, PARENT, { topicTag: "trigger_history" });
    expect(locked.caption).toContain(GENERIC_LINE);
    expect(locked.replyId).not.toContain("peds_parent_inhaler_history");
    expect(locked.cueId).not.toContain("peds_parent_inhaler_history");
    expect(server.getStateJSON()).not.toContain("peds_parent_inhaler_history");
    expect(server.getStateJSON()).not.toContain("lockedUntilTag");
  }, 60000);

  it("refuses boot when a locked line waits on itself or has no fallback", async () => {
    const selfWaitingBank = scenarioDialogueSeedBank.map((entry) =>
      entry.scenarioId !== CAST_PEDS.scenarioId
        ? entry
        : {
            ...entry,
            seeds: entry.seeds
              .filter((seed) => seed.seedId !== "peds_parent_trigger_history")
              .map((seed) =>
                seed.seedId === "peds_parent_inhaler_history" ? { ...seed, lockedUntilTag: "trigger_history" } : seed,
              ),
          },
    );
    await expect(
      bootServer({ examBlueprint: blueprint(), scenarios: [CAST_PEDS], dialogueSeeds: selfWaitingBank }),
    ).rejects.toThrow(/peds_parent_inhaler_history/u);

    const noFallbackBank = scenarioDialogueSeedBank.map((entry) =>
      entry.scenarioId !== CAST_PEDS.scenarioId
        ? entry
        : {
            ...entry,
            seeds: entry.seeds
              .filter((seed) => seed.seedId !== "peds_parent_trigger_history")
              .map((seed) =>
                seed.seedId === "peds_parent_inhaler_history" ? { ...seed, visibleFacts: [] } : seed,
              ),
          },
    );
    await expect(
      bootServer({ examBlueprint: blueprint(), scenarios: [CAST_PEDS], dialogueSeeds: noFallbackBank }),
    ).rejects.toThrow(/peds_parent_inhaler_history/u);
  }, 60000);

  it("keeps earned locks after a restart from the checkpoint, and loads an old checkpoint without them", async () => {
    const store = new MemoryCheckpointStore();
    const bootLocked = (checkpointStore: MemoryCheckpointStore) =>
      bootServer({
        examBlueprint: blueprint(),
        scenarios: [CAST_PEDS],
        dialogueSeeds: scenarioDialogueSeedBank,
        checkpointStore,
      });
    const first = await bootLocked(store);
    servers.push(first);
    const learner = await connect(first.url, { roomOptions: { actors: ["a1", "a2"], resumeKey: "locked-room-restart-001" } });
    leavers.push(() => learner.leave());
    await waitFor(() => live(first).phase === "encounter", 5000, "encounter");
    await sayTo(first, learner, PARENT, {}); // opening turn
    await sayTo(first, learner, PATIENT, {}); // opening turn
    const earning = await sayTo(first, learner, PATIENT, { topicTag: "work_of_breathing_assessment" });
    expect(earning.caption).toContain("It feels tight when I breathe.");
    await learner.leave().catch(() => undefined);
    await first.close();
    servers.splice(servers.indexOf(first), 1);

    const saved = await store.load("locked-room-restart-001");
    expect(saved?.admittedTags).toContain("work_of_breathing_assessment");
    if (!saved) throw new Error("checkpoint missing after first room");
    const { admittedTags: _savedTags, ...withoutTags } = saved;
    await store.save(withoutTags);

    const second = await bootLocked(store);
    servers.push(second);
    const learnerAfterOldCheckpoint = await connect(second.url, {
      roomOptions: { actors: ["a1", "a2"], resumeKey: "locked-room-restart-001" },
    });
    leavers.push(() => learnerAfterOldCheckpoint.leave());
    await waitFor(() => live(second).phase === "encounter", 10000, "encounter after old checkpoint");
    const stillLocked = await sayTo(second, learnerAfterOldCheckpoint, PARENT, { topicTag: "trigger_history" });
    expect(stillLocked.caption).toContain(GENERIC_LINE);
    await learnerAfterOldCheckpoint.leave().catch(() => undefined);
    await second.close();
    servers.splice(servers.indexOf(second), 1);

    if (saved) await store.save(saved);
    const third = await bootLocked(store);
    servers.push(third);
    const learnerAfterRestore = await connect(third.url, {
      roomOptions: { actors: ["a1", "a2"], resumeKey: "locked-room-restart-001" },
    });
    leavers.push(() => learnerAfterRestore.leave());
    await waitFor(() => live(third).phase === "encounter", 10000, "encounter after restore");
    const unlocked = await sayTo(third, learnerAfterRestore, PARENT, { topicTag: "trigger_history" });
    expect(unlocked.caption).toContain(LOCKED_LINE);
  }, 180000);
});
