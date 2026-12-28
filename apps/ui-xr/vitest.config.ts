import { fileURLToPath } from "node:url";
import { nodeConfig } from "@cellix/config-vitest/node";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(nodeConfig, defineConfig({
  resolve: {
    alias: {
      "../../../../apps/ui-xr/src/prepared-actor-audio.ts": fileURLToPath(new URL("./tests/actor-audio-compat.ts", import.meta.url)),
      "../../../../apps/ui-xr/src/prepared-actor-audio.js": fileURLToPath(new URL("./tests/actor-audio-compat.ts", import.meta.url)),
      "../../../../apps/ui-xr/src/ordinary-actor-turn-speech.ts": fileURLToPath(new URL("./tests/actor-audio-compat.ts", import.meta.url)),
      "../../../../apps/ui-xr/src/ordinary-actor-turn-speech.js": fileURLToPath(new URL("./tests/actor-audio-compat.ts", import.meta.url)),
    },
  },
}));
