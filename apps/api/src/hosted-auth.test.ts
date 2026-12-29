import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { createBunServerConfig } from "@openclinxr/rest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signAuthToken } from "../test/test-auth-token.js";
import { isRoomMatchmakePath } from "@openclinxr/xr-sync-server";
import {
  createNodeServerConfig,
  createOpenClinXrApiStartup,
  EXAM_ROOM_PATH_PREFIX,
  examRoomEnabled,
  resolveExamRoomCheckpointDir,
} from "./api-bootstrap.js";

const HOSTED_SECRET = "hosted-test-secret-0123456789abcdef";
const LEARNER = { subject: "learner_a", role: "learner", learnerId: "learner_a" } as const;

function stubLocalEnv(): void {
  vi.stubEnv("OPENCLINXR_HOSTED", "");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("WEBSITE_SITE_NAME", "");
  vi.stubEnv("FUNCTIONS_WORKER_RUNTIME", "");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", "");
  vi.stubEnv("OPENCLINXR_CORS_ALLOWED_ORIGINS", "");
}

function stubHostedEnv(secret: string = HOSTED_SECRET): void {
  stubLocalEnv();
  vi.stubEnv("OPENCLINXR_HOSTED", "1");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", secret);
  vi.stubEnv("OPENCLINXR_CORS_ALLOWED_ORIGINS", "https://admin.example.com");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("API start-up auth posture", () => {
  it("keeps local start-up unchanged and binds the Node server to loopback", async () => {
    stubLocalEnv();
    const startup = createOpenClinXrApiStartup().startUp();

    const config = createNodeServerConfig(startup, { port: 4321 });
    expect(config.hostname).toBe("127.0.0.1");

    const bunConfig = createBunServerConfig(startup, { port: 4322 });
    expect(bunConfig.hostname).toBe("127.0.0.1");

    const providers = await startup.fetch(new Request("http://localhost/providers/health"));
    expect(providers.status).toBe(200);

    const ticket = await startup.fetch(new Request("http://localhost/exam-room/tickets", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${signAuthToken({ identity: LEARNER, secret: DEFAULT_DEV_AUTH_SECRET })}`,
      },
      body: JSON.stringify({ purpose: "learner", room: "exam-room-1" }),
    }));
    expect(ticket.status).toBe(200);
  });

  it("fails hosted start-up when the environment secret is missing or unusable", () => {
    stubHostedEnv("");
    expect(() => createOpenClinXrApiStartup().startUp()).toThrow(/OPENCLINXR_AUTH_SECRET/);

    stubHostedEnv(DEFAULT_DEV_AUTH_SECRET);
    expect(() => createOpenClinXrApiStartup().startUp()).toThrow(/not the local development default/);
  });

  it("binds every interface when hosted, exempts only /health, and issues tickets for env-secret tokens", async () => {
    stubHostedEnv();
    const startup = createOpenClinXrApiStartup().startUp();

    expect(createNodeServerConfig(startup, { port: 4321 }).hostname).toBe("0.0.0.0");
    expect(createBunServerConfig(startup, { port: 4322 }).hostname).toBe("0.0.0.0");

    const health = await startup.fetch(new Request("http://localhost/health"));
    expect(health.status).toBe(200);

    const providers = await startup.fetch(new Request("http://localhost/providers/health"));
    expect(providers.status).toBe(401);

    const ticket = await startup.fetch(new Request("http://localhost/exam-room/tickets", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${signAuthToken({ identity: LEARNER, secret: HOSTED_SECRET })}`,
      },
      body: JSON.stringify({ purpose: "learner", room: "exam-room-1" }),
    }));
    expect(ticket.status).toBe(200);
    const body = (await ticket.json()) as { ticket: string; expiresAt: number };
    expect(body.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("SIGN3: a hosted learner signs in with a faculty-made exam code, and withdrawal stops the token", async () => {
    stubHostedEnv();
    const startup = createOpenClinXrApiStartup().startUp();
    const faculty = { subject: "faculty_1", role: "faculty" } as const;
    const facultyHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${signAuthToken({ identity: faculty, secret: HOSTED_SECRET })}`,
    };

    const created = await startup.fetch(new Request("http://localhost/exam-codes", {
      method: "POST",
      headers: facultyHeaders,
      body: JSON.stringify({ examFormId: "form_openclinxr_pilot_001", learnerLabel: "Seat 2" }),
    }));
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { code: string; codeId: string };

    const signIn = await startup.fetch(new Request("http://localhost/exam-codes/sign-in", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: createdBody.code.toLowerCase() }),
    }));
    expect(signIn.status).toBe(200);
    const signInBody = (await signIn.json()) as { accessToken: string; learnerId: string };
    expect(signInBody.learnerId).not.toBe("Seat 2");

    const learnerHeaders = { authorization: `Bearer ${signInBody.accessToken}` };
    const providers = await startup.fetch(new Request("http://localhost/providers/health", { headers: learnerHeaders }));
    expect(providers.status).toBe(200);

    const withdrawn = await startup.fetch(new Request(`http://localhost/exam-codes/${createdBody.codeId}/withdraw`, {
      method: "POST",
      headers: facultyHeaders,
      body: "{}",
    }));
    expect(withdrawn.status).toBe(200);

    const afterWithdraw = await startup.fetch(new Request("http://localhost/providers/health", { headers: learnerHeaders }));
    expect(afterWithdraw.status).toBe(401);
  });
});

