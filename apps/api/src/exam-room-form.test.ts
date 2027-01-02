import { validateScenario } from "@openclinxr/shared-schemas";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clinicKneePainScenario, createLearnerScenarioView } from "@openclinxr/scenario-fixtures";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { assembleExamForm, createDefaultClinicalSkillsBlueprint, type ExamForm } from "@openclinxr/exam-assembly";
import { connect } from "@openclinxr/xr-sync-client";
import { createEncounterServer } from "@openclinxr/xr-sync-server";
import { afterEach, expect, it, vi } from "vitest";
import type { ApiPersistenceSink } from "@openclinxr/rest";
import { createOpenClinXrApiStartup } from "./api-bootstrap.js";
import { createComposedApiApp } from "./app.js";

const env = { OPENCLINXR_EXAM_ROOM: "1", OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID: "pilot" };

afterEach(() => vi.unstubAllEnvs());

async function roomOptions(environment: Record<string, string>, persistence: ApiPersistenceSink, cwd = tmpdir()) {
  return await createComposedApiApp(undefined, persistence).examRoomOptions(environment, cwd);
}

async function assemble(stationCount: number) {
  const startup = createOpenClinXrApiStartup().startUp();
  const response = await startup.fetch(new Request("http://localhost/exam-forms", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ examFormId: "pilot", stationCount }),
  }));
  expect(response.status).toBe(201);
  return { form: await response.json() as ExamForm, persistence: startup.app.context.persistence };
}

