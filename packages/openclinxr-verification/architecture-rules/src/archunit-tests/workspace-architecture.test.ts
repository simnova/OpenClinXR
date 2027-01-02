import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, matchesGlob, relative, sep } from "node:path";
import { buildOpenClinXrCapabilityRoutingMatrix } from "@openclinxr/capability-gateway";
import { assertSafeClaimLanguage } from "@openclinxr/domain/claim-language";
import { projectFiles } from "archunit";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { collectPaidProviderPolicyFiles } from "@architecture-rules-lib/checks";

const archTsconfig = "../../../tsconfig.archunit.json";
const workspaceRoot = findWorkspaceRoot();
const dependencyFields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
const paidCloudProviderDependencies = [
  "@ai-sdk/anthropic",
  "@ai-sdk/google",
  "@ai-sdk/groq",
  "@ai-sdk/openai",
  "@ai-sdk/xai",
  "@anthropic-ai/sdk",
  "@aws-sdk/client-bedrock-runtime",
  "@azure/openai",
  "@google/generative-ai",
  "@mistralai/mistralai",
  "cohere-ai",
  "groq-sdk",
  "mistralai",
  "openai",
  "xai-sdk",
] as const;
const paidCloudProviderEnvKeys = [
  "ANTHROPIC_API_KEY",
  "AWS_BEDROCK_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "COHERE_API_KEY",
  "GOOGLE_API_KEY",
  "GROK_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "OPENAI_API_KEY",
  "XAI_API_KEY",
] as const;
const apiConcretePersistenceDependencies = [
  "@openclinxr/data-mongodb",
  "@openclinxr/data-sources-mongoose-models",
] as const;
const productionAppRoots = ["apps/api/", "apps/ui-admin/", "apps/ui-xr/"] as const;
const capabilityArenaAppRoots = [
  "apps/arena/api-python-backend/",
  "apps/arena/model-vetting-studio/",
  "apps/arena/mock-realtime-voice-server/",
  "apps/arena/physics-clinical-touch/",
  "apps/arena/ui-quest-voice-godot/",
  "apps/arena/ui-xr-iwsdk-spike/",
] as const;
const packageBackedCapabilityArenaAppRoots = [
  "apps/arena/api-python-backend/",
  "apps/arena/model-vetting-studio/",
  "apps/arena/mock-realtime-voice-server/",
  "apps/arena/ui-xr-iwsdk-spike/",
] as const;
const capabilityArenaPackageRoots = [
  "packages/openclinxr/arena/iwsdk-spike/",
  "packages/openclinxr/arena/model-vetting/",
  "packages/openclinxr/arena/physics-touch-contract/",
] as const;
const capabilityArenaPackages = [
  "@openclinxr/iwsdk-spike",
  "@openclinxr/model-vetting",
  "@openclinxr/physics-touch-contract",
] as const;
const nonProductionSupportPackages = [
  "@openclinxr/test-harness",
] as const;
const forbiddenProductionAppDependencies = [
  ...capabilityArenaPackages,
  ...nonProductionSupportPackages,
] as const;
const physicsEngineDependencies = [
  "@dimforge/rapier3d",
  "@dimforge/rapier3d-compat",
] as const;

type DependencyField = typeof dependencyFields[number];

type WorkspaceDependencyReference = {
  manifestPath: string;
  field: DependencyField;
  dependency: string;
};

type SourceImportReference = {
  filePath: string;
  specifier: string;
};

type SourceTextReference = {
  filePath: string;
  sourceText: string;
};

type MongoMemoryServerBoundaryInput = {
  manifestDependencies: WorkspaceDependencyReference[];
  sourceReferences: SourceImportReference[];
};

type DataMongoMongooseBoundaryInput = {
  manifestDependencies: WorkspaceDependencyReference[];
  sourceReferences: SourceImportReference[];
};

type PaidProviderBoundaryInput = {
  manifestDependencies: WorkspaceDependencyReference[];
  sourceReferences: SourceImportReference[];
  envKeyReferences: Array<{ filePath: string; envKey: string }>;
};

