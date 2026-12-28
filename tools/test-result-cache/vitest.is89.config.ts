import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import root from "../../vitest.config.ts";

const envSetup = fileURLToPath(new URL("./env-setup.mjs", import.meta.url));

/**
 * IS-89 wrapper: root config + the env-tracing setup file. mergeConfig
 * concatenates setupFiles arrays, so any setup files the root config gains
 * later are preserved (none exist today) and env-setup.mjs runs after them.
 */
export default mergeConfig(root, defineConfig({ test: { setupFiles: [envSetup] } }));
