/**
 * Worker launch env configuration for grok-repo-agent-spawn.ts (#363) — split from
 * the spawn-prompt builder (freeze reason: "split prompt/flags"). Env managers and
 * the large-task predicate that decides when the worker-env block applies.
 */
/**
 * Env flag managers must export when launching delegated headless/--yolo workers.
 * Project hooks (.grok/hooks/*) NO-OP mutating SessionStart/Stop/PostToolUse coord work when set.
 * Docs: ~/.grok/docs/user-guide/10-hooks.md, 14-headless-mode.md; skill: worker-scoped-session.
 */
export const OPENCLINXR_WORKER_ENV = {
  flag: "OPENCLINXR_WORKER",
  value: "1",
  altSignals: ["GROK_SUBAGENT"] as const,
  exportLine: "export OPENCLINXR_WORKER=1",
  headlessPrefix: "OPENCLINXR_WORKER=1",
  skill: ".agents/skills/worker-scoped-session/SKILL.md",
} as const;

/**
 * Enables `spawn_subagent` in headless `grok -p` sessions.
 * Proven (agentic-eval persona-binding + spawn-reliability): without GROK_SUBAGENTS=1 the
 * spawn tool is absent from the -p tool list (0 tool_calls); with it, multi-level
 * grok→deepseek cost-tiering can fire.
 */
export const GROK_SUBAGENTS_ENV = {
  flag: "GROK_SUBAGENTS",
  value: "1",
  exportLine: "export GROK_SUBAGENTS=1",
  headlessPrefix: "GROK_SUBAGENTS=1",
} as const;



/** Per-job temp root convention — avoids parallel Blender/skin races on fixed /tmp names. */
export const OPENCLINXR_JOB_TMP_CONVENTION = {
  envVar: "OPENCLINXR_JOB_TMP",
  pattern: "${TMPDIR:-/tmp}/openclinxr-job-${USER:-u}-$$-${OPENCLINXR_JOB_ID:-job}",
  filePattern: "$OPENCLINXR_JOB_TMP/<meshId>_<stage>_$$.<ext>",
  forbidExample: "/tmp/openclinxr_skin_albedo_mixed.png",
  skill: ".agents/skills/per-job-temp/SKILL.md",
} as const;

/** Large-task fan-out skill (force parallel cheap workers instead of solo frontier). */
export const LARGE_TASK_ORCHESTRATION_SKILL = ".agents/skills/large-task-orchestration/SKILL.md" as const;

export function looksLikeLargeParallelTask(task?: string): boolean {
  if (!task) return false;
  const t = task.toLowerCase();
  const signals = [
    "large task",
    "parallel",
    "fan-out",
    "fan out",
    "workstream",
    "multi-package",
    "multi package",
    "batch",
    "all meshes",
    "every mesh",
    "blender",
    "across packages",
    "disjoint",
    "n workers",
    "multiple workers",
    "worktrees",
    "decompose",
  ];
  return signals.some((s) => t.includes(s));
}
