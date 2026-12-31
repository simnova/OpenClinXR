import { hasFacultyAccess, resolveSessionLearnerId, signExamRoomTicket } from "@openclinxr/auth";
import { routeById } from "@openclinxr/rest/route-catalog";
import type { Hono } from "hono";
import type { ApiAppContext } from "../api-app-context.js";
import { isRecord } from "../api-support.js";
import type { ApiAppVariables } from "../api-types.js";
import { readJsonBody } from "../json-body.js";

type ExamRoomTicketPurpose = "learner" | "observer" | "review";

/** Short plain room names only: letters, digits, dash, underscore; 1–64 chars. */
const ROOM_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;

function isTicketPurpose(value: unknown): value is ExamRoomTicketPurpose {
  return value === "learner" || value === "observer" || value === "review";
}

/**
 * POST /exam-room/tickets — mint a 60-second signed ticket for the shared
 * room. The caller is already authenticated by the core middleware; this
 * route derives the learner scope from that identity, never from the body.
 */
export function registerExamRoomTicketRoutes(
  app: Hono<{ Variables: ApiAppVariables }>,
  ctx: ApiAppContext,
  enabled = false,
): void {
  const path = routeById("get-exam-room").path;
  app.get(path, (context) => {
    const address = new URL(path, context.req.url);
    // A hosted server sits behind a secure front end and sees plain http itself.
    address.protocol = ctx.auth.hosted || address.protocol === "https:" ? "wss:" : "ws:";
    return context.json({ enabled, wsUrl: enabled ? address.href : null });
  });

  app.post(routeById("create-exam-room-ticket").path, async (context) => {
    const body: unknown = await readJsonBody(context);
    if (!isRecord(body)) {
      return context.json({ error: "invalid_request", reason: "invalid_body" }, 400);
    }
    if (Object.hasOwn(body, "learnerId")) {
      return context.json({ error: "invalid_request", reason: "learner_id_not_allowed" }, 400);
    }

    const purpose = body["purpose"];
    if (!isTicketPurpose(purpose)) {
      return context.json({ error: "invalid_request", reason: "invalid_purpose" }, 400);
    }

    const room = body["room"];
    if (typeof room !== "string" || !ROOM_NAME.test(room)) {
      return context.json({ error: "invalid_request", reason: "invalid_room" }, 400);
    }

    const identity = context.get("identity");
    if (!identity) {
      return context.json({ error: "unauthorized", reason: "missing_token" }, 401);
    }

    if ((purpose === "observer" || purpose === "review") && !hasFacultyAccess(identity)) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }

    const learnerId = resolveSessionLearnerId(identity);
    if (learnerId.trim().length === 0) {
      return context.json({ error: "invalid_request", reason: "learner_id_required" }, 400);
    }

    try {
      const issued = signExamRoomTicket({
        secret: ctx.auth.secret,
        identity,
        purpose,
        room,
        learnerId,
      });
      return context.json({ ticket: issued.ticket, expiresAt: issued.expiresAt });
    } catch (error) {
      if (error instanceof Error && error.message === "exam_room_ticket_faculty_role_required") {
        return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
      }
      return context.json({ error: "ticket_issue_failed" }, 500);
    }
  });
}
