import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clinicKneePainScenario } from "@openclinxr/scenario-fixtures";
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