it("boots the REST form with its station clock, cast and authored topics", async () => {
  const { form, persistence } = await assemble(1);
  const dir = mkdtempSync(join(tmpdir(), "api-exam-"));
  try {
    const options = await roomOptions({ ...env, OPENCLINXR_EXAM_ROOM_TRACE_DIR: dir }, persistence, dir);
    const server = await createEncounterServer(options);
    try {
      const learner = await connect(server.url);
      try {
        await vi.waitFor(() => {
          const state = JSON.parse(server.getStateJSON());
          expect(state).toMatchObject({ stationCount: form.stationRefs.length, phase: "doorway" });
          expect(state.topicMenu).toContainEqual(expect.objectContaining({ labelSource: "seed-phrase" }));
          expect(server.getStateJSON()).toContain("patient_robert_hayes_v1");
        });
      } finally {
        await learner.leave();
      }
    } finally {
      await server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("refuses missing, incomplete and stale forms before serving learners", async () => {
  const { persistence } = await assemble(2);
  await expect(roomOptions(env, persistence)).rejects.toThrow("exam-room-form-not-ready");
  await expect(roomOptions(env, {})).rejects.toThrow("exam-room-form-not-found");
  const ready = await assemble(1);
  const stored = await ready.persistence.getExamForm?.("pilot");
  if (!stored) throw new Error("missing persisted form");
  const stationRefs = stored.stationRefs.map(ref => ({ ...ref, scenarioVersion: 999 }));
  await expect(roomOptions(env, { getExamForm: () => ({ ...stored, stationRefs }) }))
    .rejects.toThrow("exam-room-form-scenario-unavailable");
});

it("requires a form id for tracing and an explicit hosted trace directory", async () => {
  await expect(roomOptions({ OPENCLINXR_EXAM_ROOM_TRACE_DIR: "traces" }, {}))
    .rejects.toThrow("OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID");
  vi.stubEnv("OPENCLINXR_HOSTED", "1");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", "hosted-test-secret-0123456789abcdef");
  vi.stubEnv("OPENCLINXR_CORS_ALLOWED_ORIGINS", "https://admin.example.com");
  await expect(roomOptions({ ...env, OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR: "checkpoints" }, {}))
    .rejects.toThrow("OPENCLINXR_EXAM_ROOM_TRACE_DIR");
});

it("rejects a nonexistent form at the Node API entry point", () => {
  const child = spawnSync(process.execPath, ["--import", "tsx", "src/server.ts"], {
    env: { ...env, OPENCLINXR_PERSISTENCE: "memory", NODE_ENV: "test", PATH: process.env.PATH },
    encoding: "utf8",
    timeout: 30000,
  });
  expect(child.stderr).toContain("exam-room-form-not-found");
  expect(child.status).toBe(1);
}, 35000);

it("rotates sorted stations and saves an authored answer selector and review index", async () => {
  const { persistence } = createOpenClinXrApiStartup().startUp().app.context;
  const scenarios = [clinicKneePainScenario, edChestPainScenario].map(scenario => ({
    ...scenario,
    status: "approved" as const,
    review: edChestPainScenario.review,
    eventSchedule: [],
  }));
  for (const scenario of scenarios) await persistence.saveAuthoredScenario?.(scenario);
  const blueprint = createDefaultClinicalSkillsBlueprint(scenarios);
  blueprint.timing = { doorwaySeconds: 1, encounterSeconds: 2, noteSeconds: 1, breakAfterStationOrders: [] };
  const form = assembleExamForm({ examFormId: "pilot", blueprint, scenarios });
  await persistence.saveExamForm?.({ ...form, blueprint, stationRefs: [...form.stationRefs].reverse() });
  const dir = mkdtempSync(join(tmpdir(), "api-traces-"));
  try {
    const options = await roomOptions({ ...env, OPENCLINXR_EXAM_ROOM_TRACE_DIR: dir }, persistence, dir);
    const server = await createEncounterServer(options);
    try {
      const learner = await connect(server.url);
      try {
        await vi.waitFor(() => expect(JSON.parse(server.getStateJSON()).phase).toBe("encounter"), { timeout: 10000 });
        const actorId = clinicKneePainScenario.actors[0]?.actorId ?? "";
        expect(await learner.sendIntent("select-actor", { actorId })).toMatchObject({ status: "ack" });
        expect(await learner.sendIntent("utterance-start", {})).toMatchObject({ status: "ack" });
        expect(await learner.sendIntent("utterance-end", { actorId, topicTag: "mechanism_of_injury_history" })).toMatchObject({ status: "ack" });
        await vi.waitFor(() => expect(readdirSync(dir)).toContain("exam-session.review-index.json"), { timeout: 20000 });
        const traces = readdirSync(dir).filter(name => name.endsWith(".conversation-trace.json"));
        expect(traces).toHaveLength(2);
        expect(traces.map(name => readFileSync(join(dir, name), "utf8")).join("")).toContain(`${actorId}:seed:`);
      } finally {
        await learner.leave();
      }
    } finally {
      await server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 35000);

const patient = edChestPainScenario.actors[0]!;
const nurse = edChestPainScenario.actors.find(actor => actor.role === "nurse")!;
const historyQuestion = "When did the chest pressure start?";
/** On the patient's hidden list: they tell it, but only when asked. */
const historyReply = patient.hiddenFacts![0]!;
const seed = (actorId: string, tag: string, question: string, caption: string) => ({
  actorId, seedId: tag, expectedTraceTags: [tag], utterancePhrases: [question], caption,
  safetyExpectation: "responds_from_visible_facts" as const,
});
const authored = {
  ...edChestPainScenario,
  scenarioId: "fresh_conversation",
  version: 2,
  eventSchedule: [],
  dialogue: {
    seeds: [
      seed(patient.actorId, "patient_reply_1", historyQuestion, historyReply),
      seed(nurse.actorId, "ecg_request", "Could we get an ECG?", "I'll get the machine."),
    ],
    utteranceFallback: { line: "Could you rephrase that?" },
  },
};

async function savedRoom(scenario: typeof edChestPainScenario, dir: string) {
  const { persistence } = createOpenClinXrApiStartup().startUp().app.context;
  await persistence.saveAuthoredScenario?.(scenario);
  const scenarios = [scenario];
  const blueprint = createDefaultClinicalSkillsBlueprint(scenarios);
  blueprint.timing = { doorwaySeconds: 1, encounterSeconds: 5, noteSeconds: 1, breakAfterStationOrders: [] };
  const form = assembleExamForm({ examFormId: "pilot", blueprint, scenarios });
  await persistence.saveExamForm?.({ ...form, blueprint });
  return roomOptions({ ...env, OPENCLINXR_EXAM_ROOM_TRACE_DIR: dir }, persistence, dir);
}

it("GP-04 plays reviewed replies and a safe miss after the opening, keeping text out of the trace", async () => {
  expect(validateScenario(authored)).toMatchObject({ ok: true });
  expect(createLearnerScenarioView(authored)).not.toHaveProperty("dialogue");
  const dir = mkdtempSync(join(tmpdir(), "api-dialogue-"));
  try {
    const server = await createEncounterServer(await savedRoom(authored, dir));
    try {
      const learner = await connect(server.url);
      try {
        await vi.waitFor(() => expect(JSON.parse(server.getStateJSON()).phase).toBe("encounter"), { timeout: 10000 });
        async function ask(actorId: string, text: string) {
          expect(await learner.sendIntent("select-actor", { actorId })).toMatchObject({ status: "ack" });
          expect(await learner.sendIntent("utterance-start", {})).toMatchObject({ status: "ack" });
          expect(await learner.sendIntent("utterance-end", { actorId, text })).toMatchObject({ status: "ack" });
          return JSON.parse(server.getStateJSON()).actors[actorId].caption;
        }
        expect(await ask(patient.actorId, "Hello")).toContain(patient.openingUtterance);
        expect(server.getStateJSON()).not.toContain(historyReply);
        expect(await ask(patient.actorId, historyQuestion)).toContain(historyReply);
        await vi.waitFor(() => expect(JSON.parse(server.getStateJSON()).actors[patient.actorId].speaking).toBe(false), { timeout: 3500 });
        expect(await ask(patient.actorId, "What is your favorite color?")).toContain(authored.dialogue.utteranceFallback.line);
        await ask(nurse.actorId, "Could we get an ECG?");
        await vi.waitFor(() => expect(readdirSync(dir)).toContain("exam-session.review-index.json"), { timeout: 15000 });
        const trace = readFileSync(join(dir, readdirSync(dir).find(name => name.endsWith(".conversation-trace.json"))!), "utf8");
        expect(JSON.parse(trace).turns).toContainEqual(expect.objectContaining({
          replyId: `${patient.actorId}:seed:patient_reply_1`, end: "completed",
        }));
        expect(JSON.parse(trace).events).toEqual(expect.arrayContaining([
          expect.objectContaining({ tag: "patient_reply_1", match: "exact" }),
          expect.objectContaining({ tag: "ecg_request", match: "exact" }),
          expect.objectContaining({ tag: "utterance_unmatched", match: "fallback" }),
        ]));
        expect(trace).not.toContain(historyQuestion);
        expect(trace).not.toContain(historyReply);
      } finally {
        await learner.leave();
      }
    } finally {
      await server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 25000);

const shippedReplies = { scenarioId: edChestPainScenario.scenarioId, seeds: expect.arrayContaining([expect.objectContaining({ expectedTraceTags: expect.any(Array) })]) };

it("keeps a built-in case's shipped replies in a new version until its hidden facts change or the author writes replies", async () => {
  const next = { ...edChestPainScenario, version: edChestPainScenario.version + 1 };
  const clear = { seeds: [], utteranceFallback: { line: "Pardon?" } };
  expect(await savedRoom(next, tmpdir())).toMatchObject({ dialogueSeeds: [shippedReplies] });
  expect(await savedRoom({ ...next, dialogue: clear }, tmpdir())).toMatchObject({
    dialogueSeeds: [{ ...shippedReplies, utteranceFallback: clear.utteranceFallback }],
  });
  const actors = next.actors.map((actor) => (actor.actorId === patient.actorId ? { ...actor, hiddenFacts: ["Took a friend's tablets."] } : actor));
  expect(await savedRoom({ ...next, actors }, tmpdir())).toMatchObject({
    dialogueSeeds: [{ seeds: [], utteranceFallback: { line: "Could you ask me another way?" } }],
  });
  expect(await savedRoom({ ...next, dialogue: authored.dialogue }, tmpdir())).toMatchObject({
    dialogueSeeds: [{ seeds: authored.dialogue.seeds, allowOptionalQuestions: true }],
  });
});

it.each(["clinical", "psychometric", "legal", "simulationQa"] as const)("serves no case without its %s approval", async (role) => {
  await expect(savedRoom({ ...authored, review: { ...authored.review, [role]: "draft" } }, tmpdir()))
    .rejects.toThrow("exam-room-form-scenario-unavailable");
});

// The room refuses to start on each of these, so saving and approving must refuse it first, in words an author can act on.
const secret = patient.hiddenFacts![0]!;
const diagnosis = "Heart attack";
const good = seed(patient.actorId, "onset", historyQuestion, "This morning.");
it.each([
  ["a reply that says the diagnosis", { seeds: [{ ...good, caption: "It is a Heart-Attack!" }] }, "gives away the diagnosis"],
  ["a hidden fact that another reply's question could bring out", { seeds: [{ ...good, seedId: "medicines", utterancePhrases: ["What medicines do you take?"], caption: "None." }, { ...good, caption: secret }] }, "shares a topic with another reply"],
  ["a miss caption that says the diagnosis", { seeds: [], utteranceFallback: { line: "I had a heart attack." } }, "unmatched questions says a fact"],
  ["a miss caption that says a hidden fact", { seeds: [], utteranceFallback: { line: secret } }, "unmatched questions says a fact"],
  ["a reply from someone who left the case", { seeds: [{ ...good, actorId: "gone" }] }, "no longer in the case"],
  ["two replies with one ID", { seeds: [good, good] }, "repeats the ID"],
  ["a topic name the room keeps", { seeds: [{ ...good, expectedTraceTags: ["utterance_unmatched"] }] }, "keeps for itself"],
])("refuses %s at save, as the room does at start", async (_name, dialogue, sentence) => {
  const scenario = { ...authored, clinical: { diagnosis: [diagnosis] }, dialogue };
  const checked = validateScenario(scenario);
  expect(checked).toMatchObject({ ok: false, errors: [expect.stringContaining(sentence)] });
  expect(JSON.stringify(checked)).not.toContain(secret);
  expect(JSON.stringify(checked).toLowerCase()).not.toContain("heart");
  await expect(createEncounterServer(await savedRoom(scenario, tmpdir()))).rejects.toThrow("bad-dialogueSeeds");
});

it("refuses a first sentence that says the diagnosis, at save and at start", async () => {
  const actors = authored.actors.map((actor) => (actor.actorId === patient.actorId ? { ...actor, openingUtterance: "I am having a heart attack." } : actor));
  const scenario = { ...authored, clinical: { diagnosis: [diagnosis] }, actors, dialogue: undefined };
  delete scenario.dialogue;
  expect(validateScenario(scenario)).toMatchObject({ ok: false, errors: [expect.stringContaining("gives away the diagnosis")] });
  await expect(createEncounterServer(await savedRoom(scenario as never, tmpdir()))).rejects.toThrow("bad-scenarios");
});

it("refuses a title or a touch reaction that says the diagnosis", async () => {
  const titled = { ...authored, title: "A heart attack at home", clinical: { diagnosis: [diagnosis] } };
  expect(validateScenario(titled)).toMatchObject({ ok: false, errors: [expect.stringContaining("case title gives away")] });
  await expect(createEncounterServer(await savedRoom(titled, tmpdir()))).rejects.toThrow("bad-scenarios");
  const touch = patient.bodyMechanics!.touchResponses[0]!;
  const actors = authored.actors.map((actor) => (actor.actorId === patient.actorId
    ? { ...actor, bodyMechanics: { ...patient.bodyMechanics!, touchResponses: [{ ...touch, dialogueLine: "Ow, my heart attack!" }] } } : actor));
  expect(validateScenario({ ...authored, clinical: { diagnosis: [diagnosis] }, actors })).toMatchObject({ ok: false, errors: [expect.stringContaining("when touched")] });
});

it("drops a built-in case's shipped replies only when one of them says the diagnosis", async () => {
  const next = (name: string) => ({ ...edChestPainScenario, version: edChestPainScenario.version + 1, clinical: { diagnosis: [name] } });
  expect(await savedRoom(next("Acute coronary syndrome"), tmpdir())).toMatchObject({ dialogueSeeds: [shippedReplies] });
  expect(await savedRoom(next("heavy pressure"), tmpdir())).toMatchObject({ dialogueSeeds: [{ seeds: [] }] });
  expect(await savedRoom(next("ask me another way"), tmpdir())).toMatchObject({ dialogueSeeds: [{ seeds: [] }] });
  const built = (id: string, name: string) => ({ ...scenarioBank.find((entry) => entry.scenarioId.startsWith(id))!, version: 9, status: "approved", review: edChestPainScenario.review, clinical: { diagnosis: [name] } }) as never;
  // "Infection" appears only in text the sepsis room never plays.
  expect(await savedRoom(built("stepdown_sepsis", "Infection"), tmpdir())).toMatchObject({ dialogueSeeds: [{ seeds: expect.arrayContaining([expect.anything()]) }] });
});

it("refuses a question with no words in it", () => {
  const scenario = { ...authored, dialogue: { seeds: [{ ...good, utterancePhrases: [historyQuestion, "???"] }] } };
  expect(validateScenario(scenario)).toMatchObject({ ok: false, errors: [expect.stringContaining("no words in it")] });
});
