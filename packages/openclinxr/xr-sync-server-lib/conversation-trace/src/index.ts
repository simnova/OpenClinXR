/**
 * Public interface of @xr-sync-server-lib/conversation-trace, a part of @openclinxr/xr-sync-server.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/xr-sync-server` (RI16):
 * the pure conversation-trace reducer/replay, live tracer, cast-trace helpers and
 * replay caption bank moved here (on top of `@xr-sync-server-lib/topic-menu`);
 * the owner's room/server/station-replay consume these names in production, and
 * `replayConversationTrace` is consumed by the owner's published
 * `./conversation-replay` subpath entry. This package is strict under the
 * recursive public-interface rules.
 */
export { readCastContext, replayBaselineForCast } from "./conversation-trace-cast.js";
export type { C3ScriptedReply, ConversationTrace, ConversationTraceEvent } from "./conversation-trace.js";
export { C3_REPLY_TABLE, CONVERSATION_TRACE_FILE_SUFFIX, CONVERSATION_TRACE_SCHEMA, pickC3Reply, replayConversationTrace } from "./conversation-trace.js";
export { ConversationTracer } from "./conversation-tracer.js";
export type { ReplayCaptionBank } from "./replay-captions.js";
export { createReplayCaptionBank, firstUnresolvedReply } from "./replay-captions.js";
