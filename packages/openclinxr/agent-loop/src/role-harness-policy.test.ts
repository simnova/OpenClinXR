import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildGrokRepoAgentSpawnSpec,
  buildRepoAgentSpawnPrompt,
} from "@openclinxr/agent-loop/grok-repo-agent-spawn";
import {
  GROK_WORKER_FALLBACK_MODEL,
  GROK_WORKER_MODEL,
  getRepoRoleHarnessPolicy,
  pathMatchesAnyGlob,
  resolveHarnessModelSpec,
} from "@openclinxr/agent-loop/role-harness-policy";
import {
  verifySliceBrief,
  type SliceBrief,
  type SliceHandoff,
} from "@openclinxr/agent-loop/slice-team";


const ROLE_IDS = [
  "architect",
  "archivist",
  "asset-pipeline-lead",
  "chief-coordinator",
  "clinical-safety-critic",
  "hrbp",
  "implementation-plan-gap-attacker",
  "imagine-trellis",
  "implementation-planning-lead",
  "license-provenance-specialist",
  "openclaw-drift-police",
  "pediatrics-physician",
  "pmo",
  "productivity-skeptic",
  "rigging-animation-specialist",
  "visual-realism-adversary",
  "vp-engineering-delivery",
  "xr-systems-architect",
] as const;

function policies() {
  return ROLE_IDS.map((roleId) => {
    const policy = getRepoRoleHarnessPolicy(roleId);
    if (!policy) throw new Error(`missing policy for ${roleId}`);
    return policy;
  });
}

function scopeOf(roleId: string) {
  const policy = getRepoRoleHarnessPolicy(roleId);
  if (!policy) throw new Error(`missing policy for ${roleId}`);
  return policy.pathScope;
}

function assertTouchedWithinWriteRoots(touched: string[], scope: { writeRoots: string[] }) {
  const violations = touched.filter((p) => !pathMatchesAnyGlob(p, scope.writeRoots));
  return { ok: violations.length === 0, violations };
}

async function soleAuthorChecks(roleId: string, touched: string[]) {
  const brief: SliceBrief = {
    schemaVersion: "openclinxr.slice-brief.v1",
    id: "test-slice",
    goal: "",
    q_gate: "",
    autonomy: "",
    roles: {},
    done_when: [],
  };
  const handoff: SliceHandoff = {
    schemaVersion: "openclinxr.slice-handoff.v1",
    role: roleId,
    sliceId: "test-slice",
    status: "done",
    touched,
    evidence: [],
    blockers: [],
    recommended_next: null,
    updatedAt: new Date().toISOString(),
  };
  const report = await verifySliceBrief({ repoRoot: process.cwd(), brief, handoffs: { [roleId]: handoff } });
  return report.checks.filter((c) => c.rule.startsWith("sole-author:"));
}

function failingLockIds(checks: Array<{ rule: string; passed: boolean }>): string[] {
  return checks.filter((c) => !c.passed).map((c) => c.rule.split(":")[1]!);
}

