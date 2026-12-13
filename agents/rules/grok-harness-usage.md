---
title: Grok Harness Configuration and Composer Orchestration
authority: agent-methodology
scope: project-wide
last-updated: 2026-06-06
relates-to: .grok/config.toml, agents/rules/subagent-protocol.md, agents/rules/agent-consult.md, packages/openclinxr/agent-loop/src/role-harness-policy.ts
---

# Grok Harness Configuration and .grok/ Setup for AgenticEx

## Overview

This project uses a `.grok/` directory for harness-specific config to amp up the agentic experience (AgenticEx) while maintaining standardization across tools (Grok, Claude, Cursor, custom agents).

## Composer as orchestration entrypoint

The **primary Grok session (Composer / `grok-composer-*`)** is the OpenClaw orchestration entrypoint for this repo.

| Layer | Responsibility |
| --- | --- |
| **Composer (main thread)** | Rehydrate snapshots, acquire lease, select next slice, integrate subagent results, update PROJECT_STATUS.md, run guards |
| **Repo role embodiment** | Act as orchestration coordinator (chief-coordinator role) for slice selection, delegation, integration, lease, and state (per agentic-lexicon.md) |
| **`explore` subagent** | Read-only consult mapped to `chief-coordinator`, `openclaw-drift-police`, `implementation-plan-gap-attacker`, `productivity-skeptic` |
| **`plan` subagent** | Bounded sequencing consult mapped to `implementation-planning-lead` |
| **Specialist subagents** | Disjoint implementation/review only (`asset-pipeline-lead`, `xr-systems-architect`, physicians, etc.) |

Composer should **not** patch product code during pure orchestration turns. The main thread owns implementation when executing a product slice directly.

**Supervisor:** `platform-autonomy-override.md`. `Stop`→`pnpm grok:hook -- stop` via `autonomy-stop-continuation.json`.

### Model routing (Grok)

Configured in `.grok/config.toml`:

- **Composer (parent):** keep frontier composer model for orchestration and integration judgment.
- **`explore` subagents:** `muse-spark-1` (DeepSeek HOLD 2026-09-10). Fallback `nemotron-ultra` is free, text-only.
- **`plan` / `general-purpose` subagents:** `muse-spark-1` (vision OK).
- **Do not** dispatch DeepSeek while HOLD is in force.
- **Moonbridge** remains Codex Desktop-only optional assist (see `docs/agent-factory/model-assignment-policy.md`).

Do **not** set `[subagents] default_model` in project config — it overrides per-type routing.

### Tiered delegation ladder (Grok-only)

Full policy: `agents/rules/grok-tier-routing.md` + `packages/openclinxr/agent-loop/src/grok-tier-routing.ts`.

| Tier | Model | Surface |
| --- | --- | --- |
| Scout | `muse-spark-1` (`nemotron-ultra` fallback) | Native `spawn_subagent` **explore** (read-only) |
| Plan | `muse-spark-1` | Native `spawn_subagent` **plan** |
| Execute | `muse-spark-1` | Native `spawn_subagent` **general-purpose** (bounded) |
| Integrate | Composer | Main thread — lease, state files |
| Frontier | `grok-build` | Protected-claim / ambiguous synthesis |

**Never use Cursor `Task` for tier 0–2 scouts** — it only exposes `composer-2.5-fast`.

**Per-slice token audit:** measure with ccusage daily deltas + Grok session peaks directly.

### Token efficiency

- Rehydrate using snapshot limits (~60–80 lines), not full coordination ledgers.
- Delegate read-only coordinator/drift consults to `explore` + DeepSeek flash instead of expanding Composer context.
- Prefer `grep` over broad `read_file`.
- Measure sessions with `ccusage` (Codex cross-check) and Grok `updates.jsonl` token peaks directly (the harness-prove script was retired in the 2026-12 carve).

## Key Components

- `.grok/config.toml` — MCP (CLI-first; see `docs/TOOLING.md`), skills, subagents, memory, hooks
- `.grok/skills/` — via `[skills] paths = [".agents/skills"]`
- `.grok/rules/` — symlinked from `agents/rules/`
- `.grok/agents/` — repo role pointers (canonical content in `agents/**`)
- `.grok/hooks/` — SessionStart, PostToolUse guards, PreCompact rehydrate

### MCP → CLI (agent barrier removal)

Disabled by default (prefer shell CLIs): `playwright`, `chrome-devtools`, `agent-browser`, `grok_com_github`.

| Need | CLI |
|------|-----|
| Toolchain | `pnpm env:doctor` / `mise` |
| GitHub | `pnpm gh:status` / `gh pr` / `gh issue` |
| Browser evidence | `pnpm playwright:*` / `pnpm browser:agent` |
| Optional MCP | drawio (diagrams), mongodb (Atlas only) |

Do not instruct subagents to use disabled MCPs. Policy SSOT: `docs/TOOLING.md` + `pnpm env:doctor` `mcpCliMatrix`.

## Multi-Harness Sync

`scripts/sync-harness-agent-files.sh` (retired with the harness-sync script in the 2026-12 carve; Codex TOMLs are hand-owned now).

## Usage in Workflows

1. SessionStart hook reminds chief-coordinator consult + lease status.
2. Composer rehydrates snapshots + `AGENTS.md` top.
3. `pnpm openclaw:run-next` or queue from state files.
4. `pnpm openclaw:lease -- acquire ...` before edits.
5. Spawn `explore` for coordinator/drift consult when it saves Composer context.
6. Per-slice token ritual: measure with ccusage and paste the token line into the latest `PROJECT_STATUS.md` checkpoint. Rates: `model-pricing.ts`.
7. After slice: state update, then dequeue next slice without final chat.

## Proof and measurement (retired in the 2026-12 carve; measure with `ccusage` and `updates.jsonl` directly)

Report path: `.openclinxr/openclaw/grok-harness-proof-latest.json`

ccusage (https://ccusage.com/): install globally once with `npm install -g ccusage` (recommended for harness proof and slice-cost review). Use `session --json` for Codex cross-check; `openclaw session --json` for OpenClaw. Grok/Composer peaks are parsed from `~/.grok/sessions/.../updates.jsonl` (`params._meta.totalTokens`).

Run `grok inspect` to verify loaded rules, skills, subagents, hooks.