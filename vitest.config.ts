import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { nodeConfig } from "@cellix/config-vitest/node";
import { defineConfig, mergeConfig } from "vitest/config";

const actorAudioRuntimeDist = fileURLToPath(new URL("./packages/openclinxr/xr-dialogue/dist/actor-audio-runtime.js", import.meta.url));
const actorAudioRuntimeSource = fileURLToPath(new URL("./packages/openclinxr/xr-dialogue/src/actor-audio-runtime.ts", import.meta.url));

/**
 * Root tools runner. CellixJS: every package mergeConfig(nodeConfig, …).
 * Worktree exclude lives in nodeConfig — Vitest does not read .gitignore
 * (measured 2026-08-30: nested .claude/.grok worktrees doubled test files).
 */
export default mergeConfig(nodeConfig, defineConfig({
  resolve: { alias: {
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