describe("role-harness-policy", () => {
  it("holds DeepSeek and defaults Grok workers to muse-spark-1 with nemotron fallback", () => {
    expect(GROK_WORKER_MODEL).toBe("muse-spark-1");
    expect(GROK_WORKER_FALLBACK_MODEL).toBe("nemotron-ultra");
  });

  it("maps active repo roles to differentiated tiers and sandboxes", () => {
    expect(getRepoRoleHarnessPolicy("chief-coordinator")).toMatchObject({
      policyTier: "fast_bounded",
      sandboxMode: "read-only",
      moonbridgeAssistOnCodex: true,
    });
    expect(getRepoRoleHarnessPolicy("asset-pipeline-lead")).toMatchObject({
      policyTier: "standard_execution",
      sandboxMode: "workspace-write",
      recommendedSkills: expect.arrayContaining(["anny-asset-pipeline", "provider-boundary"]),
    });
    expect(getRepoRoleHarnessPolicy("vp-engineering-delivery")).toMatchObject({
      policyTier: "frontier_thinking",
      sandboxMode: "read-only",
      moonbridgeAssistOnCodex: false,
    });
  });

  it("resolves harness-specific model specs", () => {
    expect(resolveHarnessModelSpec("fast_bounded", "grok")).toEqual({
      model: "muse-spark-1",
      reasoningEffort: "low",
    });
    expect(resolveHarnessModelSpec("standard_execution", "grok")).toEqual({
      model: "muse-spark-1",
      reasoningEffort: "medium",
    });
    expect(resolveHarnessModelSpec("standard_execution", "codex")).toEqual({
      model: "gpt-5.4",
      reasoningEffort: "medium",
    });
    expect(resolveHarnessModelSpec("frontier_thinking", "grok")).toEqual({
      model: "grok-build",
      reasoningEffort: "xhigh",
    });
  });


  it("covers all documented active repo roles", () => {
    for (const roleId of ROLE_IDS) {
      expect(getRepoRoleHarnessPolicy(roleId)?.roleId, roleId).toBe(roleId);
    }
    expect(policies()).toHaveLength(18);
  });

  describe("pathScope", () => {
    it("every policy has non-empty writeRoots, readRoots, forbidden, outputRoots", () => {
      for (const policy of policies()) {
        expect(policy.pathScope, `${policy.roleId}: pathScope must exist`).toBeDefined();
        expect(policy.pathScope.writeRoots.length, `${policy.roleId}: writeRoots must be non-empty`).toBeGreaterThan(0);
        expect(policy.pathScope.readRoots.length, `${policy.roleId}: readRoots must be non-empty`).toBeGreaterThan(0);
        expect(policy.pathScope.forbidden.length, `${policy.roleId}: forbidden must be non-empty`).toBeGreaterThan(0);
        expect(policy.pathScope.outputRoots.length, `${policy.roleId}: outputRoots must be non-empty`).toBeGreaterThan(0);
      }
    });

    it("hrbp writeScope still mentions agent-ops", () => {
      const hrbp = getRepoRoleHarnessPolicy("hrbp");
      expect(hrbp).toBeDefined();
      expect(hrbp?.writeScopeNote).toContain("agent-ops");
    });

    it("role list length is 18 (includes architect + archivist + hrbp + pmo + imagine-trellis)", () => {
      expect(policies().length).toBe(18);
      expect(policies().some((p) => p.roleId === "architect")).toBe(true);
      expect(policies().some((p) => p.roleId === "archivist")).toBe(true);
      expect(policies().some((p) => p.roleId === "hrbp")).toBe(true);
      expect(policies().some((p) => p.roleId === "pmo")).toBe(true);
    });

    it("pmo owns temporal cadence writeRoots and worktree CLI", () => {
      const policy = getRepoRoleHarnessPolicy("pmo");
      expect(policy).toBeDefined();
      expect(policy?.policyTier).toBe("standard_execution");
      expect(policy?.sandboxMode).toBe("workspace-write");
      expect(policy?.pathScope.writeRoots).toEqual(
        expect.arrayContaining([
          "docs/agent-ops/DOC-HYGIENE-CADENCE.md",
          "agents/coordinator/pmo/**",
        ]),
      );
      expect(policy?.pathScope.preferredCli).toEqual(
        expect.arrayContaining(["pnpm openclaw:worktree:list"]),
      );
      expect(policy?.pathScope.forbidden).toEqual(
        expect.arrayContaining(["apps/**", "packages/**", "docs/agent-ops/PATH-SCOPE.md"]),
      );
    });

    it("archivist is fast_bounded read-only warehouse retrieval", () => {
      const policy = getRepoRoleHarnessPolicy("archivist");
      expect(policy).toBeDefined();
      expect(policy?.policyTier).toBe("fast_bounded");
      expect(policy?.sandboxMode).toBe("read-only");
      expect(policy?.pathScope.writeRoots).toEqual(
        expect.arrayContaining([".openclinxr/docs-archive/**", "agents/coordinator/archivist/**"]),
      );
      expect(policy?.pathScope.readRoots).toEqual(
        expect.arrayContaining(["docs/_archive/**", "docs/agent-ops/DOC-WAREHOUSE.md"]),
      );
      expect(policy?.pathScope.forbidden).toEqual(
        expect.arrayContaining(["apps/**", "packages/**", "docs/agent-ops/PATH-SCOPE.md"]),
      );
      expect(policy?.pathScope.preferredCli).toEqual(
        expect.arrayContaining(["rg"]),
      );
    });

    it("architect has composition writeRoots and bans image tools", () => {
      const policy = getRepoRoleHarnessPolicy("architect");
      expect(policy).toBeDefined();
      expect(policy?.policyTier).toBe("standard_execution");
      expect(policy?.sandboxMode).toBe("workspace-write");
      expect(policy?.pathScope.writeRoots).toEqual(
        expect.arrayContaining([
          "packages/cellix/**",
          "packages/openclinxr-verification/architecture-rules/**",
          "docs/agent-ops/COMPOSITION-ROOTS.md",
        ]),
      );
      expect(policy?.pathScope.preferredCli).toEqual(
        expect.arrayContaining(["pnpm -F @openclinxr/architecture-rules", "pnpm boundaries"]),
      );
    });

    it("outputRoots always includes handoff JSON for roleId", () => {
      for (const policy of policies()) {
        const hasHandoff = policy.pathScope.outputRoots.some((p) =>
          p.includes(policy.roleId),
        );
        expect(hasHandoff, `${policy.roleId}: outputRoots must include roleId pattern`).toBe(true);
      }
    });

    it("readRoots includes writeRoots and coordination files", () => {
      for (const policy of policies()) {
        for (const w of policy.pathScope.writeRoots) {
          expect(policy.pathScope.readRoots, `${policy.roleId}: readRoots must include writeRoot ${w}`).toContain(w);
        }
        expect(policy.pathScope.readRoots).toContain("AGENTS.md");
        expect(policy.pathScope.readRoots).toContain("PROJECT_STATUS.md");
      }
    });
  });

  describe("pathMatchesAnyGlob", () => {
    it("exact match", () => {
      expect(pathMatchesAnyGlob("PROJECT_STATUS.md", ["PROJECT_STATUS.md"])).toBe(true);
    });

    it("wildcard match", () => {
      expect(pathMatchesAnyGlob("operator-steering.md", ["operator-*.md"])).toBe(true);
    });

    it("double star directory match", () => {
      expect(pathMatchesAnyGlob("apps/arena/foo.ts", ["apps/**"])).toBe(true);
    });

    it("double star nested match", () => {
      expect(pathMatchesAnyGlob("packages/openclinxr/arena/src/index.ts", ["packages/openclinxr/arena/**"])).toBe(true);
    });

    it("no match", () => {
      expect(pathMatchesAnyGlob("apps/api/server.ts", ["packages/**", "docs/**"])).toBe(false);
    });

    it("matches multiple globs", () => {
      expect(pathMatchesAnyGlob("docs/openclinxr/something.md", ["apps/**", "docs/openclinxr/**"])).toBe(true);
    });

    it("trailing /** matches contents", () => {
      expect(pathMatchesAnyGlob(".openclinxr/slices/foo/handoffs/bar.json", [".openclinxr/slices/**"])).toBe(true);
    });
  });

  describe("assertTouchedWithinWriteRoots", () => {
    const scope = {
      writeRoots: ["PROJECT_STATUS.md", "docs/openclinxr/**", "operator-*.md"],
      readRoots: [],
      forbidden: ["apps/**"],
      outputRoots: [],
    };

    it("all within write roots", () => {
      const result = assertTouchedWithinWriteRoots(
        ["PROJECT_STATUS.md", "docs/openclinxr/foo.md", "operator-blocker.md"],
        scope,
      );
      expect(result.ok).toBe(true);
      expect(result.violations).toEqual([]);
    });

    it("detects violation", () => {
      const result = assertTouchedWithinWriteRoots(
        ["PROJECT_STATUS.md", "apps/api/server.ts"],
        scope,
      );
      expect(result.ok).toBe(false);
      expect(result.violations).toEqual(["apps/api/server.ts"]);
    });
  });

  describe("path scope in spawn prompts", () => {
    it("chief-coordinator pathScope covers root README/docs for promote", () => {
      const scope = scopeOf("chief-coordinator");
      expect(scope.writeRoots).toEqual(
        expect.arrayContaining([
          "PROJECT_STATUS.md",
          "README.md",
          "docs/index.html",
          "docs/agent-ops/**",
          ".openclinxr/epics/**",
          "tools/openclinxr/openclaw/**",
        ]),
      );
      expect(scope.preferredCli).toEqual(expect.arrayContaining(["pnpm openclaw:epic"]));
    });

    it("emits PATH SCOPE heading", () => {
      const policy = getRepoRoleHarnessPolicy("chief-coordinator")!;
      const block = buildRepoAgentSpawnPrompt({
        roleId: "chief-coordinator",
        roleDir: "agents/coordinator/chief-coordinator",
        policy,
      });
      expect(block).toContain("PATH SCOPE");
      expect(block).toContain("Write roots");
      expect(block).toContain("Forbidden");
      expect(block).toContain("Read preference");
      expect(block).toContain("Output roots");
      expect(block).toContain("PROJECT_STATUS.md");
    });

    it("includes preferred CLI when present", () => {
      const policy = getRepoRoleHarnessPolicy("xr-systems-architect")!;
      const block = buildRepoAgentSpawnPrompt({
        roleId: "xr-systems-architect",
        roleDir: "agents/core/xr-systems-architect",
        policy,
      });
      expect(block).toContain("Preferred CLI");
      expect(block).toContain("pnpm --filter @openclinxr/ui-xr");
      // Wave B2 soft-warn
      expect(block).toContain("prefer preferredCli filters");
    });
  });



  describe("spawn prompt path scope integration", () => {
    it("spawn prompt includes PATH SCOPE block for chief-coordinator", () => {
      const policy = getRepoRoleHarnessPolicy("chief-coordinator")!;
      const prompt = buildRepoAgentSpawnPrompt({
        roleId: "chief-coordinator",
        roleDir: "agents/coordinator/chief-coordinator",
        policy,
      });
      expect(prompt).toContain("PATH SCOPE");
    });

    it("spawn prompt is shorter than 4500 chars for typical roles", () => {
      // The prompt embeds the absolute workspace root, so normalize it to a
      // fixed 24-char placeholder before measuring: checkout path must not
      // affect the bound. Root resolved the same way as grok-repo-agent-spawn.
      const PLACEHOLDER = "WORKSPACE-ROOT-PLACEHOLD"; // 24 chars
      let rootDir = dirname(fileURLToPath(import.meta.url));
      for (let i = 0; i < 12; i += 1) {
        if (existsSync(join(rootDir, "pnpm-workspace.yaml"))) break;
        rootDir = dirname(rootDir);
      }
      for (const role of [
        "chief-coordinator",
        "asset-pipeline-lead",
        "xr-systems-architect",
        "hrbp",
        "openclaw-drift-police",
        "architect",
      ] as const) {
        const policy = getRepoRoleHarnessPolicy(role)!;
        const prompt = buildRepoAgentSpawnPrompt({
          roleId: role,
          roleDir: `agents/${role}`,
          policy,
        });
        const normalized = prompt.split(rootDir).join(PLACEHOLDER);
        expect(normalized.length, `${role} prompt length ${normalized.length}`).toBeLessThan(4500);
        expect(prompt).toContain("Rehydrate: pathScope");
        expect(prompt).not.toContain("Confirm AGENTS.md, PROJECT_STATUS.md, docs/agent-factory");
        expect(prompt).toContain("PATH SCOPE");
        expect(prompt).toContain("MANDATE_VISIBILITY");
      }
    });

    it("workspace-write spawn prompts include COMPOSITION-ROOTS pointer", () => {
      for (const role of ["architect", "asset-pipeline-lead", "xr-systems-architect"] as const) {
        const policy = getRepoRoleHarnessPolicy(role)!;
        const prompt = buildRepoAgentSpawnPrompt({
          roleId: role,
          roleDir: `agents/core/${role}`,
          policy,
        });
        expect(prompt, role).toContain("COMPOSITION-ROOTS");
        expect(prompt, role).toContain("docs/agent-ops/COMPOSITION-ROOTS.md");
      }
      const scout = getRepoRoleHarnessPolicy("openclaw-drift-police")!;
      const scoutPrompt = buildRepoAgentSpawnPrompt({
        roleId: "openclaw-drift-police",
        roleDir: "agents/adversarial/openclaw-drift-police",
        policy: scout,
      });
      expect(scoutPrompt).not.toContain("COMPOSITION-ROOTS: feature→packages");
    });

    it("spawn spec includes pathScope", () => {
      const spec = buildGrokRepoAgentSpawnSpec({
        roleId: "chief-coordinator",
        roleDir: "agents/coordinator/chief-coordinator",
        group: "coordinator",
      });
      expect(spec.pathScope).toBeDefined();
      expect(spec.pathScope.writeRoots.length).toBeGreaterThan(0);
      expect(spec.pathScope.forbidden).toContain("apps/**");
    });

    it("spawn spec pathScope is valid for all roles", () => {
      for (const policy of policies()) {
        const spec = buildGrokRepoAgentSpawnSpec({
          roleId: policy.roleId,
          roleDir: `agents/coordinator/${policy.roleId}`,
          group: "test",
        });
        expect(spec.pathScope.writeRoots.length, `${policy.roleId}: writeRoots`).toBeGreaterThan(0);
        expect(spec.pathScope.forbidden.length, `${policy.roleId}: forbidden`).toBeGreaterThan(0);
      }
    });
  });


  describe("sole-author locks via verify", () => {

    it("architect owns composition-roots and can touch COMPOSITION-ROOTS + cellix", async () => {
      const checks = await soleAuthorChecks("architect", [
        "docs/agent-ops/COMPOSITION-ROOTS.md",
        "packages/cellix/config-typescript/package.json",
        "packages/openclinxr-verification/architecture-rules/src/workspace-architecture.test.ts",
      ]);
      expect(checks.filter((c) => !c.passed)).toEqual([]);
    });

    it("other role triggers violation for composition-roots paths", async () => {
      const checks = await soleAuthorChecks("asset-pipeline-lead", [
        "packages/cellix/config-vitest/package.json",
      ]);
      expect(failingLockIds(checks)).toContain("composition-roots");
    });


    it("owner role does not trigger violation for own locked paths", async () => {
      const checks = await soleAuthorChecks("hrbp", [
        "docs/agent-ops/roster-review.md",
      ]);
      expect(checks.filter((c) => !c.passed)).toEqual([]);
    });

    it("other role triggers violation for locked agent-ops path", async () => {
      const checks = await soleAuthorChecks("asset-pipeline-lead", [
        "docs/agent-ops/something.md",
      ]);
      const failing = checks.filter((c) => !c.passed);
      expect(failing.length).toBeGreaterThanOrEqual(1);
      expect(failingLockIds(checks)).toContain("agent-roster");
      expect(failing[0]!.detail).toContain("locked by hrbp");
    });

    it("other role triggers violation for protected blueprint docs", async () => {
      const checks = await soleAuthorChecks("xr-systems-architect", [
        "docs/openclinxr/blueprint-factory-drift-guardrails-2026-05-27.md",
      ]);
      const failing = checks.filter((c) => !c.passed);
      expect(failing.length).toBeGreaterThanOrEqual(1);
      expect(failingLockIds(checks)).toContain("protected-blueprint");
      expect(failing[0]!.detail).toContain("locked by openclaw-drift-police");
    });

    it("openclaw-drift-police owns protected-blueprint and can touch it", async () => {
      const checks = await soleAuthorChecks("openclaw-drift-police", [
        "docs/openclinxr/blueprint-factory-drift-guardrails-2026-05-27.md",
        "docs/openclinxr/openclaw-runbook-2026-05-27.md",
      ]);
      expect(checks.filter((c) => !c.passed)).toEqual([]);
    });

    it("other role triggers violation for ceo-voice path", async () => {
      const checks = await soleAuthorChecks("rigging-animation-specialist", [
        "docs/agent-ops/CEO-VOICE.md",
      ]);
      const failing = checks.filter((c) => !c.passed);
      expect(failing.length).toBeGreaterThanOrEqual(1);
      expect(failingLockIds(checks)).toContain("ceo-voice");
    });

    it("other role triggers violation for path-scope-policy file", async () => {
      const checks = await soleAuthorChecks("clinical-safety-critic", [
        "packages/openclinxr/agent-loop/src/role-harness-policy.ts",
      ]);
      const failing = checks.filter((c) => !c.passed);
      expect(failing.length).toBeGreaterThanOrEqual(1);
      expect(failingLockIds(checks)).toContain("path-scope-policy");
    });

    it("empty touched returns no violations", async () => {
      const checks = await soleAuthorChecks("asset-pipeline-lead", []);
      expect(checks).toEqual([]);
    });

    it("touching an unlocked file returns no violations", async () => {
      const checks = await soleAuthorChecks("asset-pipeline-lead", [
        "tools/openclinxr/asset-pipeline/generate.ts",
      ]);
      expect(checks.filter((c) => !c.passed)).toEqual([]);
    });
  });

  describe("coverage-gap admissions (ci-closure-20261020, minimal exact roots)", () => {
    it("architect admits verified-unowned compute infrastructure + lockfile, nothing broad", () => {
      const scope = scopeOf("architect");
      expect(scope.writeRoots).toEqual(
        expect.arrayContaining([
          "packages/openclinxr/compute-slots/**",
          "packages/openclinxr/service-local-compute/**",
          "pnpm-lock.yaml",
        ]),
      );
      const admitted = assertTouchedWithinWriteRoots(
        [
          "packages/openclinxr/compute-slots/src/slots.ts",
          "packages/openclinxr/compute-slots/src/slots.test.ts",
          "packages/openclinxr/service-local-compute/src/local.ts",
          "packages/openclinxr/service-local-compute/src/local-compute.test.ts",
          "pnpm-lock.yaml",
        ],
        scope,
      );
      expect(admitted.ok).toBe(true);
      // No broad widening: feature/factory/capacity/apps roots still refused.
      const refused = assertTouchedWithinWriteRoots(
        [
          "packages/openclinxr/factory-stations/src/index.ts",
          "packages/openclinxr/xr-capacity/src/index.ts",
          "tools/openclinxr/dark-factory/multi-case-runner.ts",
          "tools/openclinxr/evidence/quest-capacity/browser-check.ts",
          "apps/ui-xr/src/static-assets.test.ts",
        ],
        scope,
      );
      expect(refused.ok).toBe(false);
      expect(refused.violations.sort()).toEqual(
        [
          "packages/openclinxr/factory-stations/src/index.ts",
          "packages/openclinxr/xr-capacity/src/index.ts",
          "tools/openclinxr/dark-factory/multi-case-runner.ts",
          "tools/openclinxr/evidence/quest-capacity/browser-check.ts",
          "apps/ui-xr/src/static-assets.test.ts",
        ].sort(),
      );
      expect(scope.writeRoots).not.toContain("packages/**");
      expect(scope.writeRoots).not.toContain("apps/**");
    });

    it("architect admits verified-unowned root package.json, nothing broad", () => {
      const scope = scopeOf("architect");
      expect(scope.writeRoots).toContain("package.json");
      const admitted = assertTouchedWithinWriteRoots(["package.json"], scope);
      expect(admitted.ok).toBe(true);
      // Negative (updated 2026-10-21 prospective: pnpm-workspace.yaml is now its own
      // exact-literal admission below, so this control covers the remaining refusals).
      const refused = assertTouchedWithinWriteRoots(
        ["vitest.config.ts", "apps/api/src/index.ts"],
        scope,
      );
      expect(refused.ok).toBe(false);
      expect(refused.violations.sort()).toEqual(
        ["vitest.config.ts", "apps/api/src/index.ts"].sort(),
      );
      expect(scope.writeRoots).not.toContain("packages/**");
      expect(scope.writeRoots).not.toContain("apps/**");
    });

    it("architect admits prospective exact root pnpm-workspace.yaml, nothing broad", () => {
      const scope = scopeOf("architect");
      expect(scope.writeRoots).toContain("pnpm-workspace.yaml");
      // Positive: the exact workspace root only.
      expect(
        assertTouchedWithinWriteRoots(["pnpm-workspace.yaml"], scope).ok,
      ).toBe(true);
      // Negative: vitest config, other root yaml/json, apps, domain stay refused.
      const refused = assertTouchedWithinWriteRoots(
        [
          "vitest.config.ts",
          "pnpm-workspace.yaml.orig",
          "tsconfig.json",
          ".npmrc",
          "apps/api/src/index.ts",
          "apps/ui-xr/src/static-assets.test.ts",
          "packages/openclinxr/domain/patient.ts",
        ],
        scope,
      );
      expect(refused.ok).toBe(false);
      expect(refused.violations.sort()).toEqual(
        [
          "vitest.config.ts",
          "pnpm-workspace.yaml.orig",
          "tsconfig.json",
          ".npmrc",
          "apps/api/src/index.ts",
          "apps/ui-xr/src/static-assets.test.ts",
          "packages/openclinxr/domain/patient.ts",
        ].sort(),
      );
      // No wildcard broadening: exact literal only.
      expect(scope.writeRoots).not.toContain("*.yaml");
      expect(scope.writeRoots).not.toContain("*.yml");
      expect(scope.writeRoots).not.toContain("pnpm-workspace.*");
      expect(scope.writeRoots).not.toContain("**/*.yaml");
      expect(scope.writeRoots).not.toContain("vitest.config.ts");
      expect(scope.writeRoots).not.toContain("packages/**");
      expect(scope.writeRoots).not.toContain("apps/**");
    });

    it("xr-systems-architect admits mouth-verifier but still refuses the openclaw hook", () => {
      const scope = scopeOf("xr-systems-architect");
      expect(scope.writeRoots).toContain("packages/openclinxr/stations/mouth-verifier/**");
      const admitted = assertTouchedWithinWriteRoots(
        [
          "packages/openclinxr/stations/mouth-verifier/src/evaluator.ts",
          "packages/openclinxr/stations/mouth-verifier/src/headless-scene.ts",
          "packages/openclinxr/stations/mouth-verifier/tsconfig.json",
        ],
        scope,
      );
      expect(admitted.ok).toBe(true);
      const refused = assertTouchedWithinWriteRoots(
        ["tools/openclinxr/openclaw/known-red-tests.json", "apps/api/server.ts"],
        scope,
      );
      expect(refused.ok).toBe(false);
      expect(refused.violations).toEqual([
        "tools/openclinxr/openclaw/known-red-tests.json",
        "apps/api/server.ts",
      ]);
    });

    it("hrbp admits its own roster index but still refuses product packages", () => {
      const scope = scopeOf("hrbp");
      expect(scope.writeRoots).toContain("agents/coordinator/hrbp/index.json");
      expect(
        assertTouchedWithinWriteRoots(
          ["agents/coordinator/hrbp/index.json", "agents/coordinator/hrbp/charter.md"],
          scope,
        ).ok,
      ).toBe(true);
      const refused = assertTouchedWithinWriteRoots(
        ["packages/openclinxr/compute-slots/src/slots.ts", "apps/ui-xr/src/static-assets.test.ts"],
        scope,
      );
      expect(refused.ok).toBe(false);
    });

    it("reassigned factory/evidence/capacity paths resolve to existing rightful owners", () => {
      expect(
        assertTouchedWithinWriteRoots(
          [
            "packages/openclinxr/factory-stations/src/lip_sync/run.ts",
            "packages/openclinxr/factory-stations/consumes.json",
            "tools/openclinxr/dark-factory/multi-case-runner.ts",
            "packages/openclinxr/factory-stations/package.json",
          ],
          scopeOf("implementation-planning-lead"),
        ).ok,
      ).toBe(true);
      expect(
        assertTouchedWithinWriteRoots(
          [
            "packages/openclinxr/xr-capacity/src/index.ts",
            "packages/openclinxr/xr-capacity/package.json",
            "tools/openclinxr/evidence/quest-capacity/browser-check.ts",
            "tools/openclinxr/evidence/consumes.json",
            "apps/ui-xr/src/static-assets.test.ts",
          ],
          scopeOf("xr-systems-architect"),
        ).ok,
      ).toBe(true);
      expect(
        assertTouchedWithinWriteRoots(
          ["tools/openclinxr/evidence/room-ward-finish-chain/sync-static-ward-pin.ts"],
          scopeOf("asset-pipeline-lead"),
        ).ok,
      ).toBe(true);
      expect(
        assertTouchedWithinWriteRoots(
          ["tools/openclinxr/openclaw/known-red-tests.json"],
          scopeOf("chief-coordinator"),
        ).ok,
      ).toBe(true);
      expect(
        assertTouchedWithinWriteRoots(
          ["tools/openclinxr/evidence/check-license-policy.ts"],
          scopeOf("license-provenance-specialist"),
        ).ok,
      ).toBe(true);
      expect(
        assertTouchedWithinWriteRoots(
          ["agents/coordinator/pmo/memory.md"],
          scopeOf("pmo"),
        ).ok,
      ).toBe(true);
      expect(
        assertTouchedWithinWriteRoots(
          ["agents/coordinator/archivist/index.json"],
          scopeOf("archivist"),
        ).ok,
      ).toBe(true);
      expect(
        assertTouchedWithinWriteRoots(
          ["agents/adversarial/openclaw-drift-police/index.json"],
          scopeOf("openclaw-drift-police"),
        ).ok,
      ).toBe(true);
    });

    it("path-scope-policy sole-author lock is intact: PL needs HRBP review, no bypass added", async () => {
      const plChecks = await soleAuthorChecks("implementation-planning-lead", [
        "packages/openclinxr/agent-loop/src/role-harness-policy.ts",
      ]);
      expect(failingLockIds(plChecks)).toContain("path-scope-policy");
      expect(
        plChecks.find((c) => c.rule === "sole-author:path-scope-policy:implementation-planning-lead")!.detail,
      ).toContain("locked by hrbp");
      const hrbpChecks = await soleAuthorChecks("hrbp", [
        "packages/openclinxr/agent-loop/src/role-harness-policy.ts",
      ]);
      expect(hrbpChecks.filter((c) => !c.passed)).toEqual([]);
      const plScopesChecks = await soleAuthorChecks("implementation-planning-lead", [
        "packages/openclinxr/agent-loop/src/role-path-scopes.ts",
      ]);
      expect(plScopesChecks.filter((c) => !c.passed)).toEqual([]);
    });

    it("chief still refused protected registries, license tools and foreign agent indexes", () => {
      const scope = scopeOf("chief-coordinator");
      const refused = assertTouchedWithinWriteRoots(
        [
          "docs/openclinxr/doc-authority-registry-2026-05-27.json",
          "tools/openclinxr/evidence/check-license-policy.ts",
          "agents/coordinator/hrbp/index.json",
          "agents/coordinator/pmo/memory.md",
        ],
        scope,
      );
      expect(refused.ok).toBe(false);
      expect(refused.violations.length).toBe(4);
    });

    it("openclaw-drift-police admits exactly 1 doc-authority-registry literal, nothing broad", () => {
      const scope = scopeOf("openclaw-drift-police");
      // Positive: the HRBP-approved exact literal admitted
      // (doc-authority-registry/append.ts and append.test.ts never existed;
      // the --append flag lives in build-doc-authority-registry.ts above).
      expect(scope.writeRoots).toEqual(
        expect.arrayContaining([
          "tools/agent-factory/build-doc-authority-registry.ts",
        ]),
      );
      const admitted = assertTouchedWithinWriteRoots(
        [
          "tools/agent-factory/build-doc-authority-registry.ts",
        ],
        scope,
      );
      expect(admitted.ok).toBe(true);
      // Forbidden unchanged: apps/packages still refused.
      expect(scope.forbidden).toEqual(expect.arrayContaining(["apps/**", "packages/**"]));
      // Negative: agent siblings, unrelated tools, forbidden apps/packages all refused.
      const refused = assertTouchedWithinWriteRoots(
        [
          "agents/adversarial/clinical-safety-critic/index.json",
          "agents/coordinator/hrbp/index.json",
          "tools/openclinxr/evidence/check-license-policy.ts",
          "tools/agent-factory/other-tool.ts",
          "tools/openclinxr/openclaw/known-red-tests.json",
          "apps/ui-xr/src/static-assets.test.ts",
          "packages/openclinxr/factory-stations/src/index.ts",
        ],
        scope,
      );
      expect(refused.ok).toBe(false);
      expect(refused.violations.sort()).toEqual(
        [
          "agents/adversarial/clinical-safety-critic/index.json",
          "agents/coordinator/hrbp/index.json",
          "tools/openclinxr/evidence/check-license-policy.ts",
          "tools/agent-factory/other-tool.ts",
          "tools/openclinxr/openclaw/known-red-tests.json",
          "apps/ui-xr/src/static-assets.test.ts",
          "packages/openclinxr/factory-stations/src/index.ts",
        ].sort(),
      );
      // No broad widening: tools/** wildcard and parent dir glob must not exist.
      expect(scope.writeRoots).not.toContain("tools/**");
      expect(scope.writeRoots).not.toContain("tools/agent-factory/**");
      expect(scope.writeRoots).not.toContain("apps/**");
      expect(scope.writeRoots).not.toContain("packages/**");
    });
  });

  describe("role-config-ownership (consolidated; standalone file removed to keep testInternalImports at ceiling)", () => {
    const TARGETS = [".github/workflows/ci.yml", "turbo.json", "knip.json"];

    it("architect allows the exact 3 CI config literals", () => {
      const scope = scopeOf("architect");
      for (const t of TARGETS) expect(scope.writeRoots).toContain(t);
      expect(assertTouchedWithinWriteRoots(TARGETS, scope).ok).toBe(true);
    });

    it("architect still refuses neighboring roots and broad globs", () => {
      const scope = scopeOf("architect");
      const refused = assertTouchedWithinWriteRoots(
        [
          ".github/workflows/other.yml",
          ".github/CODEOWNERS",
          "turbo.json.orig",
          "knip.json.bak",
          "vitest.config.ts",
          "tsconfig.json",
          "apps/api/src/index.ts",
          "packages/openclinxr/domain/patient.ts",
        ],
        scope,
      );
      expect(refused.ok).toBe(false);
      expect(refused.violations.length).toBe(8);
    });

    it("admits exact literals only, no wildcard widening", () => {
      const scope = scopeOf("architect");
      for (const broad of [
        ".github/**",
        "*.json",
        "*.yml",
        "**/*.json",
        "turbo.*",
        "knip.*",
        "packages/**",
        "apps/**",
      ])
        expect(scope.writeRoots).not.toContain(broad);
    });

    it("exact 3 are architect-only: every other role still refuses", () => {
      // The 18-role list above is pinned by the "covers all documented active
      // repo roles" test, so enumerating it here keeps the 17-other check exact.
      const others = policies()
        .map((p) => p.roleId)
        .filter((r) => r !== "architect");
      expect(policies().length).toBe(18);
      expect(others.length).toBe(17);
      for (const role of others) {
        const res = assertTouchedWithinWriteRoots(TARGETS, scopeOf(role));
        expect(res.ok).toBe(false);
        expect(res.violations.sort()).toEqual([...TARGETS].sort());
      }
      // Pre-existing broad tools/** owner (license-provenance-specialist) still
      // does not cover these repo-root paths.
      expect(
        assertTouchedWithinWriteRoots(TARGETS, scopeOf("license-provenance-specialist"))
          .ok,
      ).toBe(false);
    });

    it("no sole-author lock covers the 3; path-scope-policy lock stays intact", async () => {
      const checks = await soleAuthorChecks("architect", TARGETS);
      expect(checks.filter((c) => !c.passed)).toEqual([]);
      const plChecks = await soleAuthorChecks("implementation-planning-lead", [
        "packages/openclinxr/agent-loop/src/role-harness-policy.ts",
      ]);
      expect(failingLockIds(plChecks)).toContain("path-scope-policy");
      const scope = scopeOf("architect");
      expect(scope.forbidden).toEqual(
        expect.arrayContaining([
          "apps/**",
          "packages/openclinxr/domain/**",
          "packages/openclinxr/scenario-runtime/**",
        ]),
      );
    });
  });

  describe("harness-owner admission (ph207 HRBP ACCEPT_BOUNDED, prospective exact literal)", () => {
    const TARGET = "tests/openclinxr/helpers/assembled-exam-harness.ts";

    it("implementation-planning-lead admits the exact harness literal", () => {
      const scope = scopeOf("implementation-planning-lead");
      expect(scope.writeRoots).toContain(TARGET);
      expect(assertTouchedWithinWriteRoots([TARGET], scope).ok).toBe(true);
    });

    it("every other role still refuses the harness literal; no tests/** grant", () => {
      const others = policies()
        .map((p) => p.roleId)
        .filter((r) => r !== "implementation-planning-lead");
      expect(policies().length).toBe(18);
      expect(others.length).toBe(17);
      for (const role of others) {
        const res = assertTouchedWithinWriteRoots([TARGET], scopeOf(role));
        expect(res.ok).toBe(false);
        expect(res.violations).toEqual([TARGET]);
      }
      const pl = scopeOf("implementation-planning-lead");
      expect(pl.writeRoots).not.toContain("tests/**");
      // Adjacent helper stays unadmitted.
      expect(pl.writeRoots).not.toContain("tests/openclinxr/helpers/assembled-exam-admin.vite.config.ts");
      expect(
        assertTouchedWithinWriteRoots(
          ["tests/openclinxr/helpers/assembled-exam-admin.vite.config.ts"],
          pl,
        ).ok,
      ).toBe(false);
    });

    it("no sole-author lock covers the harness; path-scope-policy lock stays intact", async () => {
      const checks = await soleAuthorChecks("implementation-planning-lead", [TARGET]);
      expect(checks.filter((c) => !c.passed)).toEqual([]);
      const plChecks = await soleAuthorChecks("implementation-planning-lead", [
        "packages/openclinxr/agent-loop/src/role-harness-policy.ts",
      ]);
      expect(failingLockIds(plChecks)).toContain("path-scope-policy");
    });
  });

  describe("capability-owner admission (ph228 HRBP ACCEPT_BOUNDED, prospective whole-package root)", () => {
    const TARGETS = [
      "packages/openclinxr/capability-gateway/src/index.ts",
      "packages/openclinxr/capability-gateway/src/deterministic-asset-adapter.ts",
    ];

    it("implementation-planning-lead admits the capability-gateway package root", () => {
      const scope = scopeOf("implementation-planning-lead");
      expect(scope.writeRoots).toContain("packages/openclinxr/capability-gateway/**");
      expect(assertTouchedWithinWriteRoots(TARGETS, scope).ok).toBe(true);
    });

    it("every other role still refuses gateway files; no packages/** grant; neighbors refused", async () => {
      const others = policies()
        .map((p) => p.roleId)
        .filter((r) => r !== "implementation-planning-lead");
      expect(policies().length).toBe(18);
      expect(others.length).toBe(17);
      for (const role of others) {
        const res = assertTouchedWithinWriteRoots(TARGETS, scopeOf(role));
        expect(res.ok).toBe(false);
        expect(res.violations.sort()).toEqual([...TARGETS].sort());
      }
      const pl = scopeOf("implementation-planning-lead");
      expect(pl.writeRoots).not.toContain("packages/**");
      // Adjacent unowned packages stay refused by the positive write-root check;
      // the asset-pipeline tool is covered by the forbidden layer (PL owns
      // tools/openclinxr/** but forbids tools/openclinxr/asset-pipeline/**).
      const refused = assertTouchedWithinWriteRoots(
        [
          "packages/openclinxr/data-mongodb/src/index.ts",
          "packages/openclinxr/service-local-compute/src/local.ts",
        ],
        pl,
      );
      expect(refused.ok).toBe(false);
      expect(refused.violations.sort()).toEqual(
        [
          "packages/openclinxr/data-mongodb/src/index.ts",
          "packages/openclinxr/service-local-compute/src/local.ts",
        ].sort(),
      );
      expect(
        pathMatchesAnyGlob("tools/openclinxr/asset-pipeline/generate.ts", pl.forbidden),
      ).toBe(true);
      // Existing exact harness literal still admitted alongside the new root.
      expect(pl.writeRoots).toContain("tests/openclinxr/helpers/assembled-exam-harness.ts");
      expect(
        assertTouchedWithinWriteRoots(
          ["tests/openclinxr/helpers/assembled-exam-harness.ts"],
          pl,
        ).ok,
      ).toBe(true);
      // HRBP sole-author lock unchanged: PL touching role-harness-policy.ts violates.
      const plChecks = await soleAuthorChecks("implementation-planning-lead", [
        "packages/openclinxr/agent-loop/src/role-harness-policy.ts",
      ]);
      expect(failingLockIds(plChecks)).toContain("path-scope-policy");
      expect(plChecks[0]!.detail).toContain("locked by hrbp");
    });
  });

  describe("assembled-spec admission (ph251 HRBP ACCEPT_BOUNDED, prospective exact literal)", () => {
    const TARGET = "tests/openclinxr/assembled-exam-learner-faculty.spec.ts";

    it("implementation-planning-lead admits the exact assembled spec literal", () => {
      const scope = scopeOf("implementation-planning-lead");
      expect(scope.writeRoots).toContain(TARGET);
      expect(assertTouchedWithinWriteRoots([TARGET], scope).ok).toBe(true);
    });

    it("every other role still refuses the spec literal; no tests/** grant", () => {
      const others = policies()
        .map((p) => p.roleId)
        .filter((r) => r !== "implementation-planning-lead");
      expect(policies().length).toBe(18);
      expect(others.length).toBe(17);
      for (const role of others) {
        const res = assertTouchedWithinWriteRoots([TARGET], scopeOf(role));
        expect(res.ok).toBe(false);
        expect(res.violations).toEqual([TARGET]);
      }
      const pl = scopeOf("implementation-planning-lead");
      expect(pl.writeRoots).not.toContain("tests/**");
      // Adjacent specs stay unadmitted.
      expect(pl.writeRoots).not.toContain("tests/openclinxr/assembled-exam-admin.spec.ts");
      expect(
        assertTouchedWithinWriteRoots(
          ["tests/openclinxr/assembled-exam-admin.spec.ts"],
          pl,
        ).ok,
      ).toBe(false);
    });

    it("no sole-author lock covers the spec; path-scope-policy lock stays intact", async () => {
      const checks = await soleAuthorChecks("implementation-planning-lead", [TARGET]);
      expect(checks.filter((c) => !c.passed)).toEqual([]);
      const plChecks = await soleAuthorChecks("implementation-planning-lead", [
        "packages/openclinxr/agent-loop/src/role-harness-policy.ts",
      ]);
      expect(failingLockIds(plChecks)).toContain("path-scope-policy");
    });
  });
});