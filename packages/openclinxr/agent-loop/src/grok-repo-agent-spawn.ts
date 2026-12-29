/**
 * Grok-harness-only: map repo-defined agents/** roles to native spawn_subagent specs
 * using role-harness-policy model tiers (continuously synced via pnpm agent:harness:sync).
 */

import type { GrokSubagentType } from "./grok-tier-routing.js";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatPathScopeBlock,
  GROK_WORKER_FALLBACK_MODEL,
  GROK_WORKER_MODEL,
  getRepoRoleHarnessPolicy,
  getRolePathScope,
  repoRoleHarnessPolicies,
  resolveHarnessModelSpec,
  type BackgroundAgentPolicyTier,
  type BackgroundAgentReasoningEffort,
  type HarnessKind,
  type RepoRoleHarnessPolicy,
  type RepoWorkflowSkillId,
  type RolePathScope,
} from "./role-harness-policy.js";
import {
  buildParentSpawnChecklist,
  type ParentSpawnChecklist,
} from "./spawn-isolation.js";
import {
  WORKER_OUTPUT_BUDGET_DIRECTIVE,
  WORKER_PLANTED_CONTRACT_DIRECTIVE,
  WORKER_SHARED_TREE_DIRECTIVE,
  WORKER_STATUS_REPORTING_DIRECTIVE,
  WORKER_TONE_DIRECTIVE,
} from "@agent-loop-lib/worker-directives";

export type GrokRepoAgentSpawnSurface = "grok_native_spawn_subagent" | "composer_main_thread";

export type GrokRepoAgentSpawnSpec = {
  schemaVersion: "openclinxr.grok-repo-agent-spawn.v1";
  harness: "grok_only";
  roleId: string;
  roleDir: string;
  group: string;
  policyTier: BackgroundAgentPolicyTier;
  taskType: RepoRoleHarnessPolicy["taskType"];
  model: string;
  reasoningEffort: BackgroundAgentReasoningEffort;
  grokSubagentType: GrokSubagentType | null;
  capabilityMode: "read-only" | "read-write" | null;
  spawnSurface: GrokRepoAgentSpawnSurface;
  /** Worktree isolation for write roles (sandboxMode=workspace-write + read-write capability). Read-only / frontier → none. */
  isolation: "none" | "worktree";
  /** Parent must forward isolation into spawn_subagent when mustPassIsolationToHarness. */
  parentChecklist: ParentSpawnChecklist;
  recommendedSkills: RepoWorkflowSkillId[];
  writeScopeNote: string;
  pathScope: RolePathScope;
  spawnPrompt: string;
  spawnSubagentCall: {
    subagent_type: GrokSubagentType;
    capability_mode: "read-only" | "read-write";
    /** Explicit model — the parent must not inherit grok-4.6 by omitting model. */
    model: string;
    description: string;
    prompt: string;
    /** Worktree isolation: "worktree" for workspace-write writers, "none" otherwise. */
    isolation: "none" | "worktree";
  } | null;
  memoryConsultPaths: {
    charter: string;
    memory: string;
    index: string;
  };
  safeguards: string[];
  /** True when task/role requires vision/multimodal (images, cagematch/UI-XR evidence screenshots, visual reports). Routes to GROK_WORKER_MODEL (muse-spark-1, vision OK). Nemotron is text-only. DeepSeek HOLD. */
  multimodal?: boolean;
};

export type GrokRepoAgentSpawnRegistryReport = {
  schemaVersion: "openclinxr.grok-repo-agent-spawn-registry.v1";
  generatedAt: string;
  harness: "grok_only";
  posture: "aligned" | "degraded" | "blocked";
  roleCount: number;
  policiesCount: number;
  checks: Array<{ checkId: string; passed: boolean; note: string }>;
  agents: GrokRepoAgentSpawnSpec[];
};

