import { DEFAULT_DEV_AUTH_SECRET, signExamCodeLearnerToken, verifyAuthToken } from "@openclinxr/auth";
import type { ExamForm, ExamTimingPlan } from "@openclinxr/exam-assembly";
import {
  ApiApplication,
  authorizeBearerToken,
  registerAssembledExamRunRoutes,
  registerExamCodeRoutes,
  registerExamRoomTicketRoutes,
  registerPlatformRoutes,
  registerSessionRoutes,
} from "@openclinxr/rest";
import type { ApiPersistenceSink } from "@openclinxr/rest";
import { ASSEMBLED_EXAM_RUNS_PATH } from "@rest-lib/exam-assembly";

/** The exam-code record type, derived from the published sink surface. */
type ApiExamCodeRecord = Parameters<NonNullable<ApiPersistenceSink["saveExamCode"]>>[0];
import { afterEach, describe, expect, it, vi } from "vitest";
import { signAuthToken } from "../../test/test-auth-token.js";

// SIGN3: faculty make short exam codes; learners sign in with one and get a
// learner token scoped to that exam. Every case drives the public routes
// through app.request; nothing here reaches inside the package.

const HOSTED_SECRET = "hosted-test-secret-0123456789abcdef";
const FORM_ID = "form_pilot_001";
const OTHER_FORM_ID = "form_other_001";
const BLUEPRINT_ID = "blueprint_pilot_v1";
const SCENARIO_A = "ed_chest_pain_priority_v1";
const SCENARIO_B = "peds_asthma_parent_anxiety_v1";
const GENERIC_FAILURE = {
  error: "invalid_exam_code",
  message: "That code did not work. Check it and try again.",
};

type Identity = { subject: string; role: "learner" | "faculty" | "admin"; learnerId?: string };
const FACULTY: Identity = { subject: "faculty_1", role: "faculty" };
const LEARNER: Identity = { subject: "learner_a", role: "learner", learnerId: "learner_a" };

function stubLocalEnv(): void {
  vi.stubEnv("OPENCLINXR_HOSTED", "");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("WEBSITE_SITE_NAME", "");
  vi.stubEnv("FUNCTIONS_WORKER_RUNTIME", "");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", "");
  vi.stubEnv("OPENCLINXR_CORS_ALLOWED_ORIGINS", "");
}

function stubHostedEnv(): void {
  stubLocalEnv();
  vi.stubEnv("OPENCLINXR_HOSTED", "1");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", HOSTED_SECRET);
  vi.stubEnv("OPENCLINXR_CORS_ALLOWED_ORIGINS", "https://admin.example.com");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

function bearer(identity: Identity, secret: string = DEFAULT_DEV_AUTH_SECRET): Record<string, string> {
  return { authorization: `Bearer ${signAuthToken({ identity, secret })}` };
}

function compose(persistence: ApiPersistenceSink = {}) {
  return ApiApplication.create()
    .withContext(undefined, persistence)
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerPlatformRoutes(app, ctx);
      registerExamCodeRoutes(app, ctx);
      registerExamRoomTicketRoutes(app, ctx);
      registerAssembledExamRunRoutes(app, ctx);
      registerSessionRoutes(app, ctx);
    })
    .build();
}

type App = ReturnType<typeof compose>["app"];

