import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { AuthIdentity } from "@openclinxr/auth";
import type { ApiAppContext } from "./api-app-context.js";
import type { ApiExamCodeRecord } from "./api-types.js";

/**
 * Exam-code storage and hashing (SIGN3).
 *
 * A code is 8 characters from a 30-character alphabet with no look-alikes
 * (no 0, O, 1, I, L) and no U. The plain code exists only in the create response;
 * storage keeps an HMAC-SHA256 of the normalised code under a key derived
 * from the server secret, so neither the database nor a log ever holds a
 * usable code. When the persistence sink offers an exam-code store (the
 * MongoDB sink in `@openclinxr/data-mongodb`) it is used; otherwise the
 * app-context memory map is the store, which is the local-work pattern the
 * other in-memory state follows.
 */

/** Letters/digits without look-alikes: 2-9 (8) + A-Z minus I, L, O, U (22) = 30. */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;
/** Derivation label so exam-code hashes never collide with token signatures. */
const CODE_HASH_LABEL = "openclinxr-exam-code-v1";

export type ExamCodeState = "unused" | "in-use" | "expired" | "withdrawn";

export function generateExamCode(): string {
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Normalise a typed code: capitals, spaces and dashes do not matter.
 * Unknown characters are kept (upper-cased) so they simply fail the lookup.
 */
export function normaliseExamCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]/gu, "");
}

function deriveCodeKey(serverSecret: string): Buffer {
  return createHmac("sha256", serverSecret).update(CODE_HASH_LABEL, "utf8").digest();
}

export function hashExamCode(normalisedCode: string, serverSecret: string): string {
  return createHmac("sha256", deriveCodeKey(serverSecret)).update(normalisedCode, "utf8").digest("hex");
}

export function examCodeHashMatches(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

export function newExamCodeId(): string {
  return randomUUID();
}

export function newExamCodeLearnerId(): string {
  return `learner_${randomBytes(9).toString("hex")}`;
}

export function examCodeState(record: ApiExamCodeRecord, now: Date): ExamCodeState {
  if (record.withdrawnAt !== undefined) {
    return "withdrawn";
  }
  if (now.getTime() >= Date.parse(record.validUntil)) {
    return "expired";
  }
  return record.firstUsedAt === undefined ? "unused" : "in-use";
}

/** The public view of a code record: label, exam, window and state, never the code or its hash. */
export function toPublicExamCode(record: ApiExamCodeRecord, now: Date): Record<string, unknown> {
  return {
    codeId: record.codeId,
    examFormId: record.examFormId,
    learnerLabel: record.learnerLabel,
    learnerId: record.learnerId,
    createdAt: record.createdAt,
    validFrom: record.validFrom,
    validUntil: record.validUntil,
    state: examCodeState(record, now),
    ...(record.firstUsedAt !== undefined ? { firstUsedAt: record.firstUsedAt } : {}),
    ...(record.lastUsedAt !== undefined ? { lastUsedAt: record.lastUsedAt } : {}),
    ...(record.withdrawnAt !== undefined ? { withdrawnAt: record.withdrawnAt } : {}),
  };
}

export async function saveExamCode(ctx: ApiAppContext, record: ApiExamCodeRecord): Promise<void> {
  if (ctx.persistence.saveExamCode) {
    await ctx.persistence.saveExamCode(record);
    return;
  }
  ctx.examCodes.set(record.codeId, record);
}

export async function getExamCodeByHash(ctx: ApiAppContext, codeHash: string): Promise<ApiExamCodeRecord | undefined> {
  if (ctx.persistence.getExamCodeByHash) {
    return (await ctx.persistence.getExamCodeByHash(codeHash)) ?? undefined;
  }
  for (const record of ctx.examCodes.values()) {
    if (examCodeHashMatches(record.codeHash, codeHash)) {
      return record;
    }
  }
  return undefined;
}

export async function getExamCodeById(ctx: ApiAppContext, codeId: string): Promise<ApiExamCodeRecord | undefined> {
  if (ctx.persistence.getExamCodeById) {
    return (await ctx.persistence.getExamCodeById(codeId)) ?? undefined;
  }
  return ctx.examCodes.get(codeId);
}

export async function listExamCodes(ctx: ApiAppContext): Promise<ApiExamCodeRecord[]> {
  if (ctx.persistence.listExamCodes) {
    return await ctx.persistence.listExamCodes();
  }
  return [...ctx.examCodes.values()];
}

/**
 * A token issued by an exam code stays usable only while its code does:
 * withdrawal, the end of the window, or a missing record stops it where the
 * token is used (HTTP middleware and the voice WebSocket upgrade gate share
 * this one check). Tokens without an exam code are unaffected.
 */
export async function examCodeLearnerTokenStillValid(ctx: ApiAppContext, identity: AuthIdentity): Promise<boolean> {
  if (identity.examCodeId === undefined) {
    return true;
  }
  const record = await getExamCodeById(ctx, identity.examCodeId);
  return record !== undefined && record.withdrawnAt === undefined && Date.now() < Date.parse(record.validUntil);
}

export async function withdrawExamCode(
  ctx: ApiAppContext,
  codeId: string,
  withdrawnAt: string,
): Promise<ApiExamCodeRecord | undefined> {
  if (ctx.persistence.withdrawExamCode) {
    const updated = await ctx.persistence.withdrawExamCode(codeId, withdrawnAt);
    return updated ?? undefined;
  }
  const record = ctx.examCodes.get(codeId);
  if (record === undefined) {
    return undefined;
  }
  const updated = { ...record, withdrawnAt: record.withdrawnAt ?? withdrawnAt };
  ctx.examCodes.set(codeId, updated);
  return updated;
}