export {
  WORKER_OUTPUT_BUDGET_DIRECTIVE,
  WORKER_PLANTED_CONTRACT_DIRECTIVE,
  WORKER_SHARED_TREE_DIRECTIVE,
  WORKER_STATUS_REPORTING_DIRECTIVE,
  WORKER_TONE_DIRECTIVE,
} from "@agent-loop-lib/worker-directives";
export {
  GROK_SUBAGENTS_ENV,
  LARGE_TASK_ORCHESTRATION_SKILL,
  WORKER_HEADLESS_DISPATCH_FLAGS,
  formatWorkerHeadlessDispatchFlags,
  formatWorkerHeadlessEnvPrefix,
  looksLikeLargeParallelTask,
  OPENCLINXR_JOB_TMP_CONVENTION,
  OPENCLINXR_WORKER_ENV,
} from "./worker-launch-config.js";
import {
  GROK_SUBAGENTS_ENV,
  LARGE_TASK_ORCHESTRATION_SKILL,
  looksLikeLargeParallelTask,
  OPENCLINXR_JOB_TMP_CONVENTION,
  OPENCLINXR_WORKER_ENV,
} from "./worker-launch-config.js";

export const GROK_REPO_AGENT_SPAWN_SAFEGUARDS = [
  "Spawn only repo-defined roles from agents/** with charter.md + memory.md + index.json.",
  "Never use Cursor Task for repo-agent consults; use native spawn_subagent with role-mapped subagent_type.",
  "Never spawn bare harness general-purpose/explore/plan for product delivery without a mapped repo role (assertDeliveryRoleMapped); use pnpm grok:agent:spawn-spec --role <roleId>.",
  "Regenerate pointers after policy changes: pnpm agent:harness:sync.",
  "Frontier roles (vp-engineering-delivery) stay on Composer/grok-build — do not spawn as cheap subagents.",
  "After spawn, run pnpm grok:tier:post-slice and pnpm agent:memory:append when the role learns something durable.",
  "Headless/--yolo workers MUST set OPENCLINXR_WORKER=1 so SessionStart docs hygiene and CEO coord hooks NO-OP (workers must not mutate registries/PROJECT_STATUS/docs/_archive).",
  "Headless `grok -p` workers that may spawn children MUST set GROK_SUBAGENTS=1 — without it spawn_subagent is absent from the -p tool list (agentic-eval A/B).",
  "Large tasks: decompose into N disjoint path-scoped workstreams with isolation=worktree, distinct ports, and per-job temp dirs (never shared /tmp basenames).",
];

const skillPaths: Record<RepoWorkflowSkillId, string> = {
  "openclinxr-openclaw": ".agents/skills/openclinxr-openclaw/SKILL.md",
  "anny-asset-pipeline": ".agents/skills/anny-asset-pipeline/SKILL.md",
  "provider-boundary": ".agents/skills/provider-boundary/SKILL.md",
  "turborepo-skill": ".agents/skills/turborepo/SKILL.md",
  "ant-design-cli-skill": ".agents/skills/antd/SKILL.md",
};

export const GROK_REPO_AGENT_CONSULT_DEFAULTS: Record<string, string[]> = {
  orchestration: ["chief-coordinator"],
  drift: ["openclaw-drift-police", "implementation-plan-gap-attacker"],
  planning: ["implementation-planning-lead"],
  xr: ["xr-systems-architect"],
  assets: ["asset-pipeline-lead", "rigging-animation-specialist"],
  clinical: ["pediatrics-physician", "clinical-safety-critic"],
  license: ["license-provenance-specialist"],
  realism: ["visual-realism-adversary", "productivity-skeptic"],
  leadership: ["vp-engineering-delivery"],
  architecture: ["architect"],
  topology: ["architect"],
  docs_warehouse: ["archivist"],
  archive: ["archivist"],
  pmo: ["pmo"],
  temporal: ["pmo"],
  hygiene: ["pmo"],
  cadence: ["pmo", "hrbp"],
  temporal_decision: ["pmo"],
  temporal_review: ["pmo", "openclaw-drift-police"],
  workaround: ["pmo", "openclaw-drift-police"],
};