async function postJson(app: App, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function makeCode(app: App, overrides: Record<string, unknown> = {}, headers: Record<string, string> = bearer(FACULTY)): Promise<Record<string, unknown>> {
  const response = await postJson(app, "/exam-codes", {
    examFormId: FORM_ID,
    learnerLabel: "Seat 4",
    ...overrides,
  }, headers);
  expect(response.status).toBe(201);
  return (await response.json()) as Record<string, unknown>;
}

async function signIn(app: App, code: string, headers: Record<string, string> = {}): Promise<Response> {
  return postJson(app, "/exam-codes/sign-in", { code }, headers);
}

async function signInToken(app: App, code: string): Promise<{ token: string; learnerId: string }> {
  const response = await signIn(app, code);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { accessToken: string; learnerId: string };
  return { token: body.accessToken, learnerId: body.learnerId };
}

function coverage(): ExamForm["coverage"] {
  return {
    requiredTraceTags: [],
    coveredTraceTags: [],
    missingTraceTags: [],
    requiredEnvironmentIds: [],
    coveredEnvironmentIds: [],
    missingEnvironmentIds: [],
    requiredSafetyCriticalTraceTags: [],
    coveredSafetyCriticalTraceTags: [],
    missingSafetyCriticalTraceTags: [],
    stationCount: { required: 2, actual: 2, ok: true },
  };
}

function examForm(examFormId: string): ExamForm {
  return {
    examFormId,
    blueprintId: BLUEPRINT_ID,
    title: "Two-station assembled exam",
    stationRefs: [
      { order: 1, scenarioId: SCENARIO_A, scenarioVersion: 1, title: "ED chest pain" },
      { order: 2, scenarioId: SCENARIO_B, scenarioVersion: 1, title: "Peds asthma" },
    ],
    coverage: coverage(),
    assemblyIssues: [],
    status: "ready_for_review",
  };
}

function windowAt(startsAtSecond: number, durationSeconds: number) {
  return { startsAtSecond, endsAtSecond: startsAtSecond + durationSeconds, durationSeconds };
}

function timingPlan(): ExamTimingPlan {
  return {
    blueprintId: BLUEPRINT_ID,
    stationWindows: [
      { stationOrder: 1, slotId: "slot_a", label: "station 1", doorway: windowAt(0, 60), encounter: windowAt(60, 900), note: windowAt(960, 300) },
      { stationOrder: 2, slotId: "slot_b", label: "station 2", doorway: windowAt(1260, 60), encounter: windowAt(1320, 900), note: windowAt(2220, 300) },
    ],
    breakCheckpoints: [],
    breakWindows: [],
    totalStationTimeSeconds: 2520,
    totalBreakTimeSeconds: 0,
    totalFormTimeSeconds: 2520,
  };
}

describe("POST /exam-codes (faculty)", () => {
  it("makes a code shown once, shaped XXXX-XXXX with no look-alikes, recording a random learner id not the label", async () => {
    stubLocalEnv();
    const { app } = compose();
    const created = await makeCode(app);

    expect(typeof created["code"]).toBe("string");
    const code = created["code"] as string;
    expect(code).toMatch(/^[2-9A-HJ-NP-TV-Z]{4}-[2-9A-HJ-NP-TV-Z]{4}$/u);
    expect(code).not.toMatch(/[01OIL]/u);
    expect(created["examFormId"]).toBe(FORM_ID);
    expect(created["learnerLabel"]).toBe("Seat 4");
    expect(created["learnerId"]).not.toBe("Seat 4");
    expect(created["learnerId"]).toMatch(/^learner_/u);
    const spanMs = Date.parse(created["validUntil"] as string) - Date.parse(created["validFrom"] as string);
    expect(spanMs).toBe(24 * 60 * 60 * 1000);
    expect(created["state"]).toBe("unused");
    expect(JSON.stringify(created)).not.toContain("codeHash");
  });

  it("refuses a learner creating a code and a token-less hosted caller", async () => {
    stubLocalEnv();
    const { app } = compose();
    const learnerResponse = await postJson(app, "/exam-codes", { examFormId: FORM_ID, learnerLabel: "Seat 1" }, bearer(LEARNER));
    expect(learnerResponse.status).toBe(403);
    await expect(learnerResponse.json()).resolves.toMatchObject({ reason: "faculty_role_required" });

    stubHostedEnv();
    const hosted = compose();
    const noToken = await postJson(hosted.app, "/exam-codes", { examFormId: FORM_ID, learnerLabel: "Seat 1" });
    expect(noToken.status).toBe(401);
  });

  it("rejects a missing exam, a blank label and a window over 14 days", async () => {
    stubLocalEnv();
    const { app } = compose();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ learnerLabel: "Seat 1" }, "invalid_exam_form"],
      [{ examFormId: "  ", learnerLabel: "Seat 1" }, "invalid_exam_form"],
      [{ examFormId: FORM_ID, learnerLabel: "   " }, "invalid_learner_label"],
      [{ examFormId: FORM_ID, learnerLabel: "Seat 1", windowHours: 24 * 15 }, "invalid_window"],
      [{ examFormId: FORM_ID, learnerLabel: "Seat 1", windowHours: 0 }, "invalid_window"],
      [{ examFormId: FORM_ID, learnerLabel: "Seat 1", validFrom: "not-a-date" }, "invalid_window"],
      [{ examFormId: FORM_ID, learnerLabel: "Seat 1", validFrom: "2026-01-01T00:00:00.000Z", validUntil: "2026-01-20T00:00:00.000Z" }, "invalid_window"],
      [{ examFormId: FORM_ID, learnerLabel: "Seat 1", validUntil: "2020-01-01T00:00:00.000Z" }, "invalid_window"],
    ];
    for (const [body, reason] of cases) {
      const response = await postJson(app, "/exam-codes", body, bearer(FACULTY));
      expect(response.status, JSON.stringify(body)).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ reason });
    }
  });

  it("lists codes without showing them, with faculty-chosen label, exam, window and state", async () => {
    stubLocalEnv();
    const { app } = compose();
    const created = await makeCode(app, { learnerLabel: "Desk B" });

    const learnerList = await app.request("/exam-codes", { headers: bearer(LEARNER) });
    expect(learnerList.status).toBe(403);

    const response = await app.request("/exam-codes", { headers: bearer(FACULTY) });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { examCodes: Array<Record<string, unknown>> };
    expect(body.examCodes).toHaveLength(1);
    expect(body.examCodes[0]).toMatchObject({
      codeId: created["codeId"],
      examFormId: FORM_ID,
      learnerLabel: "Desk B",
      state: "unused",
    });
    const serialised = JSON.stringify(body);
    expect(serialised).not.toContain(created["code"] as string);
    expect(serialised).not.toContain("codeHash");
  });
});

