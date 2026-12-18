import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { nodeConfig } from "@cellix/config-vitest/node";
import { defaultClientConditions, defaultServerConditions } from "vite";
import { defineConfig, mergeConfig } from "vitest/config";

const actorAudioRuntimeDist = fileURLToPath(new URL("./packages/openclinxr/xr-dialogue/dist/actor-audio-runtime.js", import.meta.url));
const actorAudioRuntimeSource = fileURLToPath(new URL("./packages/openclinxr/xr-dialogue/src/actor-audio-runtime.ts", import.meta.url));

/**
 * Root tools runner. CellixJS: every package mergeConfig(nodeConfig, …).
 * Worktree exclude lives in nodeConfig — Vitest does not read .gitignore
 * (measured 2026-08-30: nested .claude/.grok worktrees doubled test files).
 */
export default mergeConfig(nodeConfig, defineConfig({
  // Workspace packages export `openclinxr-source` -> `src/` beside `dist/`, so
  // root runs read fresh source with no build. Setting conditions replaces
  // Vite's default list, so spread `default{Client,Server}Conditions` (whose
  // `development|production` placeholder Vite expands) and append ours. The
  // wiring lives here, not in @cellix/config-vitest: Cellix copies may not
  // name OpenClinXR product semantics (workspace-architecture rule). Measured:
  // SSR conditions alone resolve the source condition for node-environment
  // tests; `resolve.conditions` alone does not — set both for client+SSR.
  ssr: { resolve: { conditions: [...defaultServerConditions, "openclinxr-source"] } },
  resolve: { conditions: [...defaultClientConditions, "openclinxr-source"], alias: {
    "@openclinxr/xr-dialogue/actor-audio-runtime": existsSync(actorAudioRuntimeDist) ? actorAudioRuntimeDist : actorAudioRuntimeSource,
    "../../../../apps/ui-xr/src/prepared-actor-audio.ts": fileURLToPath(new URL("./apps/ui-xr/tests/actor-audio-compat.ts", import.meta.url)),
    "../../../../apps/ui-xr/src/prepared-actor-audio.js": fileURLToPath(new URL("./apps/ui-xr/tests/actor-audio-compat.ts", import.meta.url)),
    "../../../../apps/ui-xr/src/ordinary-actor-turn-speech.ts": fileURLToPath(new URL("./apps/ui-xr/tests/actor-audio-compat.ts", import.meta.url)),
    "../../../../apps/ui-xr/src/ordinary-actor-turn-speech.js": fileURLToPath(new URL("./apps/ui-xr/tests/actor-audio-compat.ts", import.meta.url)),
  } },
  test: {
    // Root-only: root UI probes share one browser slot; run files serially
    // so queueing does not consume their test deadlines.
    maxWorkers: 1,
    fileParallelism: false,
    exclude: [...nodeConfig["test"]!.exclude!, "**/audible-lip-sync-proof/capture.test.mjs", "**/audible-lip-sync-proof/source-wiring.test.mjs", "**/actor-audio-package-subpath-integration/historical-test-compatibility.test.ts"] },
}));
