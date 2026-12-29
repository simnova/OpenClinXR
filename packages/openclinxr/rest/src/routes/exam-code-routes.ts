import { hasFacultyAccess, resolveClientAddressFromForwardedFor, signExamCodeLearnerToken } from "@openclinxr/auth";
import { routeById } from "@openclinxr/rest/route-catalog";
import type { Hono } from "hono";
import type { ApiAppContext } from "../api-app-context.js";
import { isRecord } from "../api-support.js";
import type { ApiAppVariables, ApiExamCodeRecord } from "../api-types.js";
import {
  generateExamCode,
  getExamCodeByHash,
  getExamCodeById,
  hashExamCode,
  listExamCodes,
  newExamCodeId,
  newExamCodeLearnerId,
  normaliseExamCode,
  saveExamCode,
  toPublicExamCode,
  withdrawExamCode,
} from "../exam-code-store.js";
import { readJsonBody } from "../json-body.js";

/**
 * Exam-code routes (SIGN3): faculty make, list and withdraw short codes;
 * learners sign in with one. The plain code appears only in the create
 * response. Wrong, expired and withdrawn codes all take the same path to
 * the same answer, and failures are limited per address and overall.
 */

const DEFAULT_WINDOW_HOURS = 24;
const MAX_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_TOKEN_TTL_SECONDS = 12 * 60 * 60;
const FAILURE_WINDOW_MS = 60_000;
// A whole classroom can share one address, and a full limit also refuses
// correct codes: both limits leave room for honest typing mistakes. At the
// overall limit for 14 days, the chance of hitting one of 100 live codes is
// under 0.1 percent.
const FAILURE_LIMIT_PER_ADDRESS = 30;
const FAILURE_LIMIT_OVERALL = 300;
const TOO_MANY_TRIES = "Too many tries. Wait a minute.";
const INVALID_CODE_BODY = {
  error: "invalid_exam_code",
  message: "That code did not work. Check it and try again.",
} as const;

type FailureWindow = { startedAtMs: number; count: number };

function failureWindow(windows: Map<string, FailureWindow>, key: string, nowMs: number): FailureWindow {
  const existing = windows.get(key);
  if (existing === undefined || nowMs - existing.startedAtMs >= FAILURE_WINDOW_MS) {
    const fresh = { startedAtMs: nowMs, count: 0 };
    windows.set(key, fresh);
    return fresh;
  }
  return existing;
}

function parseWindow(body: Record<string, unknown>, now: Date): { validFrom: Date; validUntil: Date } | undefined {
  let validFrom = now;
  if (body["validFrom"] !== undefined) {
    if (typeof body["validFrom"] !== "string") return undefined;
    const parsed = Date.parse(body["validFrom"]);
    if (!Number.isFinite(parsed)) return undefined;
    validFrom = new Date(parsed);
  }
  let validUntil: Date;
  if (body["validUntil"] !== undefined) {
    if (typeof body["validUntil"] !== "string") return undefined;
    const parsed = Date.parse(body["validUntil"]);
    if (!Number.isFinite(parsed)) return undefined;
    validUntil = new Date(parsed);
  } else {
    let windowHours = DEFAULT_WINDOW_HOURS;
    if (body["windowHours"] !== undefined) {
      if (typeof body["windowHours"] !== "number" || !Number.isFinite(body["windowHours"]) || body["windowHours"] <= 0) {
        return undefined;
      }
      windowHours = body["windowHours"];
    }
    validUntil = new Date(validFrom.getTime() + windowHours * 60 * 60 * 1000);
  }
  const spanMs = validUntil.getTime() - validFrom.getTime();
  if (spanMs <= 0 || spanMs > MAX_WINDOW_MS) {
    return undefined;
  }
  return { validFrom, validUntil };
}

