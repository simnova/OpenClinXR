import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DONE_WHEN_RULE_VOCABULARY,
  evaluateDoneWhenRule,
  isKnownDoneWhenRule,
} from "@openclinxr/agent-loop/done-when-rules";
import {
  buildTeamSpawnReport,
  materializeBriefFromTemplate,
  sliceHandoffPath,
  verifySliceBrief,
  type SliceBrief,
  type SliceHandoff,
  type SliceTeamTemplate,
} from "@openclinxr/agent-loop/slice-team";

const fixtureRoot = path.join(process.cwd(), ".test-fixtures-slice-team");

const template: SliceTeamTemplate = {
  schemaVersion: "openclinxr.slice-team-template.v1",
  id: "real-garment-v1",
  description: "test template",
  goal: "Visible real garment sleeves",
  q_gate: "Q1+Q5",
  autonomy: "execute without human approval",
  roles: {
    "asset-pipeline-lead": {
      paths: ["tools/openclinxr/factory/**/automate_blender.py"],
      mode: "write",
      phase: "execute",
    },
    "xr-systems-architect": {
      paths: ["packages/openclinxr/arena/**"],
      mode: "write",
      phase: "execute",
    },
    "productivity-skeptic": {
      paths: ["**"],
      mode: "read-only",
      phase: "scout",
    },
  },
  done_when: [
    "exists:.test-fixtures-slice-team/evidence/front.png",
    "handoff:asset-pipeline-lead:done",
    "handoff:xr-systems-architect:done",
  ],
  phases: [
    { id: "scout", parallel: true, roleIds: ["productivity-skeptic"] },
    {
      id: "execute",
      parallel: true,
      roleIds: ["asset-pipeline-lead", "xr-systems-architect"],
    },
    { id: "integrate", parallel: false, roleIds: [] },
  ],
};

function spawnReportRole(roleId: string, paths: string[]) {
  const brief = materializeBriefFromTemplate(template, "test-slice");
  brief.roles = { ...brief.roles, [roleId]: { ...brief.roles[roleId]!, paths } };
  const report = buildTeamSpawnReport({
    repoRoot: "/repo",
    brief,
    template,
    phase: "execute",
    roleDirs: { [roleId]: `agents/core/${roleId}` },
  });
  return report.roles.find((r) => r.roleId === roleId)!;
}

async function verifyChecks(
  handoffs: Record<string, SliceHandoff | null>,
  prefix: string,
) {
  const brief: SliceBrief = { ...materializeBriefFromTemplate(template, "test-slice"), done_when: [] };
  const report = await verifySliceBrief({ repoRoot: process.cwd(), brief, handoffs });
  return report.checks.filter((c) => c.rule.startsWith(prefix));
}