describe("workspace architecture rules", () => {
  it("keeps root package quality gates delegated through Turborepo package tasks", () => {
    const rootPackage = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const packageScriptNames = [
      "packages:typecheck",
      "packages:test",
      "packages:build",
      "packages:typecheck:affected",
      "packages:test:affected",
      "packages:build:affected",
    ];

    expect(rootPackage.scripts?.["packages:typecheck"]).toContain("turbo run typecheck");
    expect(rootPackage.scripts?.["packages:test"]).toContain("turbo run test");
    expect(rootPackage.scripts?.["packages:build"]).toContain("turbo run build");
    expect(rootPackage.scripts?.["packages:typecheck:affected"]).toContain("turbo run typecheck --affected");
    expect(rootPackage.scripts?.["packages:test:affected"]).toContain("turbo run test --affected");
    expect(rootPackage.scripts?.["packages:build:affected"]).toContain("turbo run build --affected");
    expect(rootPackage.scripts?.["architecture"]).toContain("turbo run architecture");
    expect(rootPackage.scripts?.["architecture"]).toContain("--filter '@openclinxr/architecture-rules'");
    for (const scriptName of packageScriptNames) {
      expect(rootPackage.scripts?.[scriptName]).toContain("TURBO_TELEMETRY_DISABLED=1");
      expect(rootPackage.scripts?.[scriptName]).toContain("DO_NOT_TRACK=1");
      expect(rootPackage.scripts?.[scriptName]).not.toMatch(/\bturbo\s+(?!run\b)(?:build|test|typecheck|dev)\b/);
    }
    expect(rootPackage.scripts?.["architecture"]).toContain("TURBO_TELEMETRY_DISABLED=1");
    expect(rootPackage.scripts?.["architecture"]).toContain("DO_NOT_TRACK=1");
    expect(rootPackage.scripts?.["architecture"]).not.toMatch(/\bturbo\s+(?!run\b)architecture\b/);
    expect(rootPackage.scripts?.["typecheck"]).toContain("pnpm packages:typecheck");
    expect(rootPackage.scripts?.["test"]).toContain("pnpm packages:test");
    expect(rootPackage.scripts?.["typecheck"]).not.toContain("pnpm -r");
    expect(rootPackage.scripts?.["test"]).not.toContain("pnpm -r");
  });

  it("keeps Git hooks routed through the agent-friendly OpenClaw hook runner", () => {
    const rootPackage = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const preCommitHook = readFileSync(join(workspaceRoot, ".githooks/pre-commit"), "utf8");
    const prePushHook = readFileSync(join(workspaceRoot, ".githooks/pre-push"), "utf8");

    // Commit hook runs inside the machine-wide heavy-job slot (heavy-slot.ts), still on the hook runner.
    // Push hook is the thinning + licences gate (THIN-C2) plus one heavy-slot run of the
    // full spine in affected mode (base origin/main), so a push runs the same checks as CI
    // with the build done once; no hook runner on push.
    expect(rootPackage.scripts?.["hooks:pre-commit"]).toBe(
      "tsx tools/openclinxr/openclaw/heavy-slot.ts pre-commit -- tsx tools/openclinxr/openclaw/agentic-hook-runner.ts --profile pre-commit",
    );
    expect(rootPackage.scripts?.["hooks:pre-push"]).toBe(
      "git fetch -q origin main || { echo \"pre-push: fetch origin/main failed; refusing push\" >&2; exit 1; } && tsx tools/thinning/check-thinning.ts --base origin/main && pnpm security:licenses && tsx tools/openclinxr/openclaw/heavy-slot.ts spine-affected -- env SPINE_AFFECTED_BASE=origin/main pnpm spine && tsx tools/openclinxr/openclaw/heavy-slot.ts spine-coverage -- env SPINE_AFFECTED_BASE=origin/main pnpm spine --only sonar-coverage",
    );
    expect(rootPackage.scripts?.["hooks:strict"]).toBe("tsx tools/openclinxr/openclaw/agentic-hook-runner.ts --profile strict");
    expect(rootPackage.scripts?.["hooks:local-exam"]).toBe("tsx tools/openclinxr/openclaw/agentic-hook-runner.ts --profile local-exam");
    expect(rootPackage.scripts?.["local:exam:smoke"]).toContain("@openclinxr/test-harness");
    expect(rootPackage.scripts?.["local:exam:smoke"]).toContain("station-simulation.test.ts");
    expect(preCommitHook).toContain("pnpm hooks:pre-commit");
    expect(prePushHook).toContain("pnpm hooks:pre-push");
  });

  it("keeps the OpenClaw bridge discoverable for Codex and Grok", () => {
    const bridgeSkill = readFileSync(join(workspaceRoot, ".agents/skills/openclinxr-openclaw/SKILL.md"), "utf8");
    const codexConfig = readFileSync(join(workspaceRoot, ".codex/config.toml"), "utf8");
    const codexHooks = readFileSync(join(workspaceRoot, ".codex/hooks.json"), "utf8");
    const codexAgent = readFileSync(join(workspaceRoot, ".codex/agents/chief-coordinator.toml"), "utf8");
    const codexRules = readFileSync(join(workspaceRoot, ".codex/rules/openclaw.rules"), "utf8");
    const codexPluginManifest = readFileSync(join(workspaceRoot, "plugins/openclinxr-openclaw-style/.codex-plugin/plugin.json"), "utf8");
    const grokConfig = readFileSync(join(workspaceRoot, ".grok/config.toml"), "utf8");
    const grokAgentPointer = readFileSync(join(workspaceRoot, ".grok/agents/chief-coordinator.md"), "utf8");
    const rootPackage = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };

    expect(rootPackage.scripts?.["codex:hook"]).toBe("tsx tools/openclinxr/openclaw/codex-lifecycle-hook.ts");
    expect(codexHooks).toContain('"SessionStart"');
    expect(codexHooks).toContain('"PreToolUse"');
    expect(codexHooks).toContain('"PostToolUse"');
    expect(codexHooks).toContain('"PreCompact"');
    expect(codexHooks).toContain('"SubagentStart"');
    expect(codexHooks).toContain('"SubagentStop"');
    expect(codexHooks).toContain("pnpm codex:hook");
    expect(codexConfig).toContain("project_doc_max_bytes = 65536");
    expect(codexConfig).toContain("multi_agent = true");
    expect(codexAgent).toContain('name = "chief-coordinator"');
    expect(codexAgent).toContain("OpenClaw-style / OpenClaw-inspired");
    expect(codexRules).toContain('pattern = ["git", "reset", "--hard"]');
    expect(codexPluginManifest).toContain("openclinxr-openclaw-style");
    expect(grokConfig).toContain('paths = [".agents/skills"]');
    expect(bridgeSkill).toContain("name: openclinxr-openclaw");
    expect(bridgeSkill).toContain("pnpm openclaw:run-next");
    expect(bridgeSkill).toContain("agents/rules/*.md");
    expect(bridgeSkill).toContain("agents/coordinator/chief-coordinator/charter.md");
    expect(grokAgentPointer).toContain("agents/coordinator/chief-coordinator/charter.md");
    // Slim dual-stack pointers (context-opt): charter path + path scope tables; full spawn seed via spawn-spec
    expect(grokAgentPointer).toMatch(/PATH SCOPE|pathScope|Write roots|write roots/i);
    expect(grokAgentPointer).toContain("chief-coordinator");
  });

  it("keeps the asset-registry browser barrel free of Node-only object-store runtime exports", () => {
    const barrel = readFileSync(join(workspaceRoot, "packages/openclinxr/asset-registry/src/index.ts"), "utf8");
    const manifest = JSON.parse(readFileSync(join(workspaceRoot, "packages/openclinxr/asset-registry/package.json"), "utf8")) as {
      exports?: Record<string, string | { types?: string; default?: string }>;
    };

    expect(barrel).not.toContain('export * from "./object-store.js"');
    expect(barrel).toContain("export type {");
    expect(barrel).toContain('} from "./object-store.js"');
    const objectStoreExport = manifest.exports?.["./object-store"];
    const assetWriterExport = manifest.exports?.["./asset-writer"];
    expect(typeof objectStoreExport === "string" ? objectStoreExport : objectStoreExport?.default ?? objectStoreExport?.types).toBe("./dist/object-store.js");
    expect(typeof assetWriterExport === "string" ? assetWriterExport : assetWriterExport?.default ?? assetWriterExport?.types).toBe("./dist/asset-writer.js");
  });

  it("exposes IWSDK spike verification as an explicit opt-in lane outside the default verify gate", () => {
    const rootPackage = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };

    expect(rootPackage.scripts?.["iwsdk:verify"]).toContain("pnpm --filter @openclinxr/iwsdk-spike typecheck");
    expect(rootPackage.scripts?.["iwsdk:verify"]).toContain("pnpm --filter @openclinxr/iwsdk-spike test");
    expect(rootPackage.scripts?.["iwsdk:verify"]).toContain("pnpm iwsdk:contract:tests");
    expect(rootPackage.scripts?.["iwsdk:verify"]).toContain("pnpm iwsdk:preinstall");
    expect(rootPackage.scripts?.["iwsdk:verify"]).toContain("pnpm iwsdk:workspace:posture");
    expect(rootPackage.scripts?.["iwsdk:verify"]).toContain("pnpm iwsdk:evidence:validate");
    expect(rootPackage.scripts?.["iwsdk:verify"]).toContain("pnpm --filter @openclinxr/architecture-rules typecheck");
    expect(rootPackage.scripts?.["iwsdk:verify"]).toContain("pnpm --filter @openclinxr/architecture-rules test");
    expect(rootPackage.scripts?.["iwsdk:verify"]).not.toContain("pnpm agent:sources");
    expect(rootPackage.scripts?.["verify"]).not.toContain("iwsdk:verify");
  });

  it("keeps infrastructure-booting integration tests in an explicit opt-in lane", () => {
    // Integration tests boot a real MongoMemoryServer. Keeping them in the default `test` lane
    // made every unit run pay that cost, so they are excluded from `test` and exposed as an
    // opt-in `test:integration` lane (same idiom as `iwsdk:verify`).
    const rootPackage = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const dataMongoPackage = JSON.parse(
      readFileSync(join(workspaceRoot, "packages/openclinxr/data-mongodb/package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };

    expect(dataMongoPackage.scripts?.["test"]).toContain("--exclude '**/*.integration.test.ts'");
    expect(dataMongoPackage.scripts?.["test:integration"]).toContain("integration.test");
    expect(rootPackage.scripts?.["test:integration"]).toContain("@openclinxr/data-mongodb test:integration");
    // Out of the fast dev loop, but still gated by `verify` so the lane cannot silently rot.
    expect(rootPackage.scripts?.["test"]).not.toContain("test:integration");
    expect(rootPackage.scripts?.["verify"]).toContain("pnpm test:integration");

    // Every integration test must carry the lane-selecting suffix, or it silently rejoins the unit lane.
    const strays = typescriptFilesUnder("packages")
      // Actual usage, not a mention: an import of the server or of the shared memory-context helper.
      .filter((filePath) => {
        const sourceText = readFileSync(join(workspaceRoot, filePath), "utf8");
        return /from ["']mongodb-memory-server["']/.test(sourceText)
          || /createMongoMemoryTestContext\s*\(/.test(sourceText);
      })
      .filter((filePath) => /\.test\.tsx?$/.test(filePath))
      .filter((filePath) => !/\.integration\.test\.tsx?$/.test(filePath));

    expect(strays).toEqual([]);
  });

  it("keeps pnpm audit and license governance in the default verification gate", () => {
    const rootPackage = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };

    expect(rootPackage.scripts?.["security:audit"]).toBe("pnpm audit --audit-level=high");
    expect(rootPackage.scripts?.["security:audit:prod"]).toBe("pnpm audit --prod --audit-level=high");
    expect(rootPackage.scripts?.["security:audit:dev"]).toBe("pnpm audit --dev --audit-level=high");
    expect(rootPackage.scripts?.["security:audit-policy"]).toBe(
      "tsx tools/openclinxr/evidence/check-security-audit-policy.ts",
    );
    expect(rootPackage.scripts?.["security:licenses"]).toBe("tsx tools/openclinxr/evidence/check-license-policy.ts");
    expect(rootPackage.scripts?.["verify"]).toContain("pnpm security:audit && pnpm security:audit-policy && pnpm security:licenses");
    expect(rootPackage.scripts?.["security:audit"]).not.toMatch(/\becho\b|\|\|\s*true|--ignore|--audit-level\s*=\s*moderate/);
  });

  it("keeps the implementation plan explicit about the IWSDK sidecar policy", () => {
    const implementationPlan = readFileSync(join(workspaceRoot, "docs/openclinxr/code-implementation-plan.md"), "utf8");

    expect(implementationPlan).toContain("IWSDK Sidecar Policy");
    expect(implementationPlan).toContain("apps/arena/ui-xr-iwsdk-spike");
    expect(implementationPlan).toContain("pnpm iwsdk:verify");
    expect(implementationPlan).toContain("@iwsdk/core");
    expect(implementationPlan).toContain("@iwsdk/xr-input");
    expect(implementationPlan).toContain("@iwsdk/reference");
    expect(implementationPlan).toContain("@meta-quest/hzdb");
    expect(implementationPlan).toContain("apps/ui-xr");
  });

  it("keeps Python and native executable capability workers behind the main API facade", () => {
    const matrix = buildOpenClinXrCapabilityRoutingMatrix();
    const executableBindings = matrix.bindings.filter((binding) => binding.executableDependencies.length > 0);
    const productionAssetPipelineBindings = matrix.bindings.filter((binding) =>
      binding.profile === "production" && binding.plane === "asset-pipeline"
    );
    const productionExecutableAssetPipelineBindings = productionAssetPipelineBindings.filter((binding) =>
      ["python-worker", "native-executable-worker"].includes(binding.providerKind)
    );
    const productionInteractiveBindings = matrix.bindings.filter((binding) =>
      binding.profile === "production" && binding.plane === "interactive-runtime"
    );

    // The published table itself: every required capability bound in every
    // profile, and no direct-public endpoint anywhere.
    for (const profile of matrix.profiles) {
      for (const capabilityId of matrix.requiredCapabilities) {
        expect(matrix.bindings.some((binding) =>
          binding.profile === profile && binding.capabilityId === capabilityId
        ), `${profile}:${capabilityId}`).toBe(true);
      }
    }
    expect(matrix.bindings.filter((binding) => binding.networkExposure === "direct-public")).toEqual([]);
    expect(executableBindings.length).toBeGreaterThan(0);
    expect(executableBindings.every((binding) => binding.networkExposure !== "direct-public")).toBe(true);
    expect(executableBindings.every((binding) =>
      binding.transport === "local-executable-worker" || binding.endpointPath?.startsWith("/internal/capabilities/")
    )).toBe(true);
    expect(executableBindings.every((binding) =>
      ["main-api-tunnel", "internal-sidecar-http", "local-executable-worker"].includes(binding.transport)
    )).toBe(true);
    expect([...new Set(productionExecutableAssetPipelineBindings.map((binding) => binding.capabilityId))]).toEqual([
      "character-generation",
      "voice-asset-generation",
      "medical-equipment-generation",
      "animation-generation",
      "asset-bake",
    ]);
    expect(productionExecutableAssetPipelineBindings.every((binding) =>
      binding.facadePackage === "@openclinxr/capability-gateway"
    )).toBe(true);
    expect(productionInteractiveBindings.map((binding) => binding.facadePackage)).toEqual([
      "@openclinxr/model-gateway",
      "@openclinxr/model-gateway",
      "@openclinxr/voice-gateway",
      "@openclinxr/voice-gateway",
    ]);
  });

  it("keeps Turborepo cache artifacts out of tracked workspace files", () => {
    const violations = trackedWorkspaceFiles()
      .filter((filePath) => filePath.includes("/.turbo/") || filePath.startsWith(".turbo/"));

    expect(violations).toEqual([]);
  });

  it("keeps generated local runtime artifacts out of tracked workspace files", () => {
    expect(trackedLocalArtifactViolations()).toEqual([]);
  });

  it("keeps the API deploy bundle on the smoke-tested tsdown path with a Rolldown fallback", () => {
    const apiPackage = JSON.parse(readFileSync(join(workspaceRoot, "apps/api/package.json"), "utf8")) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const tsdownConfig = readFileSync(join(workspaceRoot, "apps/api/tsdown.config.ts"), "utf8");

    expect(apiPackage.scripts?.["build"]).toBe("pnpm run package:azure");
    expect(apiPackage.scripts?.["build:azure"]).toContain("tsdown -c tsdown.config.ts");
    expect(apiPackage.scripts?.["build:azure:rolldown"]).toContain("rolldown -c rolldown.config.ts");
    expect(apiPackage.scripts?.["smoke:azure"]).toContain("pnpm run package:azure");
    expect(apiPackage.devDependencies?.["tsdown"]).toMatch(/^\d+\.\d+\.\d+/);
    expect(tsdownConfig).toContain("onlyBundle");
    expect(tsdownConfig).toContain("neverBundle: [\"@azure/functions-core\"]");
    expect(tsdownConfig).toContain("alwaysBundle: [/^@(?:openclinxr|[\\w-]+-lib)\\//, \"hono\", \"graphql\"]");
  });

  it("keeps the API runtime posture Bun and Hono primary with an explicit Node fallback", () => {
    const apiPackage = JSON.parse(readFileSync(join(workspaceRoot, "apps/api/package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    const protocolSupport = readFileSync(join(workspaceRoot, "packages/openclinxr/rest/src/protocol-support.ts"), "utf8");
    const bunServer = readFileSync(join(workspaceRoot, "apps/api/src/bun-server.ts"), "utf8");
    const nodeServer = readFileSync(join(workspaceRoot, "apps/api/src/server.ts"), "utf8");

    expect(resolveManifestVersion(apiPackage.dependencies?.["hono"], "hono")).toMatch(/^\d+\.\d+\.\d+/);
    expect(apiPackage.dependencies?.["@hono/node-server"]).toMatch(/^\d+\.\d+\.\d+/);
    expect(apiPackage.scripts?.["dev"]).toBe("tsx src/server.ts");
    expect(apiPackage.scripts?.["dev:node"]).toBe("tsx src/server.ts");
    expect(apiPackage.scripts?.["dev:bun"]).toBe("bun src/bun-server.ts");
    expect(protocolSupport).toContain('primaryRuntimeTarget: "bun-hono"');
    expect(protocolSupport).toContain('localFallbackRuntimeTarget: "node-hono"');
    expect(protocolSupport).toContain('azureRuntimeTarget: "azure-functions-node"');
    expect(bunServer).toContain("globalThis as { Bun?: BunRuntime }");
    expect(bunServer).toContain("bun.serve");
    expect(bunServer).toContain("pnpm --filter @openclinxr/api dev:node");
    expect(nodeServer).toContain('@hono/node-server');
  });

  it("keeps WebTransport, QUIC, and Web3 signaling evidence-gated behind protocol posture", () => {
    const protocolSupport = readFileSync(join(workspaceRoot, "packages/openclinxr/rest/src/protocol-support.ts"), "utf8");
    const speculativeProtocolDependencies = [
      "@fails-components/webtransport",
      "@walletconnect/modal",
      "@walletconnect/sign-client",
      "@web3modal/wagmi",
      "@solana/web3.js",
      "webtransport",
      "webtransport-polyfill",
      "quic",
      "aioquic",
      "ethers",
      "siwe",
      "viem",
      "wagmi",
      "web3",
    ];
    const dependencyViolations = workspacePackageDependencyFindings(speculativeProtocolDependencies);
    const sourceViolations = speculativeProtocolDependencies.flatMap((dependency) =>
      sourceImportReferences(dependency, [...sourceFilesUnder("apps/api"), ...sourceFilesUnder("apps/arena/mock-realtime-voice-server")])
        .map(({ filePath, specifier }) => `source:${filePath}:${specifier}`)
    );

    expect(protocolSupport).toContain('protocolId: "webtransport"');
    expect(protocolSupport).toContain("OpenClinXrApiProtocolClaimScope");
    expect(protocolSupport).toContain('claimScope: webTransportReady ? "runtime_ready" : "evidence_gated_future_lane"');
    expect(protocolSupport).toContain("input.bunHttp3WebTransportVerified");
    expect(protocolSupport).toContain("input.questWebTransportVerified");
    expect(protocolSupport).toContain("input.azureWebTransportIngressVerified");
    expect(protocolSupport).toContain("bun_http3_webtransport_not_verified");
    expect(protocolSupport).toContain("quest_webtransport_path_not_verified");
    expect(protocolSupport).toContain("azureWebTransportIngressVerified");
    expect(protocolSupport).toContain("azure_webtransport_ingress_not_verified");
    expect(protocolSupport).toContain('protocolId: "quic"');
    expect(protocolSupport).toContain('claimScope: quicReady ? "runtime_ready" : "evidence_gated_future_lane"');
    expect(protocolSupport).toContain("operator_quic_gateway_proposal_missing");
    expect(protocolSupport).toContain("quic_gateway_not_implemented");
    expect(protocolSupport).toContain("azure_quic_ingress_not_verified");
    expect(protocolSupport).toContain('protocolId: "web3-signaling"');
    expect(protocolSupport).toContain('claimScope: "identity_signaling_audit_only"');
    expect(protocolSupport).toContain("operator_web3_signaling_proposal_missing");
    expect(protocolSupport).toContain("web3_identity_and_signaling_protocol_not_selected");
    expect(protocolSupport).toContain("web3 support stays scoped to identity/signaling");
    expect([...dependencyViolations, ...sourceViolations]).toEqual([]);
  });

  it("keeps the realtime Python backend as an internal opt-in sidecar instead of a public app surface", () => {
    const backendPackage = JSON.parse(readFileSync(join(workspaceRoot, "apps/arena/api-python-backend/package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      private?: boolean;
      scripts?: Record<string, string>;
    };
    const backendSource = readFileSync(join(workspaceRoot, "apps/arena/api-python-backend/src/api_python_backend/main.py"), "utf8");
    const pyproject = readFileSync(join(workspaceRoot, "apps/arena/api-python-backend/pyproject.toml"), "utf8");
    const publicRestRoutes = readFileSync(join(workspaceRoot, "packages/openclinxr/rest/src/index.ts"), "utf8");
    const uiBackendReferences = filesWithContentMatching("apps", /api-python-backend|uvicorn|FastAPI/)
      .filter((filePath) => /^apps\/ui-[^/]+\/src\//.test(filePath));

    expect(backendPackage.private).toBe(true);
    expect(backendPackage.dependencies).toBeUndefined();
    expect(backendPackage.devDependencies).toBeUndefined();
    expect(Object.keys(backendPackage.scripts ?? {}).sort()).toEqual([
      "dev",
      "lint",
      "test",
      "typecheck",
      "voice:evidence",
      "voice:install-local",
    ]);
    expect(backendPackage.scripts?.["dev"]).toContain("uvicorn api_python_backend.main:app");
    expect(backendPackage.scripts?.["test"]).toBe("python3 scripts/verify_backend.py");
    expect(backendPackage.scripts?.["typecheck"]).toBe("python3 scripts/verify_backend.py");
    expect(backendPackage.scripts?.["voice:evidence"]).toBe("python3 scripts/check_local_voice_evidence.py");
    expect(backendPackage.scripts?.["voice:install-local"]).toBe("python3 scripts/install_local_voice_models.py");
    expect(backendSource).toContain('@app.get("/health")');
    expect(backendSource).toContain('@app.websocket("/voice/realtime/ws")');
    expect(pyproject).toContain("fastapi>=");
    expect(pyproject).toContain("uvicorn[standard]>=");
    expect(pyproject).toContain("websockets>=");
    expect(pyproject).toContain("mlx-moshi-qwen-notes = []");
    expect(pyproject).not.toMatch(/^\s*"(?:mlx|moshi|qwen)[^"]*>=/im);
    expect(publicRestRoutes).not.toContain("/voice/realtime/ws");
    expect(uiBackendReferences).toEqual([]);
  });

  it("keeps realtime transport harness dependencies out of the production API manifest", () => {
    const apiPackage = JSON.parse(readFileSync(join(workspaceRoot, "apps/api/package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const mockPackage = JSON.parse(readFileSync(join(workspaceRoot, "apps/arena/mock-realtime-voice-server/package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const apiSourceViolations = sourceImportReferences("ws", sourceFilesUnder("apps/api")).map(({ filePath, specifier }) =>
      `${filePath}:${specifier}`
    );

    expect({ ...apiPackage.dependencies, ...apiPackage.devDependencies }).not.toHaveProperty("ws");
    expect(resolveManifestVersion(mockPackage.dependencies?.["hono"], "hono"))
      .toBe(resolveManifestVersion(apiPackage.dependencies?.["hono"], "hono"));
    expect(resolveManifestVersion(mockPackage.dependencies?.["ws"], "ws")).toMatch(/^8\./);
    expect(apiSourceViolations).toEqual([]);
  });

  it("keeps the Quest Godot voice client as a dependency-free sidecar until headset codec evidence exists", () => {
    const godotRoot = join(workspaceRoot, "apps/arena/ui-quest-voice-godot");
    const project = readFileSync(join(godotRoot, "project.godot"), "utf8");
    const client = readFileSync(join(godotRoot, "src/RealtimeVoiceClient.gd"), "utf8");
    const readme = readFileSync(join(godotRoot, "README.md"), "utf8");

    expect(existsSync(godotRoot)).toBe(true);
    expect(existsSync(join(godotRoot, "package.json"))).toBe(false);
    expect(project).toContain('run/main_scene="res://scenes/realtime_voice_spike.tscn"');
    expect(project).toContain('renderer/rendering_method="mobile"');
    expect(client).toContain("WebSocketPeer.new()");
    expect(client).toContain("/voice/realtime/ws");
    expect(client).toContain('const CODEC := "opus"');
    expect(readme).toContain("does not yet prove Quest microphone capture");
    expect(readme).toContain("native Opus encode/decode");
  });

  it("keeps project packages in a declared scope, not scattered under packages/", () => {
    // Three scopes, deliberately. packages/openclinxr-verification/ was added 2026-09-07 for the
    // verification tier, matching the CellixJs reference's packages/ocom-verification/ and
    // packages/cellix/archunit-tests. Separating the tier that JUDGES the product from the
    // product itself is the point: architecture-rules was 161 of the last 400 commits at a
    // fan-in of 8, so its churn was landing in the same scope as the code it gates.
    const scopes = ["packages/openclinxr/", "packages/cellix/", "packages/openclinxr-verification/"];
    const violations = sourceFilesUnder("packages").filter(
      (filePath) => !scopes.some((scope) => filePath.startsWith(scope)),
    );

    expect(violations, `packages outside the declared scopes ${scopes.join(", ")}`).toEqual([]);
  });

  it("keeps production apps free of capability arena package dependencies", () => {
    const manifestViolations = workspacePackageDependencyReferences([...forbiddenProductionAppDependencies])
      .filter(({ manifestPath }) => productionAppRoots.some((root) => manifestPath.startsWith(root)))
      .map(({ manifestPath, field, dependency }) => `manifest:${manifestPath}:${field}.${dependency}`);
    const sourceViolations = forbiddenProductionAppDependencies.flatMap((dependency) =>
      sourceImportReferences(dependency, productionAppSourceFiles())
        .map(({ filePath, specifier }) => `source:${filePath}:${specifier}`)
    );

    expect([...manifestViolations, ...sourceViolations].sort()).toEqual([]);
  });

  it("keeps production apps free of physics engine and arena physics dependencies (pre-prod fence)", () => {
    const allForbiddenPhysicsDeps = [
      ...capabilityArenaPackages.filter((pkg) => pkg === "@openclinxr/physics-touch-contract"),
      ...physicsEngineDependencies,
    ];
    const manifestViolations = workspacePackageDependencyReferences(allForbiddenPhysicsDeps)
      .filter(({ manifestPath }) => productionAppRoots.some((root) => manifestPath.startsWith(root)))
      .map(({ manifestPath, field, dependency }) => `manifest:${manifestPath}:${field}.${dependency}`);
    const sourceViolations = allForbiddenPhysicsDeps.flatMap((dependency) =>
      sourceImportReferences(dependency, productionAppSourceFiles())
        .map(({ filePath, specifier }) => `source:${filePath}:${specifier}`)
    );
    const relativePathViolations = productionAppSourceFiles().filter((filePath) => {
      const sourceText = readFileSync(join(workspaceRoot, filePath), "utf8");
      return /(?:from\s+["']|import\s*\(\s*["'])[^"']*(?:apps\/arena\/physics-clinical-touch|packages\/openclinxr\/arena\/physics-touch-contract)\//.test(sourceText);
    }).map((filePath) => `path-import:${filePath}`);

    expect([...manifestViolations, ...sourceViolations, ...relativePathViolations].sort()).toEqual([]);
  });

  it("keeps production app source out of evidence, sidecar, and arena physics implementation paths", () => {
    const forbiddenPathImports = [
      /(?:from\s+["']|import\s*\(\s*["'])[^"']*tools\/openclinxr\/evidence\//,
      /(?:from\s+["']|import\s*\(\s*["'])[^"']*apps\/arena\/ui-xr-iwsdk-spike\//,
      /(?:from\s+["']|import\s*\(\s*["'])[^"']*apps\/arena\/ui-quest-voice-godot\//,
      /(?:from\s+["']|import\s*\(\s*["'])[^"']*apps\/arena\/api-python-backend\//,
      /(?:from\s+["']|import\s*\(\s*["'])[^"']*apps\/arena\/mock-realtime-voice-server\//,
      /(?:from\s+["']|import\s*\(\s*["'])[^"']*apps\/arena\/physics-clinical-touch\//,
      /(?:from\s+["']|import\s*\(\s*["'])[^"']*packages\/openclinxr\/arena\/physics-touch-contract\//,
    ];
    const violations = productionAppSourceFiles().filter((filePath) => {
      const sourceText = readFileSync(join(workspaceRoot, filePath), "utf8");
      return forbiddenPathImports.some((pattern) => pattern.test(sourceText));
    });

    expect(violations).toEqual([]);
  });

  it("keeps gateway packages independent from UI shells and capability arena packages", () => {
    const gatewaySourceFiles = [
      ...sourceFilesUnder("packages/openclinxr/capability-gateway"),
      ...sourceFilesUnder("packages/openclinxr/model-gateway"),
      ...sourceFilesUnder("packages/openclinxr/voice-gateway"),
    ].filter((filePath) => !filePath.endsWith(".test.ts"));
    const forbiddenDependencies = [
      "@openclinxr/ui-admin",
      "@openclinxr/ui-xr",
      "@openclinxr/ui-shared",
      ...capabilityArenaPackages,
    ];
    const sourceViolations = forbiddenDependencies.flatMap((dependency) =>
      sourceImportReferences(dependency, gatewaySourceFiles)
        .map(({ filePath, specifier }) => `source:${filePath}:${specifier}`)
    );
    const relativeUiViolations = gatewaySourceFiles.filter((filePath) =>
      /(?:from\s+["']|import\s*\(\s*["'])[^"']*(?:apps\/ui-|packages\/openclinxr\/ui-)/.test(
        readFileSync(join(workspaceRoot, filePath), "utf8"),
      )
    );

    expect([...sourceViolations, ...relativeUiViolations].sort()).toEqual([]);
  });

  it("keeps the encounter factory from importing production UI shells", async () => {
    const sourceViolations = factorySourceFiles()
      .filter((filePath) => !filePath.endsWith(".test.ts"))
      .filter((filePath) =>
        /(?:from\s+["']|import\s*\(\s*["'])[^"']*(?:apps\/ui-|@openclinxr\/ui-(?:admin|xr|shared))/.test(
          readFileSync(join(workspaceRoot, filePath), "utf8"),
        )
      );

    expect(factorySourceFiles().length).toBeGreaterThan(0);
    expect(sourceViolations).toEqual([]);
  });

  it("keeps the asset commons package authoritative and independent from apps, gateways, and arena sidecars", () => {
    const assetRegistrySourceFiles = sourceFilesUnder("packages/openclinxr/asset-registry")
      .filter((filePath) => !filePath.endsWith(".test.ts"));
    const forbiddenDependencies = [
      "@openclinxr/api",
      "@openclinxr/capability-gateway",
      "@openclinxr/model-gateway",
      "@openclinxr/voice-gateway",
      "@openclinxr/scenario-runtime",
      ...capabilityArenaPackages,
    ];
    const sourceViolations = forbiddenDependencies.flatMap((dependency) =>
      sourceImportReferences(dependency, assetRegistrySourceFiles)
        .map(({ filePath, specifier }) => `source:${filePath}:${specifier}`)
    );
    const relativeBoundaryViolations = assetRegistrySourceFiles.filter((filePath) =>
      /(?:from\s+["']|import\s*\(\s*["'])[^"']*(?:apps\/|tools\/openclinxr\/(?:factory|evidence|asset-pipeline)\/)/.test(
        readFileSync(join(workspaceRoot, filePath), "utf8"),
      )
    );

    expect([...sourceViolations, ...relativeBoundaryViolations].sort()).toEqual([]);
  });

  it("keeps capability arena apps from being production runtime roots", () => {
    const productionManifestPaths = productionAppRoots.map((root) => `${root}package.json`);
    const arenaAppPaths = capabilityArenaAppRoots.filter((root) => existsSync(join(workspaceRoot, root)));
    const arenaManifestPaths = packageBackedCapabilityArenaAppRoots
      .filter((root) => existsSync(join(workspaceRoot, `${root}package.json`)))
      .map((root) => `${root}package.json`);

    expect(productionManifestPaths.sort()).toEqual([
      "apps/api/package.json",
      "apps/ui-admin/package.json",
      "apps/ui-xr/package.json",
    ]);
    expect(arenaAppPaths.sort()).toEqual([
      "apps/arena/api-python-backend/",
      "apps/arena/mock-realtime-voice-server/",
      "apps/arena/model-vetting-studio/",
      "apps/arena/physics-clinical-touch/",
      "apps/arena/ui-quest-voice-godot/",
      "apps/arena/ui-xr-iwsdk-spike/",
    ]);
    expect(arenaManifestPaths.sort()).toEqual([
      "apps/arena/api-python-backend/package.json",
      "apps/arena/mock-realtime-voice-server/package.json",
      "apps/arena/model-vetting-studio/package.json",
      "apps/arena/ui-xr-iwsdk-spike/package.json",
    ]);
  });

  it("keeps turbo boundaries tags aligned with architecture package tiers", () => {
    const rootTurbo = JSON.parse(readFileSync(join(workspaceRoot, "turbo.json"), "utf8")) as {
      boundaries?: {
        tags?: Record<string, {
          dependencies?: { deny?: string[] };
        }>;
      };
    };
    const rootPackage = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };

    expect(rootTurbo.boundaries?.tags?.["production"]?.dependencies?.deny).toContain("arena");
    expect(rootTurbo.boundaries?.tags?.["internal"]?.dependencies?.deny).toContain("arena");
    expect(rootPackage.scripts?.["boundaries"]).toContain("turbo boundaries");

    const taggedManifests = [
      ...productionAppRoots.map((root) => ({ manifestPath: `${root}package.json`, tag: "production" })),
      ...capabilityArenaAppRoots
        .filter((root) => existsSync(join(workspaceRoot, `${root}package.json`)))
        .map((root) => ({ manifestPath: `${root}package.json`, tag: "arena" })),
      ...capabilityArenaPackageRoots.map((root) => ({ manifestPath: `${root}package.json`, tag: "arena" })),
    ];

    for (const { manifestPath, tag } of taggedManifests) {
      const turboPath = join(workspaceRoot, manifestPath.replace("package.json", "turbo.json"));
      const turboConfig = JSON.parse(readFileSync(turboPath, "utf8")) as { extends?: string[]; tags?: string[] };
      expect(turboConfig.extends).toEqual(["//"]);
      expect(turboConfig.tags).toContain(tag);
    }
  });

  it("gives each package's test task the same cache settings as its test:unit task", () => {
    const differing = packageManifestFiles()
      .map((manifestPath) => manifestPath.replace(/package\.json$/u, "turbo.json"))
      .filter((turboPath) => turboPath !== "turbo.json" && existsSync(join(workspaceRoot, turboPath)))
      .filter((turboPath) => {
        const { tasks } = JSON.parse(readFileSync(join(workspaceRoot, turboPath), "utf8")) as {
          tasks?: Record<string, { cache?: boolean; inputs?: string[] }>;
        };
        const settings = (task: string) => JSON.stringify([tasks?.[task]?.cache, tasks?.[task]?.inputs]);
        return settings("test") !== settings("test:unit");
      });
    expect(differing).toEqual([]);
  });

  it("declares each file a cached test suite reads outside its package, so an edit there re-runs it", () => {
    // Covers paths written relative to the test file. A path composed from a root variable, or read
    // by a program the test launches, is not seen here.
    const packages = packageManifestFiles()
      .filter((path) => /^(?:apps|packages)\//u.test(path))
      .map((path) => {
        const manifest = JSON.parse(readFileSync(join(workspaceRoot, path), "utf8")) as {
          name: string;
          scripts?: Record<string, string>;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        return { ...manifest, root: dirname(path) };
      });
    const rootOf = new Map(packages.map(({ name, root }) => [name, root]));
    const globalFiles = (
      JSON.parse(readFileSync(join(workspaceRoot, "turbo.json"), "utf8")) as { globalDependencies: string[] }
    ).globalDependencies;
    const testFiles = ["apps", "packages"]
      .flatMap((dir) => walk(join(workspaceRoot, dir)))
      .map((file) => relative(workspaceRoot, file).split(sep).join("/"))
      .filter((file) => /(?<!\.integration)\.test\.tsx?$/u.test(file));
    const undeclared: string[] = [];
    for (const { root, scripts, dependencies, devDependencies } of packages) {
      const turboPath = join(workspaceRoot, root, "turbo.json");
      const { tasks } = (existsSync(turboPath) ? JSON.parse(readFileSync(turboPath, "utf8")) : {}) as {
        tasks?: Record<string, { cache?: boolean; inputs?: string[] }>;
      };
      if (scripts?.["test:unit"] === undefined || tasks?.["test:unit"]?.cache === false) continue;
      const declared = [
        ...globalFiles,
        ...(tasks?.["test:unit"]?.inputs ?? []).map((input) => input.replace("$TURBO_ROOT$/", "")),
        ...Object.keys({ ...dependencies, ...devDependencies }).flatMap((name) => rootOf.get(name) ?? []).map((dir) => `${dir}/**`),
      ];
      for (const path of testFiles.filter((file) => file.startsWith(`${root}/`))) {
        const source = readFileSync(join(workspaceRoot, path), "utf8");
        for (const [, literal] of source.matchAll(/(?<!from )["'`]((?:\.\.\/)+[\w@.][^"'`$\n]*)["'`]/gu)) {
          const target = join(dirname(path), literal ?? "");
          const isParentFolder = target.startsWith(".") && !/\w/u.test(target) || `${root}/`.startsWith(`${target.replace(/\/$/u, "")}/`);
          if (isParentFolder || target.startsWith(`${root}/`) || !existsSync(join(workspaceRoot, target))) continue;
          if (!declared.some((glob) => matchesGlob(target, glob) || glob === `${target}/**`)) undeclared.push(`${path} -> ${target}`);
        }
      }
    }
    expect(undeclared, "add the path to `inputs` of test and test:unit in the package's turbo.json").toEqual([]);
  });

  it("links code packages at the root, so an edit re-runs only the tasks it affects", () => {
    // Turborepo makes every `workspace:` dependency of the root package.json an input of every
    // task in the repo. A `link:` dependency resolves the same way without that.
    const root = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const workspaceEntries = Object.entries({ ...root.dependencies, ...root.devDependencies })
      .filter(([, version]) => version.startsWith("workspace:"))
      .map(([name]) => name)
      .sort();
    // Shared configuration really is an input of every package.
    expect(workspaceEntries).toEqual(["@cellix/config-typescript", "@cellix/config-vitest"]);
  });

  it("re-runs everything only for files every task reads", () => {
    // A file here restarts all tasks. A test that reads another root file lists it in its own inputs.
    const turbo = JSON.parse(readFileSync(join(workspaceRoot, "turbo.json"), "utf8")) as {
      globalDependencies: string[];
      tasks: Record<string, unknown>;
    };
    expect(turbo.globalDependencies).toEqual(["tsconfig.base.json"]);
    const scripts = (JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as { scripts: object }).scripts;
    const rootTasks = Object.keys(turbo.tasks).filter((task) => task.startsWith("//#")).map((task) => task.slice(3));
    expect(rootTasks.filter((task) => !(task in scripts)), "a root task needs a root script").toEqual([]);
  });

  it("takes the version of every shared dependency from the pnpm catalog", () => {
    const usesByDependency = new Map<string, { manifestPath: string; version: string }[]>();
    for (const manifestPath of trackedWorkspaceFiles().filter((file) => /^(?:(?:apps|packages)\/.+\/)?package\.json$/.test(file))) {
      const manifest = JSON.parse(readFileSync(join(workspaceRoot, manifestPath), "utf8")) as Record<string, Record<string, string> | undefined>;
      // Peer dependencies are ranges that a package accepts, so they stay as written.
      for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
        for (const [name, version] of Object.entries(manifest[field] ?? {})) {
          if (/^(?:workspace|link):/.test(version)) continue;
          usesByDependency.set(name, [...(usesByDependency.get(name) ?? []), { manifestPath, version }]);
        }
      }
    }
    expect(usesByDependency.get("typescript")?.length).toBeGreaterThan(50);

    const violations = [...usesByDependency].flatMap(([name, uses]) =>
      uses.some((use) => use.version === "catalog:") || new Set(uses.map((use) => use.manifestPath)).size > 1
        ? uses.filter((use) => use.version !== "catalog:").map((use) => `${use.manifestPath}: ${name} ${use.version}`)
        : [],
    );
    expect(violations, 'Put the version in the catalog of pnpm-workspace.yaml and write "catalog:" here.').toEqual([]);
  });

  it("passes Turborepo's boundary check: imports stay inside a package or name a declared dependency", () => {
    const result = spawnSync("pnpm", ["exec", "turbo", "boundaries"], { cwd: workspaceRoot, encoding: "utf8" });
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
  }, 60_000);

  it("keeps capability arena packages under the arena package directory", () => {
    const arenaPackageManifestPaths = capabilityArenaPackageRoots
      .filter((root) => existsSync(join(workspaceRoot, `${root}package.json`)))
      .map((root) => `${root}package.json`);
    const misplacedSpikeManifestPaths = packageManifestFiles()
      .filter((manifestPath) => manifestPath.startsWith("packages/openclinxr/"))
      .filter((manifestPath) => /(?:spike|arena|cage|bakeoff)/.test(manifestPath))
      .filter((manifestPath) => !capabilityArenaPackageRoots.some((root) => manifestPath.startsWith(root)))
      // -lib parts live in the <owner>-lib folder beside their owner (owner-lib-packages.ts);
      // an arena owner's part necessarily sits under arena/, and is not itself an arena package.
      .filter((manifestPath) => !manifestPath.includes("-lib/"))
      .filter((manifestPath) => !manifestPath.startsWith("packages/openclinxr-verification/architecture-rules/"));

    expect(arenaPackageManifestPaths.sort()).toEqual([
      "packages/openclinxr/arena/iwsdk-spike/package.json",
      "packages/openclinxr/arena/model-vetting/package.json",
      "packages/openclinxr/arena/physics-touch-contract/package.json",
    ]);
    expect(misplacedSpikeManifestPaths).toEqual([]);
  });

  it("keeps capability arena directories linked to governing MADRs", () => {
    const expectedArenaMadrLinks = [
      {
        readmePath: "apps/arena/README.md",
        decisions: [
          "0017-websocket-first-realtime-transport.md",
          "0019-provider-adapter-model-and-voice-routing.md",
          "0021-local-first-no-cloud-implementation-spikes.md",
          "0022-local-llm-runtime-and-model-tiering.md",
          "0023-vibevoice-as-local-voice-candidate.md",
          "0024-pnpm-node-first-bun-deployment-gate.md",
          "0027-quest3-usb-webxr-smoke-gate.md",
          "0028-iwsdk-sidecar-spike.md",
        ],
      },
      {
        readmePath: "apps/arena/api-python-backend/README.md",
        decisions: [
          "0019-provider-adapter-model-and-voice-routing.md",
          "0021-local-first-no-cloud-implementation-spikes.md",
          "0022-local-llm-runtime-and-model-tiering.md",
          "0023-vibevoice-as-local-voice-candidate.md",
        ],
      },
      {
        readmePath: "apps/arena/model-vetting-studio/README.md",
        decisions: [
          "0021-local-first-no-cloud-implementation-spikes.md",
          "0027-quest3-usb-webxr-smoke-gate.md",
          "0028-iwsdk-sidecar-spike.md",
        ],
      },
      {
        readmePath: "apps/arena/mock-realtime-voice-server/README.md",
        decisions: [
          "0017-websocket-first-realtime-transport.md",
          "0019-provider-adapter-model-and-voice-routing.md",
          "0021-local-first-no-cloud-implementation-spikes.md",
          "0024-pnpm-node-first-bun-deployment-gate.md",
        ],
      },
      {
        readmePath: "apps/arena/ui-xr-iwsdk-spike/README.md",
        decisions: [
          "0027-quest3-usb-webxr-smoke-gate.md",
          "0028-iwsdk-sidecar-spike.md",
        ],
      },
      {
        readmePath: "apps/arena/ui-quest-voice-godot/README.md",
        decisions: [
          "0017-websocket-first-realtime-transport.md",
          "0019-provider-adapter-model-and-voice-routing.md",
          "0021-local-first-no-cloud-implementation-spikes.md",
          "0027-quest3-usb-webxr-smoke-gate.md",
        ],
      },
      {
        readmePath: "packages/openclinxr/arena/README.md",
        decisions: [
          "0027-quest3-usb-webxr-smoke-gate.md",
          "0028-iwsdk-sidecar-spike.md",
        ],
      },
      {
        readmePath: "packages/openclinxr/arena/iwsdk-spike/README.md",
        decisions: [
          "0027-quest3-usb-webxr-smoke-gate.md",
          "0028-iwsdk-sidecar-spike.md",
        ],
      },
      {
        readmePath: "packages/openclinxr/arena/model-vetting/README.md",
        decisions: [
          "0021-local-first-no-cloud-implementation-spikes.md",
          "0027-quest3-usb-webxr-smoke-gate.md",
          "0028-iwsdk-sidecar-spike.md",
        ],
      },
      {
        readmePath: "packages/openclinxr/arena/physics-touch-contract/README.md",
        decisions: [
          "0021-local-first-no-cloud-implementation-spikes.md",
          "0027-quest3-usb-webxr-smoke-gate.md",
          "0028-iwsdk-sidecar-spike.md",
          "0029-arena-physics-clinical-touch-determinism.md",
          "0030-arena-physics-clinical-touch-realbind-proven.md",
          "0031-physics-baked-vs-live-consumer-split.md",
        ],
      },
      {
        readmePath: "apps/arena/physics-clinical-touch/README.md",
        decisions: [
          "0021-local-first-no-cloud-implementation-spikes.md",
          "0027-quest3-usb-webxr-smoke-gate.md",
          "0028-iwsdk-sidecar-spike.md",
          "0029-arena-physics-clinical-touch-determinism.md",
          "0030-arena-physics-clinical-touch-realbind-proven.md",
          "0031-physics-baked-vs-live-consumer-split.md",
        ],
      },
    ];
    const madrIndex = readFileSync(join(workspaceRoot, "docs/madr/README.md"), "utf8");

    for (const { readmePath, decisions } of expectedArenaMadrLinks) {
      const readme = readFileSync(join(workspaceRoot, readmePath), "utf8");

      expect(madrIndex).toContain(readmePath);
      for (const decision of decisions) {
        expect(readme).toContain(decision);
        expect(madrIndex).toContain(decision);
      }
    }
    expect(readFileSync(join(workspaceRoot, "README.md"), "utf8")).toContain("docs/madr/README.md");
  });

  it("keeps Cellix package copies free of OpenClinXR product semantics", () => {
    const violations = filesWithContentMatching("packages/cellix", /@openclinxr\/|OpenClinXR|openclinxr/);

    expect(violations).toEqual([]);
  });

  it("requires changelogs for evolved Cellix package copies", () => {
    const cellixPackageDirs = workspacePackageDirs("packages/cellix");
    const missingChangelogs = cellixPackageDirs.filter((packageDir) => !existsSync(join(packageDir, "CHANGELOG.md")));

    expect(missingChangelogs).toEqual([]);
  });

  it("keeps source folders inside approved app naming conventions", () => {
    const violations = sourceFilesUnder("apps").filter(
      (filePath) =>
        !filePath.startsWith("apps/api/src/")
        && !filePath.startsWith("apps/arena/api-python-backend/src/")
        && !/^apps\/arena\/[^/]+\/src\//.test(filePath)
        && !/^apps\/ui-[^/]+\/src\//.test(filePath)
        && !/^apps\/mock-[^/]+-server\/src\//.test(filePath),
    );

    expect(violations).toEqual([]);
  });

  it("prevents UI app shells from importing backend persistence packages", () => {
    const forbiddenImports = /@openclinxr\/(?:data-|data-sources-|trace-ledger|scenario-runtime)/;
    const violations = filesWithContentMatching("apps", forbiddenImports)
      .filter((filePath) => /^apps\/ui-[^/]+\/src\//.test(filePath));

    expect(violations).toEqual([]);
  });

  it("keeps UI app server, gateway, and persistence imports behind app-local API clients", () => {
    const forbiddenImports = /@openclinxr\/(?:model-gateway|voice-gateway|capability-gateway|scenario-runtime|trace-ledger|data-|data-sources-)/;
    const violations = filesWithContentMatching("apps", forbiddenImports)
      .filter((filePath) => /^apps\/ui-[^/]+\/src\//.test(filePath))
      // api-client.ts + its extracted DTO module api-client-types.ts are the app-local client.
      .filter((filePath) => !/\/api-client(?:-types)?(?:\.test)?\.ts$/.test(filePath));

    expect(violations).toEqual([]);
  });

  it("keeps UI app domain imports on the claim-language subpath", () => {
    const violations = filesWithContentMatching("apps", /@openclinxr\/domain(?!\/claim-language\b)/)
      .filter((filePath) => /^apps\/ui-[^/]+\/src\//.test(filePath));

    expect(violations).toEqual([]);
  });

  it("keeps the domain package independent of runtime, persistence, and UI layers", () => {
    const domainPackage = JSON.parse(readFileSync(join(workspaceRoot, "packages/openclinxr/domain/package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const blockedManifestDependencies = [
      "@openclinxr/data-mongodb",
      "@openclinxr/data-sources-mongoose-models",
      "@openclinxr/model-gateway",
      "@openclinxr/voice-gateway",
      "@openclinxr/rest",
      "mongodb",
      "mongoose",
      "react",
      "@types/react",
    ];
    const manifestDependencies = {
      ...domainPackage.dependencies,
      ...domainPackage.optionalDependencies,
      ...domainPackage.peerDependencies,
    };

    expect(Object.keys(manifestDependencies).filter((dependency) => blockedManifestDependencies.includes(dependency))).toEqual([]);
    expect(domainPackage.dependencies).toEqual({
      "@domain-lib/authored-content": "workspace:*",
      "@openclinxr/shared-schemas": "workspace:*",
    });

    const forbiddenImports =
      /\bfrom\s+["'](?:@openclinxr\/(?:data-mongodb|data-sources-mongoose-models|model-gateway|voice-gateway|rest)|mongodb|mongoose|react|apps\/)/;
    expect(filesWithContentMatching("packages/openclinxr/domain/src", forbiddenImports)).toEqual([]);
  });

  it("keeps UI REST route catalog usage behind app-local API clients", () => {
    const violations = filesWithContentMatching("apps", /@openclinxr\/rest/)
      .filter((filePath) => /^apps\/ui-[^/]+\/src\//.test(filePath))
      // api-client.ts + its extracted DTO module api-client-types.ts are the app-local client.
      .filter((filePath) => !/\/api-client(?:-types)?(?:\.test)?\.ts$/.test(filePath));

    expect(violations).toEqual([]);
  });

  it("allows API source to import capability-gateway while keeping UI apps from importing it", () => {
    const apiImportReferences = sourceImportReferences("@openclinxr/capability-gateway", sourceFilesUnder("apps/api"))
      .filter(({ filePath }) => filePath.startsWith("apps/api/src/"));
    const uiViolations = sourceImportReferences("@openclinxr/capability-gateway", sourceFilesUnder("apps"))
      .filter(({ filePath }) => /^apps\/ui-[^/]+\/src\//.test(filePath))
      .map(({ filePath, specifier }) => `${filePath}:${specifier}`);

    expect(apiImportReferences.length).toBeGreaterThan(0);
    expect(uiViolations).toEqual([]);
  });

  it("keeps internal capability endpoint paths out of UI app source files", () => {
    const violations = filesWithContentMatching("apps", /\/internal\/capabilities\//)
      .filter((filePath) => /^apps\/ui-[^/]+\/src\//.test(filePath));

    expect(violations).toEqual([]);
  });

  it("keeps internal capability job route ids present in the REST route catalog", () => {
    const restRouteCatalog = readFileSync(
      join(workspaceRoot, "packages/openclinxr/rest-lib/route-catalog/src/route-catalog-data.ts"),
      "utf8",
    );

    expect(restRouteCatalog).toContain(
      'route("submit-internal-capability-job", "POST", "/internal/capabilities/:capabilityId/jobs", "control-plane")',
    );
    expect(restRouteCatalog).toContain(
      'route("read-internal-capability-job", "GET", "/internal/capabilities/:capabilityId/jobs/:jobId", "control-plane")',
    );
  });

  it("keeps UI app GraphQL imports on generated document subpaths instead of the executable server surface", () => {
    const violations = filesWithContentMatching("apps", /@openclinxr\/graphql(?!\/(?:documents|client)\b)/)
      .filter((filePath) => /^apps\/ui-[^/]+\/src\//.test(filePath));

    expect(violations).toEqual([]);
  });

  it("keeps the API app persistence-injected instead of importing concrete Mongo packages", () => {
    const forbiddenImports = /@openclinxr\/(?:data-mongodb|data-sources-mongoose-models)/;
    const violations = filesWithContentMatching("apps/api/src", forbiddenImports);

    expect(violations).toEqual([]);
  });

  it("reports concrete Mongo package declarations in the API app manifest", () => {
    const violations = findApiConcretePersistenceManifestViolations([
      {
        manifestPath: "apps/api/package.json",
        field: "dependencies",
        dependency: "@openclinxr/data-mongodb",
      },
      {
        manifestPath: "apps/api/package.json",
        field: "devDependencies",
        dependency: "@openclinxr/data-sources-mongoose-models",
      },
      {
        manifestPath: "packages/openclinxr/data-mongodb/package.json",
        field: "dependencies",
        dependency: "@openclinxr/data-sources-mongoose-models",
      },
    ]);

    expect(violations).toEqual([
      "manifest:apps/api/package.json:dependencies.@openclinxr/data-mongodb",
      "manifest:apps/api/package.json:devDependencies.@openclinxr/data-sources-mongoose-models",
    ]);
  });

  it("keeps the API app manifest free of concrete Mongo persistence packages", () => {
    expect(findApiConcretePersistenceManifestViolations()).toEqual([]);
  });

  it("reports Mongoose dependencies when they leak into the raw MongoDB repository package", () => {
    const violations = findDataMongoMongooseBoundaryViolations({
      manifestDependencies: [
        {
          manifestPath: "packages/openclinxr/data-mongodb/package.json",
          field: "dependencies",
          dependency: "mongoose",
        },
        {
          manifestPath: "packages/openclinxr/data-mongodb/package.json",
          field: "devDependencies",
          dependency: "@openclinxr/data-sources-mongoose-models",
        },
        {
          manifestPath: "packages/openclinxr/data-sources-mongoose-models/package.json",
          field: "dependencies",
          dependency: "mongoose",
        },
      ],
      sourceReferences: [
        {
          filePath: "packages/openclinxr/data-mongodb/src/repositories.ts",
          specifier: "@openclinxr/data-sources-mongoose-models",
        },
        {
          filePath: "packages/openclinxr/data-mongodb/src/repositories.ts",
          specifier: "mongoose",
        },
        {
          filePath: "packages/openclinxr/data-sources-mongoose-models/src/scenario-bank-model.ts",
          specifier: "mongoose",
        },
      ],
    });

    expect(violations).toEqual([
      "manifest:packages/openclinxr/data-mongodb/package.json:dependencies.mongoose",
      "manifest:packages/openclinxr/data-mongodb/package.json:devDependencies.@openclinxr/data-sources-mongoose-models",
      "source:packages/openclinxr/data-mongodb/src/repositories.ts:@openclinxr/data-sources-mongoose-models",
      "source:packages/openclinxr/data-mongodb/src/repositories.ts:mongoose",
    ]);
  });

  it("keeps the raw MongoDB repository package separate from Mongoose models", () => {
    expect(findDataMongoMongooseBoundaryViolations(scanDataMongoMongooseBoundary())).toEqual([]);
  });

  it("keeps telemetry contracts independent from application and runtime packages", () => {
    // A telemetry TEST may import telemetry itself by package name (its public
    // interface); every other @openclinxr/ reference, in tests included, is a
    // dependency of the contracts package and stays refused.
    const violations = findTelemetryIndependenceViolations(telemetrySourceFiles());
    expect(violations).toEqual([]);
  });

  it("refuses another package in a telemetry test while allowing telemetry itself by name", () => {
    const violations = findTelemetryIndependenceViolations([
      {
        filePath: "packages/openclinxr/telemetry/src/telemetry.test.ts",
        sourceText: `import { createTelemetryRecorder } from "@openclinxr/telemetry";`,
      },
      {
        filePath: "packages/openclinxr/telemetry/src/other-package.test.ts",
        sourceText: `import { evaluateBranchScheduler } from "@openclinxr/scenario-runtime";`,
      },
      {
        filePath: "packages/openclinxr/telemetry/src/index.ts",
        sourceText: `import { createTelemetryRecorder } from "@openclinxr/telemetry";`,
      },
    ]);
    expect(violations).toEqual([
      `packages/openclinxr/telemetry/src/other-package.test.ts: import { evaluateBranchScheduler } from "@openclinxr/scenario-runtime";`,
      `packages/openclinxr/telemetry/src/index.ts: import { createTelemetryRecorder } from "@openclinxr/telemetry";`,
    ]);
  });

  it("reports route telemetry attributes that include station-run identity", () => {
    const violations = findRouteTelemetryIdentityViolations([
      {
        filePath: "packages/openclinxr/test-harness-lib/station-simulation/src/benchmark-report.ts",
        sourceText: `
          telemetryRouteAttributes({
            routeId: "actor-response",
            stationRunId: routeMatch.params.stationRunId,
          });
        `,
      },
    ]);

    expect(violations).toEqual(["packages/openclinxr/test-harness-lib/station-simulation/src/benchmark-report.ts:telemetryRouteAttributes.stationRunId"]);
  });

  it("keeps runtime route telemetry low-cardinality and free of station-run identity", () => {
    expect(findRouteTelemetryIdentityViolations(routeTelemetryPolicySourceFiles())).toEqual([]);
  }, 60_000);

  it("keeps Mongoose data sources out of station runtime and trace-ledger dependencies", () => {
    const forbiddenImports = /@openclinxr\/(?:scenario-runtime|trace-ledger|model-gateway|voice-gateway)|apps\//;
    const violations = filesWithContentMatching("packages/openclinxr/data-sources-mongoose-models", forbiddenImports);

    expect(violations).toEqual([]);
  });

  it("reports mongodb-memory-server when it leaks outside dev-only data package test infrastructure", () => {
    const violations = findMongoMemoryServerBoundaryViolations({
      manifestDependencies: [
        {
          manifestPath: "apps/api/package.json",
          field: "dependencies",
          dependency: "mongodb-memory-server",
        },
        {
          manifestPath: "packages/openclinxr/data-mongodb/package.json",
          field: "dependencies",
          dependency: "mongodb-memory-server",
        },
        {
          manifestPath: "packages/openclinxr/data-mongodb/package.json",
          field: "devDependencies",
          dependency: "mongodb-memory-server",
        },
      ],
      sourceReferences: [
        {
          filePath: "apps/api/src/app.ts",
          specifier: "mongodb-memory-server",
        },
        {
          // The harness now lives in the seedwork tier; its allowlisted location must NOT be flagged.
          filePath: "packages/cellix/server-mongodb-memory-mock/src/index.ts",
          specifier: "mongodb-memory-server",
        },
      ],
    });

    expect(violations).toEqual([
      "manifest:apps/api/package.json:dependencies.mongodb-memory-server",
      "manifest:packages/openclinxr/data-mongodb/package.json:dependencies.mongodb-memory-server",
      "source:apps/api/src/app.ts:mongodb-memory-server",
    ]);
  });

  it("keeps mongodb-memory-server confined to dev-only data package test infrastructure", () => {
    expect(findMongoMemoryServerBoundaryViolations(scanMongoMemoryServerBoundary())).toEqual([]);
  });

  it("keeps the data-mongodb public barrel free of Mongo memory test helpers", () => {
    const publicBarrel = readFileSync(join(workspaceRoot, "packages/openclinxr/data-mongodb/src/index.ts"), "utf8");

    expect(publicBarrel).not.toContain("mongo-memory-context");
  });

  it("keeps durable actor-turn Mongo repositories database-only and separate from realtime/cache lanes", () => {
    const manifestPath = "packages/openclinxr/data-mongodb/package.json";
    const manifest = JSON.parse(readFileSync(join(workspaceRoot, manifestPath), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const recordsSource = readFileSync(join(workspaceRoot, "packages/openclinxr/data-mongodb/src/records.ts"), "utf8");
    const forbiddenRuntimeDependencies = [
      "@colyseus/schema",
      "@openclinxr/rest",
      "@openclinxr/scenario-runtime",
      "@openclinxr/voice-gateway",
      "bitecs",
      "colyseus",
      "ioredis",
      "redka",
      "redis",
      "ws",
    ];
    const productionSourceFiles = sourceFilesUnder("packages/openclinxr/data-mongodb")
      .filter((filePath) => !filePath.endsWith(".test.ts"));
    const manifestViolations = workspacePackageDependencyReferences(forbiddenRuntimeDependencies)
      .filter((reference) => reference.manifestPath === manifestPath)
      .map(({ field, dependency }) => `manifest:${manifestPath}:${field}.${dependency}`);
    const sourceViolations = forbiddenRuntimeDependencies.flatMap((dependency) =>
      sourceImportReferences(dependency, productionSourceFiles)
        .map(({ filePath, specifier }) => `source:${filePath}:${specifier}`)
    );

    expect(manifest.dependencies).toMatchObject({
      "@openclinxr/session-state": "workspace:*",
      mongodb: expect.stringMatching(/^(?:7\.2\.0|catalog:)$/),
    });
    expect(manifest.devDependencies).toMatchObject({
      "@cellix/server-mongodb-memory-mock": "workspace:*",
    });
    // The exact mongodb-memory-server pin moved with the harness into the seedwork tier; keep
    // asserting it there so the version cannot drift now that no product package declares it.
    const memoryMockManifest = JSON.parse(
      readFileSync(join(workspaceRoot, "packages/cellix/server-mongodb-memory-mock/package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(memoryMockManifest.dependencies).toMatchObject({
      "mongodb-memory-server": expect.stringMatching(/^(?:11\.1\.0|catalog:)$/),
    });
    expect(recordsSource).toContain("conversation_turns_and_emotional_state_timeline_only");
    expect(recordsSource).toContain("clinicalActionsIncluded: false");
    expect(recordsSource).toContain("redisRedkaIncluded: false");
    expect(recordsSource).toContain("databaseOnly: true");
    expect([...manifestViolations, ...sourceViolations]).toEqual([]);
  });

  it("keeps durable clinical-event Mongo repositories database-only and separate from actor-turn and realtime lanes", () => {
    const recordsSource = readFileSync(join(workspaceRoot, "packages/openclinxr/data-mongodb/src/records.ts"), "utf8");
    const conversationSource = readFileSync(join(workspaceRoot, "packages/openclinxr/data-mongodb/src/conversation-repositories.ts"), "utf8");

    expect(recordsSource).toContain("proposals/approved/proposal-durable-clinical-event-persistence.md");
    expect(recordsSource).toContain("clinical_actions_orders_findings_checklists_rubric_and_case_progress");
    expect(recordsSource).toContain("actorTurnScopeChanged: false");
    expect(recordsSource).toContain("redisRedkaIncluded: false");
    expect(recordsSource).toContain("databaseOnly: true");
    expect(conversationSource).toContain("durable_clinical_events");
    expect(conversationSource).not.toMatch(/clinicalEvent[\s\S]{0,120}(?:redis|redka|colyseus|bitecs|websocket|webtransport|quic|web3)/i);
  });

  it("keeps promoted session-state free of realtime framework and persistence dependencies", () => {
    const manifest = JSON.parse(
      readFileSync(join(workspaceRoot, "packages/openclinxr/session-state/package.json"), "utf8"),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const forbiddenDependencies = [
      "@colyseus/schema",
      "@fails-components/webtransport",
      "@openclinxr/api",
      "@openclinxr/api-python-backend",
      "@openclinxr/data-mongodb",
      "@openclinxr/data-sources-mongoose-models",
      "@openclinxr/graphql",
      "@openclinxr/rest",
      "@openclinxr/scenario-runtime",
      "@solana/web3.js",
      "@walletconnect/modal",
      "@walletconnect/sign-client",
      "@web3modal/wagmi",
      "aioquic",
      "bitecs",
      "colyseus",
      "ethers",
      "hono",
      "ioredis",
      "ioredis-mock",
      "mongodb",
      "mongodb-memory-server",
      "quic",
      "redka",
      "redis",
      "siwe",
      "viem",
      "wagmi",
      "web3",
      "webtransport",
      "webtransport-polyfill",
      "ws",
    ];
    const sourceViolations = forbiddenDependencies.flatMap((dependency) =>
      sourceImportReferences(
        dependency,
        sourceFilesUnder("packages/openclinxr/session-state").filter((filePath) => !filePath.endsWith(".test.ts")),
      ).map(({ filePath, specifier }) => `source:${filePath}:${specifier}`)
    );

    expect(manifest.dependencies).toEqual({
      "@openclinxr/shared-schemas": "workspace:*",
      "@session-state-lib/attempt-manifest": "workspace:*",
      "@session-state-lib/session-messaging": "workspace:*",
      "@session-state-lib/session-records": "workspace:*",
    });
    expect(manifest.devDependencies).toMatchObject({
      "@openclinxr/scenario-fixtures": "workspace:*",
      typescript: expect.stringMatching(/^(?:6\.0\.3|catalog:)$/),
      vitest: expect.stringMatching(/^(?:4\.1\.5|catalog:)$/),
    });
    expect(sourceViolations).toEqual([]);
  });

  it("keeps session-state WebSocket message contracts design-only", () => {
    const source = readFileSync(join(workspaceRoot, "packages/openclinxr/session-state-lib/session-messaging/src/session-messaging.ts"), "utf8");
    const docs = readFileSync(join(workspaceRoot, "docs/openclinxr/session-state-websocket-message-design.md"), "utf8");
    const runtimeSignalPattern = /new WebSocket|Bun\.serve|server\.upgrade|from ["']ws["']|from ["']hono|from ["']redis|from ["']redka|from ["']colyseus|from ["']@colyseus\/schema|from ["']bitecs/;

    expect(source).toContain("websocket_design_contract");
    expect(source).toContain("transportPosture: \"websocket_design_contract_only\"");
    expect(source).toContain("runtimeImplemented: false");
    expect(source).toContain("apiWiringIncluded: false");
    expect(source).toContain("redisRedkaIncluded: false");
    expect(source).toContain("databasePersistenceIncluded: false");
    expect(source).toContain("clinical_event_messages_use_review_projection_redaction");
    expect(source).not.toMatch(runtimeSignalPattern);
    expect(docs).toContain("type-level contracts");
    expect(docs).toContain("does not implement realtime synchronization");
  });

  it("keeps the agent-loop orchestration package independent from app and station runtime code", () => {
    // Path-scope globs may list apps/** as forbidden/write roots (role-harness-policy); only flag import-like usage.
    const forbiddenImports =
      /(?:from|import)\s*(?:type\s+)?(?:\(\s*)?["']@openclinxr\/(?:scenario-runtime|data-|data-sources-|model-gateway|voice-gateway|trace-ledger)/;
    const violations = filesWithContentMatching("packages/openclinxr/agent-loop", forbiddenImports);

    expect(violations).toEqual([]);
  });

  it("reports paid cloud provider SDKs and credentials when they leak into default runtime paths", () => {
    const violations = findPaidProviderBoundaryViolations({
      manifestDependencies: [
        {
          manifestPath: "packages/openclinxr/model-gateway/package.json",
          field: "dependencies",
          dependency: "openai",
        },
      ],
      sourceReferences: [
        {
          filePath: "packages/openclinxr/model-gateway/src/openai-adapter.ts",
          specifier: "openai",
        },
      ],
      envKeyReferences: [
        {
          filePath: "apps/api/src/cloud-adapter.ts",
          envKey: "OPENAI_API_KEY",
        },
      ],
    });

    expect(violations).toEqual([
      "env:apps/api/src/cloud-adapter.ts:OPENAI_API_KEY",
      "manifest:packages/openclinxr/model-gateway/package.json:dependencies.openai",
      "source:packages/openclinxr/model-gateway/src/openai-adapter.ts:openai",
    ]);
  });

  it("checks SDK imports and credential names together in one read per policy file", () => {
    const reads: string[] = [];
    const result = scanPaidProviderText(["adapter.ts", "config.ts"], (filePath) => {
      reads.push(filePath);
      return filePath === "adapter.ts"
        ? 'import client from "openai/client"; import("@ai-sdk/google"); OPENAI_API_KEY'
        : 'import("openai-extra"); PREFIX_OPENAI_API_KEY';
    });

    expect(reads).toEqual(["adapter.ts", "config.ts"]);
    expect(findPaidProviderBoundaryViolations({ manifestDependencies: [], ...result })).toEqual([
      "env:adapter.ts:OPENAI_API_KEY",
      "source:adapter.ts:@ai-sdk/google",
      "source:adapter.ts:openai/client",
    ]);
  });

  it("keeps paid cloud model and voice SDKs out of default local runtime manifests and source", () => {
    expect(paidProviderPolicyTextFiles().length).toBeGreaterThan(100);
    expect(findPaidProviderBoundaryViolations(scanPaidProviderBoundary())).toEqual([]);
  }, 10_000);

  it("keeps gitignored local env files out of paid-provider policy scans", () => {
    const ignoredLocalEnvFiles = [".envrc", ".env.openclinxr.local"]
      .filter((filePath) => existsSync(join(workspaceRoot, filePath)))
      .filter((filePath) => isGitIgnoredWorkspacePath(filePath));

    for (const filePath of ignoredLocalEnvFiles) {
      expect(paidProviderPolicyTextFiles()).not.toContain(filePath);
    }
    expect(paidProviderPolicyTextFiles()).toContain(".env.openclinxr.local.example");
  });

  it("scans package scripts, config files, env templates, and tools for paid provider credentials", () => {
    expect(paidProviderPolicyTextFiles()).toEqual(expect.arrayContaining([
      ".env.openclinxr.local.example",
      "package.json",
      "turbo.json",
      "vitest.config.ts",
      "apps/api/tsdown.config.ts",
      "apps/ui-xr/vite.config.ts",
    ]));
  });

  it("keeps shared UI packages free of circular imports", async () => {
    const violations = await projectFiles(archTsconfig)
      .inFolder("packages/openclinxr/ui-*/src/**")
      .should()
      .haveNoCycles()
      .check();

    expect(violations).toEqual([]);
  }, 60_000);

  it("keeps the XR headset runtime on scenario fixture subpaths instead of the barrel", async () => {
    const violations = await projectFiles(archTsconfig)
      .inFolder("apps/ui-xr/src/**")
      .shouldNot()
      .dependOnFiles()
      .inPath("packages/openclinxr/scenario-fixtures/src/index.ts")
      .check();

    expect(violations).toEqual([]);
  }, 20_000);

  it("keeps Meta Immersive Web SDK dependencies isolated from production runtime paths", () => {
    const allowedSpikeRoots = ["apps/arena/ui-xr-iwsdk-spike/", "packages/openclinxr/arena/iwsdk-spike/"];
    const iwsdkImportPattern = /(?:from\s+["']|import\s*\(\s*["'])@iwsdk\//;
    const sourceViolations = [...sourceFilesUnder("apps"), ...sourceFilesUnder("packages")]
      .filter((filePath) => iwsdkImportPattern.test(readFileSync(join(workspaceRoot, filePath), "utf8")))
      .filter((filePath) => !allowedSpikeRoots.some((root) => filePath.startsWith(root)));
    const manifestViolations = packageManifestFiles()
      .filter((filePath) => /"@iwsdk\//.test(readFileSync(join(workspaceRoot, filePath), "utf8")))
      .filter((filePath) => !allowedSpikeRoots.some((root) => filePath.startsWith(root)));

    expect([...sourceViolations, ...manifestViolations]).toEqual([]);
  });

  it("keeps blocked IWSDK optional packages out of package manifests and the lockfile", () => {
    const blockedDependencies = ["@iwsdk/create", "@iwsdk/reference", "@iwsdk/starter-assets", "@meta-quest/hzdb"];
    const manifestViolations = workspacePackageDependencyFindings(blockedDependencies);
    const lockfileText = readFileSync(join(workspaceRoot, "pnpm-lock.yaml"), "utf8");
    const lockfileViolations = blockedDependencies.filter((dependency) => lockfileContainsDependency(lockfileText, dependency));

    expect([...manifestViolations, ...lockfileViolations.map((dependency) => `pnpm-lock.yaml:${dependency}`)]).toEqual([]);
  });

  it("keeps the approved IWSDK sidecar limited to approved runtime packages and approved sidecar devtools", () => {
    const sidecarManifestPath = join(workspaceRoot, "apps/arena/ui-xr-iwsdk-spike/package.json");
    expect(existsSync(sidecarManifestPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(sidecarManifestPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const catalogVersion = (_dep: string, fallback: string) =>
      expect.stringMatching(new RegExp(`^(?:${fallback.replace(/\./g, "\\.")}|catalog:)$`));
    expect(manifest.dependencies).toMatchObject({
      "@iwsdk/core": "1.2.0",
      "@iwsdk/xr-input": "1.2.0",
      "three": catalogVersion("three", "0.184.0"),
    });
    expect(manifest.devDependencies).toMatchObject({
      "@iwsdk/vite-plugin-dev": "1.2.0",
      "@iwsdk/vite-plugin-uikitml": "0.4.2",
      "@types/three": catalogVersion("@types/three", "0.184.0"),
      "typescript": catalogVersion("typescript", "6.0.3"),
      "vite": manifest.devDependencies?.["vite"] ?? "8.0.16",
      "vitest": catalogVersion("vitest", "4.1.5"),
    });
    expect(manifest.devDependencies?.["vite"]).toMatch(/^(?:8\.|catalog:)/);
    expect(manifest.dependencies?.["@iwsdk/vite-plugin-dev"]).toBeUndefined();
    // Licensed IWSDK route (operator Q1 2026-10-30, all MIT; 1.2.0 since 2026-12-19):
    // scene-composition is installed again — ee9084c89 dropped it without review.
    // Allow-list entry kept for resolver stability.
    expect(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter((dependency) =>
      dependency.startsWith("@iwsdk/")
      && ![
        "@iwsdk/core",
        "@iwsdk/xr-input",
        "@iwsdk/scene-composition",
        "@iwsdk/vite-plugin-dev",
        "@iwsdk/vite-plugin-uikitml",
      ].includes(dependency)
    )).toEqual([]);
  });

  it("keeps a future IWSDK sidecar from importing production ui-xr app internals", async () => {
    const sidecarRoot = join(workspaceRoot, "apps/arena/ui-xr-iwsdk-spike");
    if (!existsSync(sidecarRoot)) {
      return;
    }

    const sourceImportViolations = findSidecarProductionUiCouplings();
    const archUnitViolations = await projectFiles(archTsconfig)
      .inFolder("apps/arena/ui-xr-iwsdk-spike/src/**")
      .shouldNot()
      .dependOnFiles()
      .inFolder("apps/ui-xr/src/**")
      .check();

    expect([...sourceImportViolations, ...archUnitViolations]).toEqual([]);
  }, 20_000);

  it("keeps IWSDK lockfile packages absent while the sidecar app is absent", () => {
    if (existsSync(join(workspaceRoot, "apps/arena/ui-xr-iwsdk-spike"))) {
      return;
    }

    const lockfileText = readFileSync(join(workspaceRoot, "pnpm-lock.yaml"), "utf8");
    const lockfileViolations = findIwsdkLockfilePackages(lockfileText).map((dependency) => `pnpm-lock.yaml:${dependency}`);

    expect(lockfileViolations).toEqual([]);
  });

  it("keeps UI app source from depending on Mongo persistence source files", async () => {
    const violations = await projectFiles(archTsconfig)
      .inFolder("apps/ui-*/src/**")
      .shouldNot()
      .dependOnFiles()
      .inFolder("packages/openclinxr/data-*/src/**")
      .check();

    expect(violations).toEqual([]);
  }, 20_000);

  it("keeps production UI source free of unsafe user-facing assessment claims", () => {
    const productionUiSource = [
      ...sourceFilesUnder("apps").filter((filePath) => /^apps\/ui-[^/]+\/src\//.test(filePath)),
      ...sourceFilesUnder("packages/openclinxr").filter((filePath) => /^packages\/openclinxr\/ui-[^/]+\/src\//.test(filePath)),
    ]
      .filter((filePath) => !filePath.includes(".test."))
      .filter((filePath) => filePath.endsWith(".tsx") || /^packages\/openclinxr\/ui-route-[^/]+\/src\/index\.ts$/.test(filePath));
    const violations = productionUiSource.flatMap((filePath) =>
      userFacingTextFragments(filePath).flatMap((fragment) => {
        try {
          assertSafeClaimLanguage(fragment);
          return [];
        } catch (error) {
          return [{
            filePath,
            ruleIds: error instanceof Error ? error.message : String(error),
            fragment,
          }];
        }
      }),
    );

    expect(violations).toEqual([]);
  });
});

function workspacePackageDirs(root: string): string[] {
  root = join(workspaceRoot, root);

  if (!existsSync(root)) {
    return [];
  }

  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .filter((packageDir) => existsSync(join(packageDir, "package.json")));
}

function productionAppSourceFiles(): string[] {
  return productionAppRoots.flatMap((root) => sourceFilesUnder(root));
}

function factorySourceFiles(): string[] {
  return typescriptFilesUnder("tools/openclinxr/factory");
}

function sourceFilesUnder(root: string): string[] {
  root = join(workspaceRoot, root);

  if (!existsSync(root)) {
    return [];
  }

  return walk(root)
    .map((filePath) => relative(workspaceRoot, filePath).split(sep).join("/"))
    .filter((filePath) => /\/src\/.*\.tsx?$/.test(filePath));
}

function filesWithContentMatching(root: string, pattern: RegExp): string[] {
  return sourceFilesUnder(root).filter((filePath) => pattern.test(readFileSync(join(workspaceRoot, filePath), "utf8")));
}

function telemetrySourceFiles(): SourceTextReference[] {
  return sourceFilesUnder("packages/openclinxr/telemetry").map((filePath) => ({
    filePath,
    sourceText: readFileSync(join(workspaceRoot, filePath), "utf8"),
  }));
}

function findTelemetryIndependenceViolations(files: SourceTextReference[]): string[] {
  const violations: string[] = [];
  for (const { filePath, sourceText } of files) {
    const isTestFile = /\.test\.tsx?$/.test(filePath);
    for (const line of sourceText.split("\n")) {
      if (!line.includes("@openclinxr/")) {
        continue;
      }
      if (isTestFile && /\bfrom\s+["']@openclinxr\/telemetry["']/.test(line)) {
        continue;
      }
      violations.push(`${filePath}: ${line.trim()}`);
    }
  }
  return violations;
}

function routeTelemetryPolicySourceFiles(): SourceTextReference[] {
  return [...typescriptFilesUnder("apps"), ...typescriptFilesUnder("packages"), ...typescriptFilesUnder("tools")]
    .filter((filePath) => !/\.test\.tsx?$/.test(filePath))
    .filter((filePath) => !filePath.includes("/generated/"))
    .map((filePath) => ({
    filePath,
    sourceText: readFileSync(join(workspaceRoot, filePath), "utf8"),
  }));
}

function findRouteTelemetryIdentityViolations(files: SourceTextReference[]): string[] {
  return files.flatMap(({ filePath, sourceText }) => {
    const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const violations: string[] = [];

    function visit(node: ts.Node): void {
      if (isTelemetryRouteAttributesCall(node) && callIncludesStationRunIdAttribute(node)) {
        violations.push(`${filePath}:telemetryRouteAttributes.stationRunId`);
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
    return violations;
  }).sort();
}

function isTelemetryRouteAttributesCall(node: ts.Node): node is ts.CallExpression {
  return ts.isCallExpression(node)
    && ts.isIdentifier(node.expression)
    && node.expression.text === "telemetryRouteAttributes";
}

function callIncludesStationRunIdAttribute(node: ts.CallExpression): boolean {
  const firstArgument = node.arguments[0];
  if (!firstArgument || !ts.isObjectLiteralExpression(firstArgument)) {
    return false;
  }

  return firstArgument.properties.some((property) =>
    ts.isPropertyAssignment(property)
    && ts.isIdentifier(property.name)
    && property.name.text === "stationRunId"
  );
}

function packageManifestFiles(): string[] {
  return walk(workspaceRoot)
    .map((filePath) => relative(workspaceRoot, filePath).split(sep).join("/"))
    .filter((filePath) => filePath.endsWith("package.json"))
    .filter((filePath) => !filePath.includes("/node_modules/") && !filePath.includes("/dist/"));
}

function trackedWorkspaceFiles(): string[] {
  return execFileSync("git", ["ls-files"], { cwd: workspaceRoot, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
}

function trackedLocalArtifactViolations(files = trackedWorkspaceFiles()): string[] {
  const approvedGeneratedRoots = ["packages/openclinxr/graphql/src/generated/"];

  return files
    .filter((filePath) => !approvedGeneratedRoots.some((root) => filePath.startsWith(root)))
    .filter((filePath) =>
      /(^|\/)(?:dist|coverage|node_modules|\.turbo|\.venv|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache)(?:\/|$)/.test(filePath)
      || /(^|\/)\.env\.openclinxr\.local$/.test(filePath)
      || /(^|\/)\.DS_Store$/.test(filePath)
      || /\.(?:pyc|pyo|log|tmp)$/.test(filePath)
    );
}

function workspacePackageDependencyReferences(dependencies: string[]): WorkspaceDependencyReference[] {
  return packageManifestFiles().flatMap((filePath) => {
    const packageJson = JSON.parse(readFileSync(join(workspaceRoot, filePath), "utf8")) as Record<string, Record<string, string>>;

    return dependencyFields.flatMap((field) =>
      dependencies
        .filter((dependency) => packageJson[field]?.[dependency])
        .map((dependency) => ({ manifestPath: filePath, field, dependency })),
    );
  });
}

function workspacePackageDependencyFindings(blockedDependencies: string[]): string[] {
  return workspacePackageDependencyReferences(blockedDependencies).map(({ manifestPath, field, dependency }) =>
    `${manifestPath}:${field}.${dependency}`
  );
}

function scanMongoMemoryServerBoundary(): MongoMemoryServerBoundaryInput {
  return {
    manifestDependencies: workspacePackageDependencyReferences(["mongodb-memory-server"]),
    sourceReferences: sourceImportReferences("mongodb-memory-server"),
  };
}

function scanDataMongoMongooseBoundary(): DataMongoMongooseBoundaryInput {
  const forbiddenDependencies = ["@openclinxr/data-sources-mongoose-models", "mongoose"];

  return {
    manifestDependencies: workspacePackageDependencyReferences(forbiddenDependencies),
    sourceReferences: forbiddenDependencies.flatMap((dependency) =>
      sourceImportReferences(dependency, sourceFilesUnder("packages/openclinxr/data-mongodb"))
    ),
  };
}

function findApiConcretePersistenceManifestViolations(
  manifestDependencies = workspacePackageDependencyReferences([...apiConcretePersistenceDependencies]),
): string[] {
  return manifestDependencies
    .filter(({ manifestPath, dependency }) =>
      manifestPath === "apps/api/package.json"
      && (apiConcretePersistenceDependencies as readonly string[]).includes(dependency)
    )
    .map(({ manifestPath, field, dependency }) => `manifest:${manifestPath}:${field}.${dependency}`)
    .sort();
}

function findDataMongoMongooseBoundaryViolations(input: DataMongoMongooseBoundaryInput): string[] {
  return [
    ...input.manifestDependencies
      .filter(({ manifestPath, dependency }) =>
        manifestPath === "packages/openclinxr/data-mongodb/package.json"
        && (dependency === "@openclinxr/data-sources-mongoose-models" || dependency === "mongoose")
      )
      .map(({ manifestPath, field, dependency }) => `manifest:${manifestPath}:${field}.${dependency}`),
    ...input.sourceReferences
      .filter(({ filePath }) => filePath.startsWith("packages/openclinxr/data-mongodb/src/"))
      .map(({ filePath, specifier }) => `source:${filePath}:${specifier}`),
  ].sort();
}

function scanPaidProviderBoundary(): PaidProviderBoundaryInput {
  return {
    manifestDependencies: workspacePackageDependencyReferences([...paidCloudProviderDependencies]),
    ...scanPaidProviderText(paidProviderPolicyTextFiles(), (path) => readFileSync(join(workspaceRoot, path), "utf8")),
  };
}

function scanPaidProviderText(files: string[], readText: (path: string) => string) {
  const sourceReferences: SourceImportReference[] = [];
  const envKeyReferences: PaidProviderBoundaryInput["envKeyReferences"] = [];
  const imports = paidCloudProviderDependencies.map(createSourceImportPattern);
  const keys = paidCloudProviderEnvKeys.map((envKey) => ({
    envKey,
    pattern: new RegExp(`\\b${escapeRegExp(envKey)}\\b`),
  }));

  for (const filePath of files) {
    const text = readText(filePath);
    for (const pattern of imports) {
      for (const match of text.matchAll(pattern)) {
        sourceReferences.push({ filePath, specifier: match[1] ?? match[2] });
      }
    }
    for (const { envKey, pattern } of keys) {
      if (pattern.test(text)) envKeyReferences.push({ filePath, envKey });
    }
  }
  return { sourceReferences, envKeyReferences };
}

function findPaidProviderBoundaryViolations(input: PaidProviderBoundaryInput): string[] {
  return [
    ...input.envKeyReferences.map(({ filePath, envKey }) => `env:${filePath}:${envKey}`),
    ...input.manifestDependencies.map(({ manifestPath, field, dependency }) =>
      `manifest:${manifestPath}:${field}.${dependency}`
    ),
    ...input.sourceReferences.map(({ filePath, specifier }) => `source:${filePath}:${specifier}`),
  ].sort();
}

function findMongoMemoryServerBoundaryViolations(input: MongoMemoryServerBoundaryInput): string[] {
  return [
    ...input.manifestDependencies
      .filter(({ dependency }) => dependency === "mongodb-memory-server")
      .filter(({ manifestPath, field }) => {
        if (manifestPath === "packages/cellix/server-mongodb-memory-mock/package.json") {
          return field !== "dependencies";
        }
        return field !== "devDependencies"
          || ![
            "packages/openclinxr/data-mongodb/package.json",
            "packages/openclinxr/data-sources-mongoose-models/package.json",
          ].includes(manifestPath);
      })
      .map(({ manifestPath, field, dependency }) => `manifest:${manifestPath}:${field}.${dependency}`),
    ...input.sourceReferences
      .filter(({ specifier }) => specifier === "mongodb-memory-server" || specifier.startsWith("mongodb-memory-server/"))
      .filter(({ filePath }) => !isAllowedMongoMemoryServerSource(filePath))
      .map(({ filePath, specifier }) => `source:${filePath}:${specifier}`),
  ].sort();
}

function isAllowedMongoMemoryServerSource(filePath: string): boolean {
  return [
    /^packages\/openclinxr\/data-mongodb\/src\/.*\.test\.ts$/,
    /^packages\/openclinxr\/data-sources-mongoose-models\/src\/(?:.*\.test\.ts|mongoose-memory-context\.ts)$/,
    /^packages\/cellix\/server-mongodb-memory-mock\/src\/index\.ts$/,
  ].some((pattern) => pattern.test(filePath));
}

function createSourceImportPattern(specifier: string): RegExp {
  return new RegExp(
    `(?:from\\s+["'](${escapeRegExp(specifier)}(?:/[^"']*)?)["']|import\\s*\\(\\s*["'](${escapeRegExp(specifier)}(?:/[^"']*)?)["']\\s*\\))`,
    "g",
  );
}

function sourceImportReferences(specifier: string, files = [...sourceFilesUnder("apps"), ...sourceFilesUnder("packages")]): SourceImportReference[] {
  const importPattern = createSourceImportPattern(specifier);
  return files.flatMap((filePath) => {
    const sourceText = readFileSync(join(workspaceRoot, filePath), "utf8");
    return [...sourceText.matchAll(importPattern)].map((match) => ({
      filePath,
      specifier: match[1] ?? match[2] ?? specifier,
    }));
  });
}

/**
 * Enumerated once per process by checks/paid-provider-scan.ts (git ls-files + memoisation, #352) —
 * a full-tree walk plus per-file `git check-ignore` spawns exceeded the suite's 5 s timeout at
 * rest and closed the land path for every commit staging `apps/**`.
 */
function paidProviderPolicyTextFiles(): string[] {
  return collectPaidProviderPolicyFiles();
}

function isGitIgnoredWorkspacePath(filePath: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", "--", filePath], { cwd: workspaceRoot });
    return true;
  } catch {
    return false;
  }
}

function typescriptFilesUnder(root: string): string[] {
  const absoluteRoot = join(workspaceRoot, root);
  if (!existsSync(absoluteRoot)) {
    return [];
  }

  return walk(absoluteRoot)
    .map((filePath) => relative(workspaceRoot, filePath).split(sep).join("/"))
    .filter((filePath) => /\.tsx?$/.test(filePath));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Version a bare `catalog:` reference resolves to in the pnpm-workspace.yaml catalog block. */
function catalogVersionFor(packageName: string): string {
  const lines = readFileSync(join(workspaceRoot, "pnpm-workspace.yaml"), "utf8").split("\n");
  const start = lines.findIndex((line) => line.trim() === "catalog:");
  if (start < 0) {
    throw new Error("pnpm-workspace.yaml has no catalog block to resolve `catalog:` against");
  }
  const blockLines: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^\S/.test(line)) {
      break;
    }
    blockLines.push(line);
  }
  const escaped = escapeRegExp(packageName);
  const match = new RegExp(`^\\s+(?:"${escaped}"|${escaped}):\\s*"([^"]+)"`, "m").exec(blockLines.join("\n"));
  if (!match?.[1]) {
    throw new Error(`pnpm-workspace.yaml catalog has no ${packageName} version to resolve \`catalog:\` against`);
  }
  return match[1];
}

/** Resolve a manifest version specifier, expanding `catalog:` via pnpm-workspace.yaml. */
function resolveManifestVersion(version: string | undefined, packageName: string): string | undefined {
  return version === "catalog:" ? catalogVersionFor(packageName) : version;
}

function lockfileContainsDependency(lockfileText: string, dependency: string): boolean {
  const escapedDependency = dependency.replaceAll("/", "\\/").replaceAll("@", "\\@");
  return new RegExp(`(?:^|\\n)\\s*(?:${escapedDependency}:|/${escapedDependency}@)`).test(lockfileText);
}

function findIwsdkLockfilePackages(lockfileText: string): string[] {
  return [...new Set([...lockfileText.matchAll(/(?:^|\n)\s*\/?(@iwsdk\/[^@\s:]+|@meta-quest\/hzdb)@/g)]
    .map((match) => match[1])
    .filter((dependency): dependency is string => Boolean(dependency)))];
}

function findSidecarProductionUiCouplings(): string[] {
  const sidecarSourceFiles = sourceFilesUnder("apps/arena/ui-xr-iwsdk-spike");
  const sourceImportPattern =
    /(?:from\s*["']|import\s*["']|import\s*\(\s*["']|require\s*\(\s*["'])([^"']+)/g;
  const sourceViolations = sidecarSourceFiles.flatMap((filePath) => {
    const sourceText = readFileSync(join(workspaceRoot, filePath), "utf8");
    return [...sourceText.matchAll(sourceImportPattern)]
      .map((match) => match[1])
      .filter((specifier): specifier is string => Boolean(specifier))
      .filter((specifier) => sidecarImportTargetsProductionUi(filePath, specifier))
      .map((specifier) => `source:${filePath}:${specifier}`);
  });
  const manifestViolations = workspacePackageDependencyReferences(["@openclinxr/ui-xr"])
    .filter(({ manifestPath }) => manifestPath === "apps/arena/ui-xr-iwsdk-spike/package.json")
    .map(({ manifestPath, field, dependency }) => `manifest:${manifestPath}:${field}.${dependency}`);

  return [...manifestViolations, ...sourceViolations].sort();
}

function sidecarImportTargetsProductionUi(importerFilePath: string, specifier: string): boolean {
  if (specifier === "@openclinxr/ui-xr" || specifier.startsWith("@openclinxr/ui-xr/")) {
    return true;
  }
  if (specifier.includes("apps/ui-xr/src")) {
    return true;
  }
  if (!specifier.startsWith(".")) {
    return false;
  }

  const resolvedPath = join(workspaceRoot, dirname(importerFilePath), specifier);
  return relative(join(workspaceRoot, "apps/ui-xr/src"), resolvedPath).split(sep).join("/").startsWith("..") === false;
}

function userFacingTextFragments(filePath: string): string[] {
  const sourceText = readFileSync(join(workspaceRoot, filePath), "utf8");
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fragments: string[] = [];

  function visit(node: ts.Node): void {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      fragments.push(node.text);
    } else if (ts.isJsxText(node)) {
      const text = node.getText(sourceFile).trim();
      if (text.length > 0) {
        fragments.push(text);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return fragments;
}

function walk(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const childPath = join(root, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "dist" || entry.name === "node_modules" || entry.name === ".git" || entry.name === ".claude") {
        return [];
      }
      return walk(childPath);
    }
    return entry.isFile() ? [childPath] : [];
  });
}

function findWorkspaceRoot(): string {
  let candidate = process.cwd();

  while (true) {
    if (existsSync(join(candidate, "pnpm-workspace.yaml"))) {
      return candidate;
    }

    const parent = dirname(candidate);
    if (parent === candidate) {
      throw new Error("Could not find workspace root containing pnpm-workspace.yaml");
    }
    candidate = parent;
  }
}

/*──────────────────────────────────────────────────────────thin-app budget ratchet──────────────────────────────────────────────────────────*/
describe("thin-app budget ratchet", () => {
  it("thin-app budget ratchet: ui-admin src non-test .tsx count must not grow", () => {
    // Baseline count recorded at test addition: 40 non-test .tsx files under apps/ui-admin/src
    // (recorded 2026-09-04). This test fails if the count grows beyond 40.
    // Allowlisted roots that are always permitted regardless of count: app.tsx, main.tsx, api-client*.ts
    const allNonTestTsx = sourceFilesUnder("apps/ui-admin/src")
      .filter((p) => !/\.test\.tsx?$/.test(p) && !/-[^/-]*shot-main\.tsx/.test(p) && p !== "vite-env.d.ts");

    // Record current count in a comment so future reviewers know the baseline
    const currentCount = allNonTestTsx.length;

    // Fail if count has grown beyond the recorded baseline (40)
    expect(currentCount).toBeLessThanOrEqual(40);
  });
});

/*──────────────────────────────────────────────────────────manifest direction──────────────────────────────────────────────────────────*/
describe("manifest direction", () => {
  it("manifest direction: ui-admin package.json must depend on @openclinxr/ui-shared and @openclinxr/ui-route-admin", () => {
    const uiAdminManifestPath = join(workspaceRoot, "apps/ui-admin/package.json");
    const uiAdminManifest = JSON.parse(readFileSync(uiAdminManifestPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    expect(uiAdminManifest.dependencies?.["@openclinxr/ui-shared"]).toBeDefined();
    expect(uiAdminManifest.dependencies?.["@openclinxr/ui-route-admin"]).toBeDefined();
  });

  it("no @openclinxr/ui-admin|ui-xr|api package manifest may depend on a workspace app", () => {
    const uiPkgs = sourceFilesUnder("packages/openclinxr").filter(
      (p) => /\/ui-[^/]+\/package\.json$/.test(p),
    );

    for (const pkgPath of uiPkgs) {
      const pkgJson = JSON.parse(readFileSync(join(workspaceRoot, pkgPath), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      // Only forbid workspace app deps for the three top-level app packages;
      // inter-package ui-* -> ui-* dependencies (e.g. ui-route-admin -> ui-route-shared)
      // remain allowed.
      const forbiddenDeps = Object.keys({ ...pkgJson.dependencies, ...pkgJson.devDependencies }).filter(
        (d) => /^@openclinxr\/ui-admin$/.test(d) || /^@openclinxr\/ui-xr$/.test(d) || /^@openclinxr\/api$/.test(d),
      );
      expect(forbiddenDeps).toEqual([]);
    }
  });
});

/*──────────────────────────────────────────────────────────source direction──────────────────────────────────────────────────────────*/
describe("source direction", () => {
  it("no ui-* package under packages/openclinxr may import from apps/ (incl. @openclinxr/ui-admin specifier and relative imports)", () => {
    // Gather ALL ui-* source dirs under packages/openclinxr (not hardcoded dirs)
    const uiSourceDirs = sourceFilesUnder("packages/openclinxr")
      .filter((p) => /\/ui-[^/]+\/src\//.test(p))
      .map((p) => {
        // extract the ui-dir prefix like "packages/openclinxr/ui-admin/src" or "packages/openclinxr/ui-route-admin/src"
        const m = p.match(/^packages\/openclinxr\/ui-[^/]+\/src/);
        return m ? m[0] : null;
      })
      .filter(Boolean) as string[];

    // For each ui source file, check it does not import from apps/.
    // Patterns cover single+double quotes and relative imports anywhere in the specifier:
    const importFromAppsPattern = /from ["']apps\//;
    const importFromUiAdminPattern = /from ["']@openclinxr\/(ui-admin|ui-xr|api)["']/;
    const relativeImportFromAppsPattern = /\.\.\/apps\//;

    for (const uiDir of uiSourceDirs) {
      const files = sourceFilesUnder(uiDir);
      for (const filePath of files) {
        const sourceText = readFileSync(join(workspaceRoot, filePath), "utf8");
        expect(sourceText).not.toMatch(importFromAppsPattern);
        expect(sourceText).not.toMatch(importFromUiAdminPattern);
        expect(sourceText).not.toMatch(relativeImportFromAppsPattern);
      }
    }
  });
});

/*──────────────────────────────────────────────────────────route manifest export──────────────────────────────────────────────────────────*/
describe("route manifest export", () => {
  it("packages/openclinxr/ui-route-admin/src/index.ts MUST export adminWorkbenchRoutes", () => {
    const indexPath = join(workspaceRoot, "packages/openclinxr/ui-route-admin/src/index.ts");
    const indexExists = existsSync(indexPath);
    expect(indexExists).toBe(true);

    const indexContent = readFileSync(indexPath, "utf8");
    expect(indexContent).toContain("export const adminWorkbenchRoutes");
  });

  it("if packages/openclinxr/ui-admin-route-*/src/index.tsx exist with content, each MUST export Root", () => {
    const uiRouteAdminRouteDirs = [
      "packages/openclinxr/ui-admin-route-authoring",
      "packages/openclinxr/ui-admin-route-exam-forms",
      "packages/openclinxr/ui-admin-route-review-replay",
      "packages/openclinxr/ui-admin-route-scenario-bank",
    ];

    for (const routeDir of uiRouteAdminRouteDirs) {
      const indexPath = join(workspaceRoot, `${routeDir}/src/index.tsx`);
      if (existsSync(indexPath)) {
        const indexContent = readFileSync(indexPath, "utf8").trim();
        expect(indexContent).toContain("export const Root");
      }
    }
  });
});

/*──────────────────────────────────────────────────────────ui component naming──────────────────────────────────────────────────────────*/
describe("ui component naming", () => {
  // Shared component marker regex for kebab-case validation across ui-* dirs.
  const componentMarker = /<[A-Za-z][\w.-]*(\s[^<>]*)?\/?>|<\/[A-Za-z][\w.-]*>|React\.(FC|FunctionComponent|Component|Element)|:\s*(React\.)?(FC|FunctionComponent|ReactElement|ReactNode)\b|JSX\.Element/;

  it("ui-* component files use lower kebab-case basenames", () => {
    // Covers all ui-* dirs via glob, not hardcoded dirs; governs current + future files.
    const uiFiles = sourceFilesUnder("packages/openclinxr")
      .filter((filePath) => /^packages\/openclinxr\/ui-[^/]+\/src\//.test(filePath));
    const violations = uiFiles.filter((filePath) => {
      const base = basename(filePath);
      if (base === "index.ts" || base === "index.tsx" || base === "vite-env.d.ts") {
        return false;
      }
      const stem = base.split(".")[0] ?? "";
      const isSuffixed = /\.(test|stories|container)\.tsx?$/.test(base);
      if (filePath.endsWith(".tsx") || isSuffixed) {
        return !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(stem);
      }
      if (filePath.endsWith(".ts")) {
        const sourceText = readFileSync(join(workspaceRoot, filePath), "utf8");
        if (!componentMarker.test(sourceText)) {
          return false;
        }
        return !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(stem);
      }
      return false;
    });

    expect(uiFiles.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it("apps/ui-admin/src/ kebab-case basenames", () => {
    // Parallel test for apps/ui-admin/src: every NON-TEST .tsx (and component-bearing
    // non-test .ts) must have a lower kebab-case basename. Test files (*.test.*) keep
    // the source filename they cover (e.g. App.test.tsx covers app.tsx) and are excluded.
    // Allowlist: index.*, main.*, vite-env.d.ts, *.stories.*, *.container.*, *-shot-main.*.
    const adminFiles = sourceFilesUnder("apps/ui-admin/src")
      .filter((filePath) => /^apps\/ui-admin\/src\//.test(filePath))
      .filter((filePath) => !/\.(test|spec)\.tsx?$/.test(filePath));
    const violations = adminFiles.filter((filePath) => {
      const base = basename(filePath);
      if (base === "index.ts" || base === "index.tsx" || base === "vite-env.d.ts") {
        return false;
      }
      const stem = base.split(".")[0] ?? "";
      const isSuffixed = /\.(stories|container)\.tsx?$/.test(base);
      if (filePath.endsWith(".tsx") || isSuffixed) {
        return !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(stem);
      }
      if (filePath.endsWith(".ts")) {
        const sourceText = readFileSync(join(workspaceRoot, filePath), "utf8");
        if (!componentMarker.test(sourceText)) {
          return false;
        }
        return !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(stem);
      }
      return false;
    });

    expect(adminFiles.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });
});