export function resolveGrokSpawnSurfaceForPolicy(policy: RepoRoleHarnessPolicy): {
  grokSubagentType: GrokSubagentType | null;
  capabilityMode: "read-only" | "read-write" | null;
  spawnSurface: GrokRepoAgentSpawnSurface;
} {
  if (policy.policyTier === "frontier_thinking") {
    return { grokSubagentType: null, capabilityMode: null, spawnSurface: "composer_main_thread" };
  }
  if (policy.policyTier === "fast_bounded") {
    return {
      grokSubagentType: "explore",
      capabilityMode: "read-only",
      spawnSurface: "grok_native_spawn_subagent",
    };
  }
  if (policy.policyTier === "expert_review") {
    return {
      grokSubagentType: "plan",
      capabilityMode: "read-only",
      spawnSurface: "grok_native_spawn_subagent",
    };
  }
  if (policy.sandboxMode === "workspace-write") {
    return {
      grokSubagentType: "general-purpose",
      capabilityMode: "read-write",
      spawnSurface: "grok_native_spawn_subagent",
    };
  }
  return {
    grokSubagentType: "plan",
    capabilityMode: "read-only",
    spawnSurface: "grok_native_spawn_subagent",
  };
}

/** Workspace root anchored at this module, never a machine-local literal:
 * worker worktrees check out the repo at a different path. */
function workspaceRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("workspace root (pnpm-workspace.yaml) not found");
}