describe("POST /exam-codes/sign-in", () => {
  it("signs the same learner in again with capitals, spaces and the dash ignored, token capped at the window and 12 hours", async () => {
    stubLocalEnv();
    const { app } = compose();
    const created = await makeCode(app, { windowHours: 72 });
    const code = created["code"] as string;

    const first = await signInToken(app, code);
    expect(first.learnerId).toBe(created["learnerId"]);
    const verified = verifyAuthToken({ token: first.token, secret: DEFAULT_DEV_AUTH_SECRET });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.identity).toMatchObject({
        role: "learner",
        learnerId: created["learnerId"],
        examFormId: FORM_ID,
        examCodeId: created["codeId"],
      });
      const nowSeconds = Math.floor(Date.now() / 1000);
      expect(verified.expiresAt).toBeLessThanOrEqual(nowSeconds + 12 * 3600);
      expect(verified.expiresAt * 1000).toBeLessThanOrEqual(Date.parse(created["validUntil"] as string));
    }

    const sloppy = `  ${code.toLowerCase().replace("-", " ")} `;
    const again = await signInToken(app, sloppy);
    expect(again.learnerId).toBe(first.learnerId);

    const noDash = await signInToken(app, code.replace("-", ""));
    expect(noDash.learnerId).toBe(first.learnerId);
  });

  it("gives wrong, expired and withdrawn codes one and the same answer, never echoing the code", async () => {
    stubLocalEnv();
    const { app } = compose();
    const live = await makeCode(app);
    const expired = await makeCode(app, {
      learnerLabel: "Old seat",
      validFrom: "2020-01-01T00:00:00.000Z",
      validUntil: "2020-01-02T00:00:00.000Z",
    });
    const withdrawn = await makeCode(app, { learnerLabel: "Gone seat" });
    const withdrawResponse = await postJson(app, `/exam-codes/${withdrawn["codeId"]}/withdraw`, {}, bearer(FACULTY));
    expect(withdrawResponse.status).toBe(200);

    const wrongCode = "ZZZZ-ZZZZ";
    const answers: string[] = [];
    for (const code of [wrongCode, expired["code"] as string, withdrawn["code"] as string, "x", ""]) {
      const response = await signIn(app, code, { "x-forwarded-for": `203.0.113.${answers.length + 1}` });
      expect(response.status).toBe(401);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual(GENERIC_FAILURE);
      if (code.length >= 4) {
        expect(text).not.toContain(code);
      }
      answers.push(text);
    }
    expect(new Set(answers).size).toBe(1);
    // The live code still works after the failures above (failure limit is per address).
    await expect(signInToken(app, live["code"] as string)).resolves.toMatchObject({ learnerId: live["learnerId"] });
  });

  it("limits wrong tries per address with the plain wait-a-minute line, then refuses even a correct code until the window passes", async () => {
    stubLocalEnv();
    const { app } = compose();
    const created = await makeCode(app);
    const headers = { "x-forwarded-for": "198.51.100.7" };
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await signIn(app, "2222-2222", headers);
      expect(response.status).toBe(401);
    }
    const limited = await signIn(app, created["code"] as string, headers);
    expect(limited.status).toBe(429);
    await expect(limited.text()).resolves.toBe("Too many tries. Wait a minute.");
    // A different address is unaffected.
    const other = await signIn(app, created["code"] as string, { "x-forwarded-for": "198.51.100.8" });
    expect(other.status).toBe(200);
  });

  it("hosted: counts wrong tries by the last forwarded entry, not an invented first one", async () => {
    stubHostedEnv();
    const { app } = compose();
    const created = await makeCode(app, {}, bearer(FACULTY, HOSTED_SECRET));
    // The caller invents a new first entry on every try; the front end's own
    // entry (last, with its port) stays the same, so the limit still lands.
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await signIn(app, "2222-2222", { "x-forwarded-for": `203.0.113.${attempt + 1}, 198.51.100.77:54321` });
      expect(response.status).toBe(401);
    }
    const limited = await signIn(app, created["code"] as string, { "x-forwarded-for": "203.0.113.250, 198.51.100.77:9999" });
    expect(limited.status).toBe(429);
    // A different last entry is a different caller and is unaffected.
    const other = await signIn(app, created["code"] as string, { "x-forwarded-for": "203.0.113.250, 198.51.100.78:9999" });
    expect(other.status).toBe(200);
  });

  it("limits wrong tries overall across addresses", async () => {
    stubLocalEnv();
    const { app } = compose();
    await makeCode(app);
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const response = await signIn(app, "2222-2222", { "x-forwarded-for": `192.0.2.${(attempt % 250) + 1}` });
      expect(response.status).toBe(401);
    }
    const limited = await signIn(app, "2222-2222", { "x-forwarded-for": "192.0.2.250" });
    expect(limited.status).toBe(429);
    await expect(limited.text()).resolves.toBe("Too many tries. Wait a minute.");
  });

  it("lets a token-less hosted caller sign in while other routes still refuse token-less calls", async () => {
    stubHostedEnv();
    const { app } = compose();
    const created = await makeCode(app, {}, bearer(FACULTY, HOSTED_SECRET));
    const response = await signIn(app, created["code"] as string);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { accessToken: string; learnerId: string };
    expect(body.learnerId).toBe(created["learnerId"]);
    const verified = verifyAuthToken({ token: body.accessToken, secret: HOSTED_SECRET });
    expect(verified.ok).toBe(true);

    const providers = await app.request("/providers/health");
    expect(providers.status).toBe(401);
  });
});

