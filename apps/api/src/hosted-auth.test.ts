import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { createBunServerConfig } from "@openclinxr/rest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signAuthToken } from "../test/test-auth-token.js";
import { createNodeServerConfig, createOpenClinXrApiStartup } from "./api-bootstrap.js";

const HOSTED_SECRET = "hosted-test-secret-0123456789abcdef";
const LEARNER = { subject: "learner_a", role: "learner", learnerId: "learner_a" } as const;

function stubLocalEnv(): void {
  vi.stubEnv("OPENCLINXR_HOSTED", "");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("WEBSITE_SITE_NAME", "");
  vi.stubEnv("FUNCTIONS_WORKER_RUNTIME", "");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", "");
}

function stubHostedEnv(secret: string = HOSTED_SECRET): void {
  stubLocalEnv();
  vi.stubEnv("OPENCLINXR_HOSTED", "1");
  vi.stubEnv("OPENCLINXR_AUTH_SECRET", secret);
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
});