export function registerExamCodeRoutes(
  app: Hono<{ Variables: ApiAppVariables }>,
  ctx: ApiAppContext,
): void {
  const perAddress = new Map<string, FailureWindow>();
  const overall = new Map<string, FailureWindow>();

  // Hosted, the last forwarded entry is the front end's own observation and
  // earlier entries may be invented; locally the first entry stays the key.
  const clientKey = (context: { req: { header(name: string): string | undefined } }): string =>
    resolveClientAddressFromForwardedFor(context.req.header("x-forwarded-for"), ctx.auth.hosted)
    || context.req.header("x-real-ip")?.trim() || "unknown";

  const tooManyTries = (key: string, nowMs: number): boolean => {
    for (const [address, window] of perAddress) {
      if (nowMs - window.startedAtMs >= FAILURE_WINDOW_MS) {
        perAddress.delete(address);
      }
    }
    return (
      failureWindow(perAddress, key, nowMs).count >= FAILURE_LIMIT_PER_ADDRESS
      || failureWindow(overall, "all", nowMs).count >= FAILURE_LIMIT_OVERALL
    );
  };

  const recordFailure = (key: string, nowMs: number): void => {
    failureWindow(perAddress, key, nowMs).count += 1;
    failureWindow(overall, "all", nowMs).count += 1;
  };

  app.post(routeById("create-exam-code").path, async (context) => {
    const identity = context.get("identity");
    if (!identity) {
      return context.json({ error: "unauthorized", reason: "missing_token" }, 401);
    }
    if (!hasFacultyAccess(identity)) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }
    const body: unknown = await readJsonBody(context);
    if (!isRecord(body)) {
      return context.json({ error: "invalid_request", reason: "invalid_body" }, 400);
    }
    const examFormId = typeof body["examFormId"] === "string" ? body["examFormId"].trim() : "";
    if (examFormId.length === 0 || examFormId.length > 128) {
      return context.json({ error: "invalid_request", reason: "invalid_exam_form" }, 400);
    }
    const learnerLabel = typeof body["learnerLabel"] === "string" ? body["learnerLabel"].trim() : "";
    if (learnerLabel.length === 0 || learnerLabel.length > 64) {
      return context.json({ error: "invalid_request", reason: "invalid_learner_label" }, 400);
    }
    const now = new Date();
    const window = parseWindow(body, now);
    if (window === undefined) {
      return context.json({ error: "invalid_request", reason: "invalid_window" }, 400);
    }

    let created: { record: ApiExamCodeRecord; code: string } | undefined;
    for (let attempt = 0; attempt < 5 && created === undefined; attempt += 1) {
      const code = generateExamCode();
      const codeHash = hashExamCode(normaliseExamCode(code), ctx.auth.secret);
      if ((await getExamCodeByHash(ctx, codeHash)) !== undefined) {
        continue;
      }
      const record: ApiExamCodeRecord = {
        codeId: newExamCodeId(),
        codeHash,
        examFormId,
        learnerId: newExamCodeLearnerId(),
        learnerLabel,
        createdBy: identity.subject,
        createdAt: now.toISOString(),
        validFrom: window.validFrom.toISOString(),
        validUntil: window.validUntil.toISOString(),
      };
      await saveExamCode(ctx, record);
      created = { record, code };
    }
    if (created === undefined) {
      return context.json({ error: "exam_code_create_failed" }, 500);
    }
    return context.json({ ...toPublicExamCode(created.record, now), code: created.code }, 201);
  });

  app.get(routeById("list-exam-codes").path, async (context) => {
    const identity = context.get("identity");
    if (!identity) {
      return context.json({ error: "unauthorized", reason: "missing_token" }, 401);
    }
    if (!hasFacultyAccess(identity)) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }
    const now = new Date();
    const records = (await listExamCodes(ctx)).toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
    return context.json({ examCodes: records.map((record) => toPublicExamCode(record, now)) });
  });

  app.post(routeById("sign-in-exam-code").path, async (context) => {
    const now = new Date();
    const nowMs = now.getTime();
    const key = clientKey(context);
    if (tooManyTries(key, nowMs)) {
      return context.text(TOO_MANY_TRIES, 429);
    }
    const refuse = (): Response => {
      recordFailure(key, nowMs);
      return context.json(INVALID_CODE_BODY, 401);
    };

    let codeValue = "";
    try {
      const body: unknown = await readJsonBody(context);
      if (isRecord(body) && typeof body["code"] === "string") {
        codeValue = body["code"];
      }
    } catch {
      return refuse();
    }

    const codeHash = hashExamCode(normaliseExamCode(codeValue), ctx.auth.secret);
    const record = await getExamCodeByHash(ctx, codeHash);
    const inWindow = record !== undefined
      && Date.parse(record.validFrom) <= nowMs
      && nowMs < Date.parse(record.validUntil);
    if (record === undefined || record.withdrawnAt !== undefined || !inWindow) {
      return refuse();
    }

    const windowSecondsLeft = Math.floor((Date.parse(record.validUntil) - nowMs) / 1000);
    const ttlSeconds = Math.min(MAX_TOKEN_TTL_SECONDS, windowSecondsLeft);
    if (ttlSeconds < 1) {
      return refuse();
    }
    const used: ApiExamCodeRecord = {
      ...record,
      firstUsedAt: record.firstUsedAt ?? now.toISOString(),
      lastUsedAt: now.toISOString(),
    };
    await saveExamCode(ctx, used);
    try {
      const issued = signExamCodeLearnerToken({
        secret: ctx.auth.secret,
        learnerId: record.learnerId,
        examFormId: record.examFormId,
        examCodeId: record.codeId,
        ttlSeconds,
      });
      return context.json({
        accessToken: issued.token,
        learnerId: record.learnerId,
        examFormId: record.examFormId,
        expiresAt: issued.expiresAt,
        validUntil: record.validUntil,
      });
    } catch {
      return context.json({ error: "exam_code_sign_in_failed" }, 500);
    }
  });

  app.post(routeById("withdraw-exam-code").path, async (context) => {
    const identity = context.get("identity");
    if (!identity) {
      return context.json({ error: "unauthorized", reason: "missing_token" }, 401);
    }
    if (!hasFacultyAccess(identity)) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }
    const codeId = context.req.param("codeId")?.trim() ?? "";
    const record = codeId.length > 0 ? await getExamCodeById(ctx, codeId) : undefined;
    if (record === undefined) {
      return context.json({ error: "exam_code_not_found" }, 404);
    }
    const now = new Date();
    const updated = (await withdrawExamCode(ctx, codeId, now.toISOString())) ?? record;
    return context.json(toPublicExamCode(updated, now));
  });
}
