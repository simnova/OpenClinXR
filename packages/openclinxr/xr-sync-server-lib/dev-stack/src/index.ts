/**
 * Public interface of @xr-sync-server-lib/dev-stack, a part of @openclinxr/xr-sync-server.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/xr-sync-server` (RI8):
 * dev-server stack resolution (env-driven scenario/timing selection for the
 * local dev server) moved here; the owner's dev-server script consumes this
 * name in production. This package is strict under the recursive
 * public-interface rules (absent from the existing-packages manifest in
 * architecture-rules, so automatically new) — the name below must keep a
 * non-test consumer outside this package, and tests import this package only
 * through this public entry.
 */
export { resolveDevStack } from "./dev-stack.js";