export function buildRepoAgentSpawnPrompt(input: {
  roleId: string;
  roleDir: string;
  policy: RepoRoleHarnessPolicy;
  task?: string;
  harness?: HarnessKind;
  multimodal?: boolean;
}): string {
  const harness = input.harness ?? "grok";
  const modelSpec = resolveHarnessModelSpec(input.policy.policyTier, harness);
  const isMultimodal = !!input.multimodal;
  // Multimodal stays on GROK_WORKER_MODEL (muse-spark-1 has vision). Never nemotron (text-only) or DeepSeek (HOLD 402). grok-4.6 is escalate only.
  const effectiveModel = modelSpec.model;
  const isWriter = input.policy.sandboxMode === "workspace-write";
  const largeTask = looksLikeLargeParallelTask(input.task);

  const skillNote =
    input.policy.recommendedSkills.length > 0
      ? `Skills: ${input.policy.recommendedSkills.map((s) => skillPaths[s]).join(", ")}.`
      : "";
  const harnessSkills = [
    skillNote,
    isWriter || largeTask ? `Harness: ${LARGE_TASK_ORCHESTRATION_SKILL}; ${OPENCLINXR_WORKER_ENV.skill}; ${OPENCLINXR_JOB_TMP_CONVENTION.skill}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const multimodalNote = isMultimodal
    ? " MULTIMODAL: stay on muse-spark-1 (vision OK). Never nemotron (text-only) or DeepSeek (HOLD)."
    : "";
  const escalateLadder = isMultimodal
    ? "(muse-spark-1 → grok-4.6 → grok-build)"
    : "(muse-spark-1 → grok-4.6 → grok-build)";
  const compositionPointer =
    isWriter
      ? "COMPOSITION-ROOTS: feature→packages; apps compose/boot only; tools CLI. Residual topology/DI/seedwork → architect. See docs/agent-ops/COMPOSITION-ROOTS.md."
      : "";
  // Headless/--yolo workers: OPENCLINXR_WORKER=1 (hooks NO-OP) + GROK_SUBAGENTS=1 (spawn_subagent in -p).
  // Compact worker-env block: every clause is normative (mandate, NO-OP scope, temp pattern,
  // forbid example, unshared ports). Do not trim into meaninglessness to fit the prompt budget.
  const workerEnvBlock = isWriter
    ? [
        `WORKER ENV: headless/--yolo MUST use ${OPENCLINXR_WORKER_ENV.headlessPrefix} ${GROK_SUBAGENTS_ENV.headlessPrefix} (exposes spawn_subagent in grok -p).`,
        "With OPENCLINXR_WORKER=1, SessionStart hygiene + CEO coord hooks NO-OP; do NOT edit PROJECT_STATUS.md, docs/openclinxr/*registry*, docs/_archive/**, AGENTS.md.",
        `TEMP: export ${OPENCLINXR_JOB_TMP_CONVENTION.envVar}=${OPENCLINXR_JOB_TMP_CONVENTION.pattern}; files: ${OPENCLINXR_JOB_TMP_CONVENTION.filePattern}; FORBID fixed ${OPENCLINXR_JOB_TMP_CONVENTION.forbidExample}.`,
        "PORTS: unique ports per job; never share one fixed port.",
      ].join(" ")
    : "";
  // Fan-out: the worktree/temp/ports mechanics restate WORKER ENV above, so the short branch
  // keeps only the decomposition instruction. Large-task branch keeps its required tokens.
  const fanOutBlock = largeTask || isWriter
    ? largeTask
      ? `LARGE-TASK FAN-OUT (required): N≥2 disjoint file-scoped workstreams, each worktree-isolated with unique ${OPENCLINXR_JOB_TMP_CONVENTION.envVar} + distinct ports; prefer muse-spark-1 workers over solo frontier. See ${LARGE_TASK_ORCHESTRATION_SKILL}.`
      : `Multi-file tasks: self-decompose into disjoint workstreams.`
    : "";
  return [
    WORKER_TONE_DIRECTIVE,
    WORKER_OUTPUT_BUDGET_DIRECTIVE,
    WORKER_STATUS_REPORTING_DIRECTIVE,
    WORKER_PLANTED_CONTRACT_DIRECTIVE,
    `Role \`${input.roleId}\` @ ${workspaceRoot()} (OpenClaw file-backed, not external runtime).`,
    `Rehydrate: pathScope+${input.roleDir}/charter.md+memory.md+PROJECT_STATUS header; full AGENTS.md/LEX only if UNABLE.`,
    "MANDATE_VISIBILITY: agents/rules/MANDATE_VISIBILITY.md + LEX.",
    compositionPointer,
    `Tier: ${input.policy.policyTier}; model: ${effectiveModel}${multimodalNote ? " (multimodal)" : ""}; task: ${input.policy.taskType}.`,
    input.policy.writeScopeNote,
    harnessSkills,
    workerEnvBlock,
    fanOutBlock,
    formatPathScopeBlock(input.policy.pathScope),
    `ESCALATION: emit "UNABLE:" + reason + recommended helper ${escalateLadder}. Coordinator spawns via spawn-spec.`,
    input.task ?? "Findings, blockers, next slice, file paths. Q1/Q4/Q5.",
    input.policy.sandboxMode === "read-only"
      ? "Read-only unless assigned non-overlapping write scope."
      : "Bounded write only; no coordination files unless slice owns them. Parent/CEO owns PROJECT_STATUS + registries + post-slice.",
    "RESUME_FROM: short delta only; update handoff (status/evidence/touched/blockers/recommended_next).",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Roles whose default job is looking at pixels (goal-verification skeptics inherit
 * parent CHANGED_FILES PNGs). Stay on GROK_WORKER_MODEL (muse-spark-1, vision OK)
 * even with an empty task string — measured 2026-09-01: text-only DeepSeek flash
 * 400 "This model does not support image". DeepSeek HOLD 2026-09-10. Never nemotron.
 */
export const VISION_INFER_ROLE_IDS: ReadonlySet<string> = new Set([
  "visual-realism-adversary",
  "productivity-skeptic",
  "imagine-trellis",
  "implementation-plan-gap-attacker",
]);

/** @deprecated DeepSeek HOLD 2026-09-10. Vision stays on GROK_WORKER_MODEL. */
export const DEEPSEEK_FLASH_VISION_MODEL = GROK_WORKER_MODEL;

export function requiresMultimodalReasoning(roleId: string, task?: string, files?: readonly string[]): boolean {
  if (VISION_INFER_ROLE_IDS.has(roleId)) {
    return true;
  }
  const text = `${roleId} ${task || ""} ${(files ?? []).join(" ")}`.toLowerCase();
  const visualIndicators = [
    "image", "png", "jpg", "jpeg", "screenshot", "capture", "visual evidence", "vision", "multimodal",
    "cagematch", "model-vetting", "front.png", "three_quarter", "body_motion",
    "sleeve_deform", "garmentgeometry", "garmentdeform", "ui-xr.*(capture|evidence|png|visual)",
    "body_motion_probe", "inspection.*(png|image|visual)", "cagematch report", "rigging report.*visual",
    "model vetting.*(png|image|visual)", "screenshots", "webm", "visuals in",
    "imagine", "trellis", "glb-grade", "escape-hatch",
  ];
  return visualIndicators.some((ind) => new RegExp(ind).test(text));
}

export function buildGrokRepoAgentSpawnSpec(input: {
  roleId: string;
  roleDir: string;
  group: string;
  task?: string;
  policy?: RepoRoleHarnessPolicy;
}): GrokRepoAgentSpawnSpec {
  const policy =
    input.policy ??
    getRepoRoleHarnessPolicy(input.roleId) ??
    ({
      roleId: input.roleId,
      policyTier: "fast_bounded",
      taskType: "bounded_scout",
      sandboxMode: "read-only",
      recommendedSkills: ["openclinxr-openclaw"],
      moonbridgeAssistOnCodex: true,
      writeScopeNote: "Read-only repo-agent consultation unless explicitly assigned a non-overlapping write scope.",
      pathScope: getRolePathScope(input.roleId),
    } satisfies RepoRoleHarnessPolicy);

  const isMultimodal = requiresMultimodalReasoning(input.roleId, input.task);

  let modelSpec = resolveHarnessModelSpec(policy.policyTier, "grok");
  if (isMultimodal && modelSpec.model === GROK_WORKER_FALLBACK_MODEL) {
    // Nemotron is text-only. Vision roles must stay on Muse even if a caller tried the fallback.
    modelSpec = { model: GROK_WORKER_MODEL, reasoningEffort: "high" };
  }

  const surface = resolveGrokSpawnSurfaceForPolicy(policy);
  const spawnPrompt = buildRepoAgentSpawnPrompt({
    roleId: input.roleId,
    roleDir: input.roleDir,
    policy,
    ...(input.task !== undefined ? { task: input.task } : {}),
    multimodal: isMultimodal,
  });

  // Worktree isolation for writers: workspace-write + read-write capability + grok_native_spawn
  const isolation: "none" | "worktree" =
    policy.sandboxMode === "workspace-write" &&
    surface.capabilityMode === "read-write" &&
    surface.spawnSurface === "grok_native_spawn_subagent"
      ? "worktree"
      : "none";

  const parentChecklist = buildParentSpawnChecklist({
    isolation,
    pathScope: policy.pathScope,
    capabilityMode: surface.capabilityMode,
    sandboxMode: policy.sandboxMode,
  });

  const spawnSubagentCall =
    surface.grokSubagentType && surface.capabilityMode
      ? {
          subagent_type: surface.grokSubagentType,
          capability_mode: surface.capabilityMode,
          model: modelSpec.model,
          description: `${input.roleId} (${policy.policyTier}${isMultimodal ? ", multimodal" : ""})`,
          prompt: spawnPrompt,
          isolation,
        }
      : null;

  return {
    schemaVersion: "openclinxr.grok-repo-agent-spawn.v1",
    harness: "grok_only",
    roleId: input.roleId,
    roleDir: input.roleDir,
    group: input.group,
    policyTier: policy.policyTier,
    taskType: policy.taskType,
    model: modelSpec.model,
    reasoningEffort: modelSpec.reasoningEffort,
    grokSubagentType: surface.grokSubagentType,
    capabilityMode: surface.capabilityMode,
    spawnSurface: surface.spawnSurface,
    recommendedSkills: policy.recommendedSkills,
    writeScopeNote: policy.writeScopeNote,
    pathScope: policy.pathScope,
    spawnPrompt,
    isolation,
    parentChecklist,
    spawnSubagentCall,
    memoryConsultPaths: {
      charter: `${input.roleDir}/charter.md`,
      memory: `${input.roleDir}/memory.md`,
      index: `${input.roleDir}/index.json`,
    },
    safeguards: GROK_REPO_AGENT_SPAWN_SAFEGUARDS,
    multimodal: isMultimodal,
  };
}

export function recommendRepoAgentsForConsult(consultKind: keyof typeof GROK_REPO_AGENT_CONSULT_DEFAULTS): string[] {
  return GROK_REPO_AGENT_CONSULT_DEFAULTS[consultKind] ?? ["chief-coordinator"];
}

export function buildGrokRepoAgentSpawnRegistry(input: {
  roles: Array<{ roleId: string; roleDir: string; group: string }>;
  generatedAt?: string;
}): GrokRepoAgentSpawnRegistryReport {
  const agents = input.roles.map((role) => buildGrokRepoAgentSpawnSpec(role));
  const policyIds = new Set(repoRoleHarnessPolicies.map((p) => p.roleId));
  const roleIds = new Set(input.roles.map((r) => r.roleId));
  const missingPolicy = input.roles.filter((r) => !policyIds.has(r.roleId)).map((r) => r.roleId);
  const orphanPolicies = repoRoleHarnessPolicies.filter((p) => !roleIds.has(p.roleId)).map((p) => p.roleId);
  const frontierOnSubagent = agents.filter(
    (a) => a.policyTier === "frontier_thinking" && a.spawnSubagentCall !== null,
  );

  const checks = [
    {
      checkId: "all_roles_have_policy",
      passed: missingPolicy.length === 0,
      note: missingPolicy.length === 0 ? "ok" : `Missing policy: ${missingPolicy.join(", ")}`,
    },
    {
      checkId: "all_policies_have_role_dir",
      passed: orphanPolicies.length === 0,
      note: orphanPolicies.length === 0 ? "ok" : `Orphan policies: ${orphanPolicies.join(", ")}`,
    },
    {
      checkId: "frontier_not_spawned_cheap",
      passed: frontierOnSubagent.length === 0,
      note: frontierOnSubagent.length === 0 ? "ok" : `Frontier roles incorrectly spawnable: ${frontierOnSubagent.map((a) => a.roleId).join(", ")}`,
    },
    {
      checkId: "scouts_use_appropriate_model",
      passed: agents
        .filter((a) => a.policyTier === "fast_bounded")
        .every((a) => a.grokSubagentType === "explore" && a.model === GROK_WORKER_MODEL),
      note: "fast_bounded must use explore + muse-spark-1 (DeepSeek HOLD; nemotron is text-only fallback, never the vision default)",
    },
    {
      checkId: "multimodal_uses_deepseek_vision",
      passed: agents
        .filter((a) => a.multimodal)
        .every((a) => a.model === GROK_WORKER_MODEL),
      note: "Multimodal-reasoning must resolve to muse-spark-1 (vision OK). Never nemotron (text-only) or DeepSeek (HOLD 402). grok-4.6 is escalate only.",
    },
  ];

  const failed = checks.filter((c) => !c.passed);
  const posture: GrokRepoAgentSpawnRegistryReport["posture"] =
    failed.some((c) => c.checkId === "all_roles_have_policy" || c.checkId === "frontier_not_spawned_cheap")
      ? "blocked"
      : failed.length > 0
        ? "degraded"
        : "aligned";

  return {
    schemaVersion: "openclinxr.grok-repo-agent-spawn-registry.v1",
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    harness: "grok_only",
    posture,
    roleCount: agents.length,
    policiesCount: repoRoleHarnessPolicies.length,
    checks,
    agents,
  };
}

export function formatGrokRepoAgentSpawnBrief(spec: GrokRepoAgentSpawnSpec): string {
  const call = spec.spawnSubagentCall;
  if (!call) {
    return `${spec.roleId}: Composer/grok-build only (${spec.model}) — ${spec.writeScopeNote}`;
  }
  const iso = call.isolation === "worktree" ? " isolation=worktree" : "";
  const checklist =
    spec.parentChecklist.mustPassIsolationToHarness
      ? " parentChecklist.mustPassIsolationToHarness=true"
      : "";
  const worker =
    call.capability_mode === "read-write"
      ? ` headlessEnv=${OPENCLINXR_WORKER_ENV.headlessPrefix} ${GROK_SUBAGENTS_ENV.headlessPrefix}`
      : "";
  return `${spec.roleId}: spawn_subagent ${call.subagent_type} (${call.capability_mode})${iso}${checklist}${worker} model=${spec.model} — ${spec.policyTier}`;
}
