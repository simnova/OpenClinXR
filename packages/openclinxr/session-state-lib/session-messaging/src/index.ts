/**
 * Public interface of @session-state-lib/session-messaging, a part of @openclinxr/session-state.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/session-state` (RI16):
 * the design-only WebSocket station-record message constructors moved here
 * (on `@session-state-lib/session-records`); the owner entrypoint re-exports
 * them by package name. This package is strict under the recursive
 * public-interface rules.
 */
export { createActorInteractionRouteMessage, createActorInteractionRoutedMessage, createSessionStateClinicalEventMessage, createSessionStateSnapshotMessage, createSpatialActorTransformMessage, evaluateSessionStateWebSocketMessageDesign } from "./session-messaging.js";