describe("shared exam room hosting switches", () => {
  it("runs the room only when OPENCLINXR_EXAM_ROOM is exactly 1", () => {
    expect(examRoomEnabled({ OPENCLINXR_EXAM_ROOM: "1" })).toBe(true);
    expect(examRoomEnabled({ OPENCLINXR_EXAM_ROOM: "0" })).toBe(false);
    expect(examRoomEnabled({ OPENCLINXR_EXAM_ROOM: "true" })).toBe(false);
    expect(examRoomEnabled({})).toBe(false);
  });

  it("takes only matchmaking under /exam-room for the room, never the ticket route", () => {
    expect(isRoomMatchmakePath("/exam-room/matchmake/joinOrCreate/encounter", EXAM_ROOM_PATH_PREFIX)).toBe(true);
    expect(isRoomMatchmakePath("/exam-room/matchmake/joinOrCreate/encounter?x=1", EXAM_ROOM_PATH_PREFIX)).toBe(true);
    expect(isRoomMatchmakePath("/exam-room/tickets", EXAM_ROOM_PATH_PREFIX)).toBe(false);
    expect(isRoomMatchmakePath("/health", EXAM_ROOM_PATH_PREFIX)).toBe(false);
    expect(isRoomMatchmakePath(undefined, EXAM_ROOM_PATH_PREFIX)).toBe(false);
  });

  it("keeps the checkpoint folder from the setting, defaulting under the working directory", () => {
    expect(resolveExamRoomCheckpointDir({ OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR: "/var/checkpoints" }, "/work")).toBe("/var/checkpoints");
    expect(resolveExamRoomCheckpointDir({}, "/work")).toBe("/work/exam-room-checkpoints");
    expect(resolveExamRoomCheckpointDir({ OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR: "" }, "/work")).toBe("/work/exam-room-checkpoints");
  });

  it("refuses the default checkpoint folder in hosted mode and keeps it locally", () => {
    expect(() => resolveExamRoomCheckpointDir({}, "/work", true)).toThrow(/OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR/);
    expect(() => resolveExamRoomCheckpointDir({ OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR: "  " }, "/work", true)).toThrow(/OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR/);
    expect(resolveExamRoomCheckpointDir({ OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR: "/home/checkpoints" }, "/work", true)).toBe("/home/checkpoints");
    expect(resolveExamRoomCheckpointDir({}, "/work", false)).toBe("/work/exam-room-checkpoints");
  });
});