describe("slice-team", () => {
  beforeEach(async () => {
    await mkdir(path.join(fixtureRoot, "evidence"), { recursive: true });
  });

  afterEach(async () => {
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  it("materializes brief from template", () => {
    const brief = materializeBriefFromTemplate(template, "test-slice");
    expect(brief.id).toBe("test-slice");
    expect(brief.templateId).toBe("real-garment-v1");
    expect(brief.roles["asset-pipeline-lead"]?.mode).toBe("write");
  });

  it("builds slim spawn prompt with handoff path", () => {
    const role = spawnReportRole("asset-pipeline-lead", template.roles["asset-pipeline-lead"]!.paths);
    expect(role.spawnPrompt).toContain("test-slice");
    expect(role.spawnPrompt).toContain(sliceHandoffPath("test-slice", "asset-pipeline-lead"));
    expect(role.spawnPrompt).not.toContain("PROJECT_COORDINATION_INDEX");
    expect(role.spawnPrompt).toContain("Do not edit PROJECT_STATUS.md");
  });

  it("spawn prompt includes PATH SCOPE for known role", () => {
    const role = spawnReportRole("xr-systems-architect", template.roles["xr-systems-architect"]!.paths);
    expect(role.spawnPrompt).toContain("PATH SCOPE");
    expect(role.spawnPrompt).toContain("Write roots");
    expect(role.spawnPrompt).toContain("ISOLATION: parent MUST spawn with isolation=worktree");
    expect(role.spawnPrompt).toContain("Preferred CLI:");
  });

  it("spawn report strips out-of-scope paths for xr-systems-architect", () => {
    const role = spawnReportRole("xr-systems-architect", [
      "packages/openclinxr/arena/**",
      "apps/api/**",
      "apps/ui-xr/**",
    ]);
    expect(role.paths).toContain("packages/openclinxr/arena/**");
    expect(role.paths).toContain("apps/ui-xr/**");
    expect(role.paths).not.toContain("apps/api/**");
    expect(role.pathWarnings?.some((w) => w.includes("apps/api/**"))).toBe(true);
  });

  it("spawn report defaults to writeRoots when all paths stripped", () => {
    const role = spawnReportRole("xr-systems-architect", ["apps/api/**", "packages/data-mongodb/**"]);
    expect(role.paths.length).toBeGreaterThan(0);
    expect(role.paths.every((p) => !p.includes("apps/api"))).toBe(true);
    expect(role.pathWarnings?.some((w) => w.includes("defaulted to writeRoots"))).toBe(true);
  });

  it("spawn report keeps .openclinxr/slices/** paths", () => {
    const role = spawnReportRole("xr-systems-architect", [
      ".openclinxr/slices/foo/handoffs/xr-systems-architect.json",
      "apps/api/**",
    ]);
    expect(role.paths).toContain(".openclinxr/slices/foo/handoffs/xr-systems-architect.json");
    expect(role.paths).not.toContain("apps/api/**");
  });

  it("builds parallel execute phase spawn report", () => {
    const brief = materializeBriefFromTemplate(template, "test-slice");
    const report = buildTeamSpawnReport({
      repoRoot: "/Volumes/files/src/openclinxr",
      brief,
      template,
      phase: "execute",
      roleDirs: {
        "asset-pipeline-lead": "agents/core/asset-pipeline-lead",
        "xr-systems-architect": "agents/core/xr-systems-architect",
      },
    });
    expect(report.parallel).toBe(true);
    expect(report.roles).toHaveLength(2);
  });

  it("buildTeamSpawnReport sets isolation worktree for write roles with workspace-write policy", () => {
    const brief = materializeBriefFromTemplate(template, "test-slice");
    const report = buildTeamSpawnReport({
      repoRoot: "/Volumes/files/src/openclinxr",
      brief,
      template,
      phase: "execute",
      roleDirs: {
        "asset-pipeline-lead": "agents/core/asset-pipeline-lead",
        "xr-systems-architect": "agents/core/xr-systems-architect",
      },
    });
    const xr = report.roles.find((r) => r.roleId === "xr-systems-architect");
    const asset = report.roles.find((r) => r.roleId === "asset-pipeline-lead");
    expect(xr?.isolation).toBe("worktree");
    expect(asset?.isolation).toBe("worktree");
    expect(xr?.pathScopeWriteRoots?.length).toBeGreaterThan(0);
    expect(xr?.spawnPrompt).toContain("PATH SCOPE");
    // asset-pipeline assignment path tools/openclinxr/factory/** is outside writeRoots → warning + default
    expect(asset?.pathWarnings?.length).toBeGreaterThan(0);
    // Wave A: parentChecklist on team-spawn roles
    expect(xr?.parentChecklist?.mustPassIsolationToHarness).toBe(true);
    expect(asset?.parentChecklist?.mustPassIsolationToHarness).toBe(true);
    expect(xr?.parentChecklist?.isolation).toBe("worktree");
  });

  it("buildTeamSpawnReport sets isolation none for read-only scout roles", () => {
    const brief = materializeBriefFromTemplate(template, "test-slice");
    const report = buildTeamSpawnReport({
      repoRoot: "/Volumes/files/src/openclinxr",
      brief,
      template,
      phase: "scout",
      roleDirs: {
        "productivity-skeptic": "agents/adversarial/productivity-skeptic",
      },
    });
    expect(report.roles).toHaveLength(1);
    expect(report.roles[0]?.isolation).toBe("none");
    expect(report.roles[0]?.parentChecklist?.mustPassIsolationToHarness).toBe(false);
  });

  it("verifies done_when rules", async () => {
    const brief: SliceBrief = materializeBriefFromTemplate(template, "test-slice");
    await writeFile(path.join(fixtureRoot, "evidence", "front.png"), "png-bytes");

    const handoffs: Record<string, SliceHandoff | null> = {
      "asset-pipeline-lead": {
        schemaVersion: "openclinxr.slice-handoff.v1",
        role: "asset-pipeline-lead",
        sliceId: "test-slice",
        status: "done",
        touched: ["tools/openclinxr/asset-pipeline/automate_blender.py:1050"],
        evidence: [],
        blockers: [],
        recommended_next: null,
        updatedAt: new Date().toISOString(),
      },
      "xr-systems-architect": {
        schemaVersion: "openclinxr.slice-handoff.v1",
        role: "xr-systems-architect",
        sliceId: "test-slice",
        status: "done",
        touched: ["packages/openclinxr/arena/runtime.ts"],
        evidence: [],
        blockers: [],
        recommended_next: null,
        updatedAt: new Date().toISOString(),
      },
    };

    const report = await verifySliceBrief({
      repoRoot: process.cwd(),
      brief,
      handoffs,
    });
    expect(report.ok).toBe(true);
    expect(report.checks.every((c) => c.passed)).toBe(true);
  });

  it("audits path-scope: handoff touched inside writeRoots passes", async () => {
    const handoffs: Record<string, SliceHandoff | null> = {
      "asset-pipeline-lead": {
        schemaVersion: "openclinxr.slice-handoff.v1",
        role: "asset-pipeline-lead",
        sliceId: "test-slice",
        status: "done",
        touched: ["tools/openclinxr/asset-pipeline/generate.py"],
        evidence: [],
        blockers: [],
        recommended_next: null,
        updatedAt: new Date().toISOString(),
      },
      "xr-systems-architect": {
        schemaVersion: "openclinxr.slice-handoff.v1",
        role: "xr-systems-architect",
        sliceId: "test-slice",
        status: "done",
        touched: ["packages/openclinxr/arena/runtime.ts"],
        evidence: [],
        blockers: [],
        recommended_next: null,
        updatedAt: new Date().toISOString(),
      },
    };
    const checks = await verifyChecks(handoffs, "path-scope:");
    expect(checks.length).toBeGreaterThanOrEqual(1);
    expect(checks.every((c) => c.passed)).toBe(true);
    for (const c of checks) {
      expect(c.rule).toMatch(/^path-scope:/);
    }
  });

  it("audits path-scope: handoff touched outside writeRoots fails", async () => {
    const handoffs: Record<string, SliceHandoff | null> = {
      "xr-systems-architect": {
        schemaVersion: "openclinxr.slice-handoff.v1",
        role: "xr-systems-architect",
        sliceId: "test-slice",
        status: "done",
        touched: ["apps/api/src/index.ts"],
        evidence: [],
        blockers: [],
        recommended_next: null,
        updatedAt: new Date().toISOString(),
      },
    };
    const checks = await verifyChecks(handoffs, "path-scope:");
    expect(checks.length).toBeGreaterThanOrEqual(1);
    const pathScopeCheck = checks.find((c) => c.rule === "path-scope:xr-systems-architect");
    expect(pathScopeCheck).toBeDefined();
    expect(pathScopeCheck!.passed).toBe(false);
    expect(pathScopeCheck!.detail).toContain("violations");
  });

  it("audits path-scope: empty touched skips", async () => {
    const handoffs: Record<string, SliceHandoff | null> = {
      "productivity-skeptic": {
        schemaVersion: "openclinxr.slice-handoff.v1",
        role: "productivity-skeptic",
        sliceId: "test-slice",
        status: "done",
        touched: [],
        evidence: [],
        blockers: [],
        recommended_next: null,
        updatedAt: new Date().toISOString(),
      },
    };
    const checks = await verifyChecks(handoffs, "path-scope:");
    expect(checks).toEqual([]);
  });

  it("audits path-scope: unknown role without policy skips", async () => {
    const handoffs: Record<string, SliceHandoff | null> = {
      "unknown-role": {
        schemaVersion: "openclinxr.slice-handoff.v1",
        role: "unknown-role",
        sliceId: "test-slice",
        status: "done",
        touched: ["some/file.ts"],
        evidence: [],
        blockers: [],
        recommended_next: null,
        updatedAt: new Date().toISOString(),
      },
    };
    const checks = await verifyChecks(handoffs, "path-scope:");
    expect(checks).toEqual([]);
  });

  it("verifySliceBrief includes path-scope checks and fails on violations", async () => {
    const brief: SliceBrief = materializeBriefFromTemplate(template, "test-slice");
    const handoffs: Record<string, SliceHandoff | null> = {
      "xr-systems-architect": {
        schemaVersion: "openclinxr.slice-handoff.v1",
        role: "xr-systems-architect",
        sliceId: "test-slice",
        status: "done",
        touched: ["apps/api/src/routes.ts"],
        evidence: [],
        blockers: [],
        recommended_next: null,
        updatedAt: new Date().toISOString(),
      },
    };
    const report = await verifySliceBrief({
      repoRoot: process.cwd(),
      brief,
      handoffs,
    });
    const pathScopeChecks = report.checks.filter((c) => c.rule.startsWith("path-scope:"));
    expect(pathScopeChecks.length).toBeGreaterThan(0);
    // xr-systems-architect touched apps/api/** which is forbidden → path-scope fails
    expect(report.ok).toBe(false);
  });

  it("strips line suffix from touched paths for glob matching", async () => {
    const handoffs: Record<string, SliceHandoff | null> = {
      "asset-pipeline-lead": {
        schemaVersion: "openclinxr.slice-handoff.v1",
        role: "asset-pipeline-lead",
        sliceId: "test-slice",
        status: "done",
        touched: ["tools/openclinxr/asset-pipeline/generate.py:42"],
        evidence: [],
        blockers: [],
        recommended_next: null,
        updatedAt: new Date().toISOString(),
      },
    };
    const checks = await verifyChecks(handoffs, "path-scope:");
    expect(checks.length).toBeGreaterThanOrEqual(1);
    expect(checks.every((c) => c.passed)).toBe(true);
  });

  describe("sole-author locks", () => {
    it("verify passes sole-author when no violations", async () => {
      const handoffs: Record<string, SliceHandoff | null> = {
        "asset-pipeline-lead": {
          schemaVersion: "openclinxr.slice-handoff.v1",
          role: "asset-pipeline-lead",
          sliceId: "test-slice",
          status: "done",
          touched: ["tools/openclinxr/asset-pipeline/generate.py"],
          evidence: [],
          blockers: [],
          recommended_next: null,
          updatedAt: new Date().toISOString(),
        },
      };
      const checks = await verifyChecks(handoffs, "sole-author:");
      expect(checks.length).toBeGreaterThanOrEqual(1);
      expect(checks.every((c) => c.passed)).toBe(true);
    });

    it("verify fails sole-author when role touches locked path", async () => {
      const handoffs: Record<string, SliceHandoff | null> = {
        "asset-pipeline-lead": {
          schemaVersion: "openclinxr.slice-handoff.v1",
          role: "asset-pipeline-lead",
          sliceId: "test-slice",
          status: "done",
          touched: ["docs/agent-ops/roster-review.md"],
          evidence: [],
          blockers: [],
          recommended_next: null,
          updatedAt: new Date().toISOString(),
        },
      };
      const checks = await verifyChecks(handoffs, "sole-author:");
      const violations = checks.filter((c) => c.rule.startsWith("sole-author:agent-roster"));
      expect(violations.length).toBeGreaterThanOrEqual(1);
      expect(violations.every((c) => !c.passed)).toBe(true);
      expect(violations[0]!.detail).toContain("locked by hrbp");
    });

    it("verify passes sole-author when hrbp touches its own locked path", async () => {
      const handoffs: Record<string, SliceHandoff | null> = {
        hrbp: {
          schemaVersion: "openclinxr.slice-handoff.v1",
          role: "hrbp",
          sliceId: "test-slice",
          status: "done",
          touched: ["docs/agent-ops/roster-review.md"],
          evidence: [],
          blockers: [],
          recommended_next: null,
          updatedAt: new Date().toISOString(),
        },
      };
      const checks = await verifyChecks(handoffs, "sole-author:");
      expect(checks.every((c) => c.passed)).toBe(true);
    });

    it("verifySliceBrief includes sole-author checks and fails on violation", async () => {
      const brief: SliceBrief = materializeBriefFromTemplate(template, "test-slice");
      const handoffs: Record<string, SliceHandoff | null> = {
        "xr-systems-architect": {
          schemaVersion: "openclinxr.slice-handoff.v1",
          role: "xr-systems-architect",
          sliceId: "test-slice",
          status: "done",
          touched: ["docs/openclinxr/blueprint-factory-drift-guardrails-2026-05-27.md"],
          evidence: [],
          blockers: [],
          recommended_next: null,
          updatedAt: new Date().toISOString(),
        },
      };
      const report = await verifySliceBrief({
        repoRoot: process.cwd(),
        brief,
        handoffs,
      });
      const soleAuthorChecks = report.checks.filter((c) =>
        c.rule.startsWith("sole-author:"),
      );
      expect(soleAuthorChecks.length).toBeGreaterThan(0);
      // At least one sole-author violation should fail
      const failing = soleAuthorChecks.filter((c) => !c.passed);
      expect(failing.length).toBeGreaterThan(0);
      expect(report.ok).toBe(false);
    });
  });
});
describe("done_when run: and changed: — the proofs a green gate cannot give you", () => {
  // Layer-3: run: is argv-only allowlisted (pnpm|node|tsx|git) — shell builtins true/false no longer execute.
  it("run: passes when the command exits zero", async () => {
    const check = await evaluateDoneWhenRule(
      process.cwd(),
      'run:node -e "process.exit(0)"',
      "slice-x",
      {},
    );
    expect(check.passed).toBe(true);
  });

  it("run: FAILS closed when the command exits non-zero", async () => {
    // This is the case that was missing: a worker claimed a concurrency proof it never produced.
    // Its report and a green gate both said success; only executing the check catches it.
    const check = await evaluateDoneWhenRule(
      process.cwd(),
      'run:node -e "process.exit(1)"',
      "slice-x",
      {},
    );
    expect(check.passed).toBe(false);
    expect(check.detail).toMatch(/failed/);
  });

  it("run: FAILS closed on an unrunnable command rather than passing it over", async () => {
    const check = await evaluateDoneWhenRule(process.cwd(), "run:definitely-not-a-command-xyz", "slice-x", {});
    expect(check.passed).toBe(false);
  });

  it("run: rejects an empty command instead of treating it as satisfied", async () => {
    const check = await evaluateDoneWhenRule(process.cwd(), "run:", "slice-x", {});
    expect(check.passed).toBe(false);
    expect(check.detail).toMatch(/invalid/);
  });

  it("changed: fails for a file that exists but was NOT produced by this slice", async () => {
    // `exists:` passes here, which is exactly the hole — a worker satisfies it by doing nothing.
    // Layer-3 baseline schema is openclinxr.slice-baseline.v1 (flat hash maps no longer accepted).
    const sliceId = `slice-changed-${process.pid}`;
    const dir = path.join(process.cwd(), ".openclinxr", "slices", sliceId);
    mkdirSync(dir, { recursive: true });
    const target = "package.json";
    const rule = `changed:${target}`;
    const hash = createHash("sha256").update(readFileSync(path.join(process.cwd(), target))).digest("hex");
    writeFileSync(
      path.join(dir, "baseline-hashes.json"),
      JSON.stringify({
        schemaVersion: "openclinxr.slice-baseline.v1",
        sliceId,
        recordedAt: new Date().toISOString(),
        treeRoot: process.cwd(),
        targets: [rule],
        files: { [target]: hash },
      }),
    );
    try {
      const check = await evaluateDoneWhenRule(process.cwd(), rule, sliceId, {});
      expect(check.passed).toBe(false);
      expect(check.detail).toMatch(/unchanged since slice baseline/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("changed: passes when content differs from the recorded baseline", async () => {
    const sliceId = `slice-changed2-${process.pid}`;
    const dir = path.join(process.cwd(), ".openclinxr", "slices", sliceId);
    mkdirSync(dir, { recursive: true });
    const rule = "changed:package.json";
    writeFileSync(
      path.join(dir, "baseline-hashes.json"),
      JSON.stringify({
        schemaVersion: "openclinxr.slice-baseline.v1",
        sliceId,
        recordedAt: new Date().toISOString(),
        treeRoot: process.cwd(),
        targets: [rule],
        files: { "package.json": "stale-hash" },
      }),
    );
    try {
      const check = await evaluateDoneWhenRule(process.cwd(), rule, sliceId, {});
      expect(check.passed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("rule vocabulary binds to the evaluator (A ↔ B)", () => {
  // The vocabulary constant is only a source of truth if the EVALUATOR agrees with it. Nothing
  // structurally forces that: evaluateDoneWhenRule dispatches on its own if/startsWith chain, so a
  // seventh rule kind added there would leave the constant — and every consumer validating against
  // it — silently stale. That is the same drift that made assertProofShape reject a valid rule.
  const sample: Record<string, string> = {
    "exists:": "exists:package.json",
    "min-bytes:": "min-bytes:package.json:1",
    "run:": "run:true",
    "changed:": "changed:package.json",
    "measured-before:": "measured-before:package.json:package.json",
    "live:": "live:package.json",
    "handoff:": "handoff:some-role:done",
    "skeptic:": "skeptic:visible",
    "handoffs:all-done": "handoffs:all-done",
  };

  it("evaluates every rule kind the vocabulary advertises", async () => {
    for (const kind of [...DONE_WHEN_RULE_VOCABULARY.prefixes, ...DONE_WHEN_RULE_VOCABULARY.exact]) {
      const rule = sample[kind];
      expect(rule, `no sample rule for advertised kind "${kind}" — add one`).toBeDefined();
      const check = await evaluateDoneWhenRule(process.cwd(), rule!, "vocab-slice", {});
      expect(check.detail, `vocabulary advertises "${kind}" but the evaluator does not handle it`)
        .not.toMatch(/unsupported rule/);
    }
  });

  it("reports a rule OUTSIDE the vocabulary as unsupported", async () => {
    const check = await evaluateDoneWhenRule(process.cwd(), "invented:nonsense", "vocab-slice", {});
    expect(check.detail).toMatch(/unsupported rule/);
    expect(isKnownDoneWhenRule("invented:nonsense")).toBe(false);
  });
});
