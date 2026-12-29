import { defineConfig, type TsdownPlugin } from "tsdown";

/**
 * Optional third-party imports that stay external and may be absent at bundle
 * time; each loader catches the missing module. Unresolved-import warnings
 * naming only these are suppressed below; every other warning fails the build.
 */
const OPTIONAL_NEVER_BUNDLE: readonly string[] = [
  // Optional native helpers; each loader catches the missing module and
  // falls back to its pure-JS path.
  "bufferutil",
  "utf-8-validate",
  "msgpackr-extract",
  "@mongodb-js/zstd",
  "kerberos",
  "mongodb-client-encryption",
  "@aws-sdk/credential-providers",
  "gcp-metadata",
  "snappy",
  "socks",
  // Optional Colyseus integrations; @colyseus/core loads each one inside
  // a catch (metrics, cloud-only Redis/tools, opt-in auth routes).
  "@pm2/io",
  "@colyseus/redis-driver",
  "@colyseus/redis-presence",
  "@colyseus/tools",
  "@colyseus/auth",
];

function isOptionalNeverBundleWarning(message: string): boolean {
  if (!/unresolved|could not resolve|failed to resolve|module not found|does not exist/i.test(message)) return false;
  return OPTIONAL_NEVER_BUNDLE.some(
    (name) =>
      message.includes(`'${name}'`) || message.includes(`"${name}"`) || message.includes(`'${name}/`) || message.includes(`"${name}/`),
  );
}

/** The workspace scopes the bundle always bundles (see deps.alwaysBundle below). */
const WORKSPACE_SPECIFIER = /^@(?:openclinxr|[\w-]+-lib)(?:\/|$|[?#])/;

/**
 * A workspace import that does not resolve (its package was not built, or the
 * package does not exist) fails the build instead of being left as an external
 * warning that only surfaces when the deployed folder starts. Optional
 * third-party imports are not workspace specifiers and are unaffected.
 */
const workspaceImportGuard: TsdownPlugin = {
  name: "openclinxr-workspace-import-guard",
  async resolveId(source, importer) {
    if (!WORKSPACE_SPECIFIER.test(source)) return null;
    const resolved = await this.resolve(source, importer, { skipSelf: true });
    if (resolved === null || resolved.external) {
      this.error(
        `unresolved workspace import "${source}"${importer !== undefined ? ` imported from "${importer}"` : ""}; build the workspace packages the bundle imports first (the hosted-api spine check does this from the workspace graph)`,
      );
    }
    return null;
  },
};

/**
 * Azure App Service (Linux, Node) bundle: the hosted form of the API server
 * (src/server.ts) with the shared exam room on the same port, plus the
 * MongoDB persistence boot (tools/openclinxr/api-mongo-boot.ts) as a second
 * file. Starts with `node dist/server.js`; the folder is self-contained
 * (no dependencies to install). The `define` below marks the bundle at
 * build time so the bundled server loads `./api-mongo-boot.js` beside it
 * instead of the repo-relative tools path the local `tsx` start uses.
 * Optional native helpers and optional Colyseus integrations stay external:
 * the code that reaches for each one catches the failed load. An unresolved
 * workspace import fails this build (see workspaceImportGuard below), and
 * warnings fail it too, except unresolved warnings naming only the optional
 * external imports above.
 */
export const openClinXrAzureNodeTsdownConfig = defineConfig({
  entry: { server: "src/server.ts", "api-mongo-boot": "../../tools/openclinxr/api-mongo-boot.ts" },
  platform: "node",
  format: "esm",
  target: "node20",
  clean: true,
  minify: true,
  sourcemap: true,
  dts: false,
  outDir: "deploy-node/dist",
  define: {
    "process.env.OPENCLINXR_BUNDLED_MONGO_BOOT": '"1"',
  },
  failOnWarn: true,
  suppressWarnings: isOptionalNeverBundleWarning,
  plugins: [workspaceImportGuard],
  deps: {
    neverBundle: ["@azure/functions-core", ...OPTIONAL_NEVER_BUNDLE],
    alwaysBundle: [
      /^@(?:openclinxr|[\w-]+-lib)\//,
      /^hono(\/|$)/,
      "graphql",
      "@hono/node-server",
      "express",
      "ws",
      "msgpackr",
      "mongodb",
    ],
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
      "debug",
      "ms",
      "nanoid",
      "zod",
      "supports-color",
      "has-flag",
      "@better-auth/utils",
      "rou3",
      "set-cookie-parser",
      "@hono/node-server",
      "express",
      "ws",
      "msgpackr",
      "mongodb",
      "bson",
      "@mongodb-js/saslprep",
      "mongodb-connection-string-url",
      "accepts",
      "body-parser",
      "content-disposition",
      "content-type",
      "cookie",
      "cookie-signature",
      "depd",
      "encodeurl",
      "escape-html",
      "etag",
      "finalhandler",
      "fresh",
      "http-errors",
      "media-typer",
      "mime-db",
      "mime-types",
      "merge-descriptors",
      "on-finished",
      "once",
      "parseurl",
      "proxy-addr",
      "qs",
      "range-parser",
      "router",
      "send",
      "serve-static",
      "setprototypeof",
      "statuses",
      "toidentifier",
      "type-is",
      "vary",
      "ee-first",
      "inherits",
      "ipaddr.js",
      "path-to-regexp",
      "wrappy",
      "webidl-conversions",
      "whatwg-url",
      "punycode",
      "tr46",
      "memory-pager",
      "sparse-bitfield",
      "bytes",
      "safer-buffer",
      "iconv-lite",
      "unpipe",
      "raw-body",
      "es-errors",
      "object-inspect",
      "side-channel-list",
      "es-object-atoms",
      "math-intrinsics",
      "gopd",
      "es-define-property",
      "has-symbols",
      "get-proto",
      "function-bind",
      "call-bind-apply-helpers",
      "dunder-proto",
      "hasown",
      "get-intrinsic",
      "call-bound",
      "side-channel-map",
      "side-channel-weakmap",
      "side-channel",
      "forwarded",
      "is-promise",
      "negotiator",
    ],
  },
  outputOptions: {
    entryFileNames: "[name].js",
  },
});

export default openClinXrAzureNodeTsdownConfig;
