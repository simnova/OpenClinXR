import { defineConfig } from "tsdown";

/**
 * Azure App Service (Linux, Node) bundle: the hosted form of the API server
 * (src/server.ts) with the shared exam room on the same port. Starts with
 * `node dist/server.js`; the few dependencies that cannot be bundled are
 * listed, at exact versions, by scripts/prepare-deploy-node.ts.
 */
export const openClinXrAzureNodeTsdownConfig = defineConfig({
  entry: "src/server.ts",
  platform: "node",
  format: "esm",
  target: "node20",
  clean: true,
  minify: true,
  sourcemap: true,
  dts: false,
  outDir: "deploy-node/dist",
  deps: {
    neverBundle: ["@azure/functions-core", "msgpackr", "express", "ws"],
    alwaysBundle: [/^@(?:openclinxr|[\w-]+-lib)\//, "hono", "graphql"],
    onlyBundle: [
      "graphql",
      "@sinclair/typebox",
      "ajv",
      "fast-deep-equal",
      "json-schema-traverse",
      "fast-uri",
      "ajv-formats",
      "hono",
      "meshoptimizer",
      "@colyseus/core",
      "@colyseus/schema",
      "@colyseus/ws-transport",
      "@colyseus/better-call",
      "@colyseus/clock",
      "@colyseus/timer",
      "@colyseus/greeting-banner",
      "@colyseus/shared-types",
      "@standard-schema/spec",
      "debug",
      "ms",
      "nanoid",
      "zod",
      "supports-color",
      "has-flag",
      "@better-auth/utils",
      "rou3",
      "set-cookie-parser",
    ],
  },
  outputOptions: {
    entryFileNames: "server.js",
  },
});

export default openClinXrAzureNodeTsdownConfig;