describe("withdrawal and exam scope where the token is used", () => {
  it("stops an already-signed-in learner at the next API call and refuses the code at sign-in", async () => {
    stubLocalEnv();
    const { app } = compose();
    const created = await makeCode(app);
    const { token } = await signInToken(app, created["code"] as string);
    const headers = { authorization: `Bearer ${token}` };

    const before = await app.request("/providers/health", { headers });
    expect(before.status).toBe(200);

    const withdrawResponse = await postJson(app, `/exam-codes/${created["codeId"]}/withdraw`, {}, bearer(FACULTY));
    expect(withdrawResponse.status).toBe(200);
    await expect(withdrawResponse.json()).resolves.toMatchObject({ state: "withdrawn" });

    const after = await app.request("/providers/health", { headers });
    expect(after.status).toBe(401);
    await expect(after.json()).resolves.toEqual({ error: "unauthorized", reason: "invalid_token" });

    const again = await signIn(app, created["code"] as string);
    expect(again.status).toBe(401);
    await expect(again.json()).resolves.toEqual(GENERIC_FAILURE);

    // Re-withdrawing is idempotent; an unknown id is a plain 404.
    const repeat = await postJson(app, `/exam-codes/${created["codeId"]}/withdraw`, {}, bearer(FACULTY));
    expect(repeat.status).toBe(200);
    const missing = await postJson(app, "/exam-codes/no-such-code/withdraw", {}, bearer(FACULTY));
    expect(missing.status).toBe(404);
    const learnerWithdraw = await postJson(app, `/exam-codes/${created["codeId"]}/withdraw`, {}, bearer(LEARNER));
    expect(learnerWithdraw.status).toBe(403);
  });

  it("the shared bearer decision refuses withdrawn and ended exam-code tokens and passes live ones", async () => {
    stubLocalEnv();
    const composed = compose();
    const created = await makeCode(composed.app);
    const { token } = await signInToken(composed.app, created["code"] as string);

    await expect(authorizeBearerToken(composed.context, token)).resolves.toMatchObject({ ok: true });

    const withdrawResponse = await postJson(composed.app, `/exam-codes/${created["codeId"]}/withdraw`, {}, bearer(FACULTY));
    expect(withdrawResponse.status).toBe(200);
    await expect(authorizeBearerToken(composed.context, token)).resolves.toEqual({ ok: false, error: "invalid_token" });

    // A token minted for a code whose window has already ended is refused too.
    const ended = await makeCode(composed.app, {
      learnerLabel: "Ended seat",
      validFrom: "2020-01-01T00:00:00.000Z",
      validUntil: "2020-01-02T00:00:00.000Z",
    });
    const endedToken = signExamCodeLearnerToken({
      secret: DEFAULT_DEV_AUTH_SECRET,
      learnerId: ended["learnerId"] as string,
      examFormId: FORM_ID,
      examCodeId: ended["codeId"] as string,
      ttlSeconds: 60,
    }).token;
    await expect(authorizeBearerToken(composed.context, endedToken)).resolves.toEqual({ ok: false, error: "invalid_token" });
  });

  it("moves a code from unused to in-use after its first sign-in", async () => {
    stubLocalEnv();
    const { app } = compose();
    const created = await makeCode(app);
    await signInToken(app, created["code"] as string);
    const response = await app.request("/exam-codes", { headers: bearer(FACULTY) });
    const body = (await response.json()) as { examCodes: Array<Record<string, unknown>> };
    expect(body.examCodes[0]?.["state"]).toBe("in-use");
    expect(body.examCodes[0]?.["firstUsedAt"]).toBeTypeOf("string");
  });

  it("opens only its own exam: another form, another learner's run, a faculty route and a mismatched session are refused", async () => {
    stubLocalEnv();
    type Run = Parameters<NonNullable<ApiPersistenceSink["saveAssembledExamRun"]>>[1];
    type Code = Parameters<NonNullable<ApiPersistenceSink["saveExamCode"]>>[0];
    const runs = new Map<string, Run>();
    const codes = new Map<string, Code>();
    const stored: ApiPersistenceSink = {
      saveAssembledExamRun: (id, run) => { runs.set(id, run); },
      getAssembledExamRun: (id) => runs.get(id),
      saveExamCode: (code) => { codes.set(code.codeId, code); },
      getExamCodeById: (id) => codes.get(id),
      getExamCodeByHash: (hash) => [...codes.values()].find((code) => code.codeHash === hash),
    };
    const { app } = compose(stored);
    const created = await makeCode(app);
    const { token, learnerId } = await signInToken(app, created["code"] as string);
    const headers = { authorization: `Bearer ${token}` };

    const startBody = (examFormId: string, examRunId: string) => ({
      learnerId,
      consentAccepted: true,
      examRunId,
      examForm: examForm(examFormId),
      timingPlan: timingPlan(),
    });

    const ownRun = await postJson(app, ASSEMBLED_EXAM_RUNS_PATH, startBody(FORM_ID, "exam_run_code_own"), headers);
    expect(ownRun.status).toBe(201);

    const otherForm = await postJson(app, ASSEMBLED_EXAM_RUNS_PATH, startBody(OTHER_FORM_ID, "exam_run_code_other_form"), headers);
    expect(otherForm.status).toBe(403);
    await expect(otherForm.json()).resolves.toMatchObject({ reason: "exam_mismatch" });

    const readOwn = await app.request("/exam-runs/exam_run_code_own", { headers });
    expect(readOwn.status).toBe(200);

    const otherLearner = bearer({ subject: "someone_else", role: "learner", learnerId: "someone_else" });
    const readTheirs = await app.request("/exam-runs/exam_run_code_own", { headers: otherLearner });
    expect(readTheirs.status).toBe(403);

    const facultyRoute = await postJson(app, "/exam-codes", { examFormId: FORM_ID, learnerLabel: "Seat 9" }, headers);
    expect(facultyRoute.status).toBe(403);

    const ticketAsObserver = await postJson(app, "/exam-room/tickets", { purpose: "observer", room: "exam-room-1" }, headers);
    expect(ticketAsObserver.status).toBe(403);

    const session = await postJson(app, "/sessions", {
      learnerId,
      consentAccepted: true,
      scenarioId: SCENARIO_A,
      assembledStation: {
        examRunId: "exam_run_code_own",
        scenarioId: SCENARIO_A,
        stationOrder: 1,
        formTiming: { encounter: windowAt(60, 900), note: windowAt(960, 300) },
      },
    }, headers);
    expect(session.status).toBe(201);

    // A second code for the other form cannot start a session inside this run.
    const otherCreated = await makeCode(app, { examFormId: OTHER_FORM_ID, learnerLabel: "Other seat" });
    const otherToken = (await signInToken(app, otherCreated["code"] as string)).token;
    const mismatchedSession = await postJson(app, "/sessions", {
      consentAccepted: true,
      scenarioId: SCENARIO_A,
      assembledStation: {
        examRunId: "exam_run_code_own",
        scenarioId: SCENARIO_A,
        stationOrder: 1,
        formTiming: { encounter: windowAt(60, 900), note: windowAt(960, 300) },
      },
    }, { authorization: `Bearer ${otherToken}` });
    expect(mismatchedSession.status).toBe(403);
    await expect(mismatchedSession.json()).resolves.toMatchObject({ reason: "exam_mismatch" });

    // A restarted server knows the run only from storage and refuses it too.
    const restarted = compose(stored).app;
    const afterRestart = await postJson(restarted, "/sessions", {
      consentAccepted: true,
      scenarioId: SCENARIO_A,
      assembledStation: {
        examRunId: "exam_run_code_own",
        scenarioId: SCENARIO_A,
        stationOrder: 1,
        formTiming: { encounter: windowAt(60, 900), note: windowAt(960, 300) },
      },
    }, { authorization: `Bearer ${otherToken}` });
    expect(afterRestart.status).toBe(403);
    await expect(afterRestart.json()).resolves.toMatchObject({ reason: "exam_mismatch" });
  });

  it("stores only the keyed hash through the persistence sink, never the plain code", async () => {
    stubLocalEnv();
    const saved: ApiExamCodeRecord[] = [];
    const persistence: ApiPersistenceSink = {
      saveExamCode(incoming) {
        const copy = { ...incoming };
        const existing = saved.findIndex((candidate) => candidate.codeId === incoming.codeId);
        if (existing >= 0) saved[existing] = copy;
        else saved.push(copy);
      },
      getExamCodeByHash(codeHash) {
        return saved.find((candidate) => candidate.codeHash === codeHash);
      },
      listExamCodes() {
        return [...saved];
      },
    };
    const { app } = compose(persistence);
    const created = await makeCode(app);
    const code = created["code"] as string;
    await signInToken(app, code);

    expect(saved).toHaveLength(1);
    const stored = saved[0] as ApiExamCodeRecord;
    expect(Object.keys(stored)).not.toContain("code");
    const normalised = code.replace("-", "");
    expect(stored.codeHash).not.toBe(normalised);
    expect(stored.codeHash).not.toContain(normalised);
    expect(stored.codeHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(JSON.stringify(stored)).not.toContain(code);
    expect(stored.firstUsedAt).toBeTypeOf("string");
  });
});
