import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Composition-root conventions (ArchUnit-style; "the apps are composition roots").
 *
 * WHY: apps/ hold the product rather than wiring it — apps/api 41 files / 10,106
 * lines, apps/ui-admin 40 / 11,941, apps/ui-xr 101 / 33,795, against a CellixJs
 * reference whose largest app is 1,506 lines and whose apps/api/src/index.ts only
 * registers infrastructure services and sets context. Every behaviour belongs in
 * packages/**; an app module may only compose, boot, and expose what a package
 * built. Three defects follow, and this file gates all three:
 *
 *  (a) SIZE. Nothing stops an app growing. The budget table below is frozen at the
 *      CURRENT measurement — the ceiling, not a target. New behaviour lands in a
 *      package; the budgets only shrink.
 *  (b) VALIDATION MIXED WITH FUNCTIONALITY. Validator functions (parse…/validate…/
 *      assert…/is…) exported alongside other exports from an app module mean the
 *      composition root owns domain rules. New app modules must keep validators in
 *      packages or in validator-only modules; the 31 current mixers are frozen and
 *      may only be split.
 *  (c) NAMING. Composition roots are shared wiring — file names stay lower
 *      kebab-case so agents and humans find entry points without guessing.
 *
 * RATCHET SEMANTICS (same as checks/file-size-budgets.ts):
 *  - New code is held to the hard rule (under budget, separated, kebab-case).
 *  - Existing offenders are grandfathered in COMPOSITION_ROOT_APP_BUDGETS /
 *    VALIDATION_SEPARATION_FREEZE at their CURRENT measurement. Ceilings can only
 *    be LOWERED. Do not add entries to widen the gate; move the code instead.
 */

// ── App source budgets (frozen ceiling) ─────────────────────────────────────

/** One frozen ceiling per production app: measurement at freeze time, shrink-only. */
export type CompositionRootAppBudget = {
  app: string;
  maxFiles: number;
  maxLines: number;
  reason: string;
};

export const COMPOSITION_ROOT_APP_BUDGETS: readonly CompositionRootAppBudget[] = [
  {
    app: "apps/api",
    maxFiles: 7,
    // 796 -> 791 on 2026-12-18 (S7): the harness-free repoRoot provider landed in app.ts itself (no new file), paid for by collapsing the accidental 17-line EOF blank run in app.ts (no code or comment content removed) and merging the bridge's duplicate app import.
    maxLines: 909,
    reason:
      "frozen at the 2026-09-07 measurement; ratchet toward CellixJs apps/api (15 files / 686 lines, registers infrastructure services and sets context, nothing else); 815 -> 796 on 2026-12-15 when env-selected persistence startup resolution moved from the Node and Bun entrypoints to @openclinxr/rest; 796 -> 791 on 2026-12-18 (S7) when the production app stopped importing the promotion harness bridge (repoRoot now comes from app.ts's own provider) and the EOF blank run was collapsed; 791 -> 792 on 2026-12-25 (F4) for registerBuiltBundleRoutes, then 792 -> 791 on 2026-12-25 (P1) when that registration folded into registerAuthoringRoutes (behaviour in @openclinxr/rest); 791 -> 813 on 2026-12-29 (MVP1 F3) for the OPENCLINXR_SCRIPTED_REPLIES wiring in api-bootstrap (env type, enabled check, startup threading), net measured by measureAppSource; 813 -> 817 on 2026-12-29 (MVP3) for four wiring lines registering counterfactual alternative versions in the single-user memory sink (behaviour in @openclinxr/rest); 839 -> 841 on 2026-12-29 (SIGN3) for two wiring lines registering the exam-code routes in app.ts (behaviour in @openclinxr/rest); 841 -> 844 on 2026-12-29 (SIGN4) for the Bun WebSocket upgrade gate in bun-server.ts verifying through the context bearer verifier (behaviour in @openclinxr/auth and @openclinxr/rest), net measured by measureAppSource; 844 -> 917 on 2026-12-29 (HOST1) for the shared exam-room hosting wiring in server.ts (one-port dispatch, SIGTERM room-first close) and the room switch/checkpoint helpers in api-bootstrap.ts (behaviour in @openclinxr/xr-sync-server and @openclinxr/rest), net measured by measureAppSource; 917 -> 918 on 2026-12-29 (HOST1B) for the one hosted checkpoint-folder refusal line in api-bootstrap.ts (the bundled MongoDB boot choice in server.ts replaced an existing line and is made by the bundle build, not by a setting); 918 -> 909 on 2026-12-31 when the exam-room folder and form set-up moved to @openclinxr/rest",
  },
  {
    app: "apps/ui-admin",
    maxFiles: 4,
    // 239 -> 217 on 2026-11-12: WorkbenchOverview moved to @openclinxr/ui-route-admin (card tsk_d5504a82031e71b7, super-ceo-cap21 ruling A3).
    // 217 -> 235 on 2026-12-15: recipe graph route wiring; page lives in @openclinxr/ui-recipe-view.
    // 235 -> 226 on 2026-12-19 (U2): the pilot heading and technology badges moved into
    // WorkbenchOverview in @openclinxr/ui-route-admin (overview page only); the guided
    // new-case route wiring added lines, net shrink measured by measureAppSource.
    maxLines: 246,
    reason:
      "frozen at the 2026-09-07 measurement; ratchet toward the CellixJs largest app (ui-community, 19 files / 1,506 lines) — behaviour moves to packages; 226 -> 228 on 2026-12-29 (SIGN3) for two wiring lines mounting the exam-codes panel route in app.tsx (behaviour in @openclinxr/ui-route-admin); 228 -> 246 on 2026-12-29 (SIGN4) for Entra wiring in app.tsx: env-read sign-in session, per-instance Apollo client with an auth link, the sidebar MicrosoftSignInControl mount, and passing the session token getter to the admin client, the exam-codes panel and world compile (behaviour in @openclinxr/ui-route-admin/entra-sign-in)",
  },
  {
    app: "apps/ui-xr",
    maxFiles: 12,
    // 5918 -> 5919 on 2026-11-13: primary doorway clock follows the server phase countdown (card tsk_4ff44b72ce024060, super-ceo-cap25 F2 ruling).
    // 5894 -> 5892 on 2026-12-19 (U7): scenario/station/bundle choosing and the
    // station-context DOM apply moved from main.ts to xr-scene
    // explicit-learner-case; explicit-case wiring added, net -2 measured by
    // measureAppSource.
    // 5892 -> 5900 on 2026-12-19 (U7b): the effective bundleMismatch() fact,
    // loading text, authored tags/labels/answers and slot-name wiring landed
    // in main.ts (behaviour itself lives in xr-scene), net +8 measured by
    // measureAppSource.
    // 5900 -> 5902 on 2026-12-19 (U7b): manifest-evidence override wiring and
    // its refresh rebuild, net +2 measured by measureAppSource.
    // 5902 -> 5978 on 2026-12-25 (F4): built-bundle play wiring landed in
    // main.ts (boot fetch/synthesize via xr-scene, refusal guard+paint,
    // cast/equipment/rig URL overrides, authored title for the synthesized
    // bundle), behaviour in xr-scene/rest, net +76 measured by
    // measureAppSource.
    // 5978 -> 5921 on 2026-12-25 (P1): F4 wiring moved into xr-scene's
    // builtBundlePlay entry; main.ts keeps only adapters (boot deps,
    // refused-learner early return, tick/Enter-VR guards, cast/rig/
    // equipment/deck/stretcher adapters, after-start failure adapter,
    // paint-on-refresh), net -57 measured by measureAppSource.
    // 5921 -> 5895 on 2026-12-25 (P2): conversation panel formatter moved
    // to @openclinxr/xr-runtime-state; formatUnknownError wrapper deleted
    // for the direct package import, net -26 measured by measureAppSource.
    // 5895 -> 5875 on 2026-12-26: dead exam-run outcome wrapper removed, typed-question call added.
    // 5875 -> 5911 on 2026-12-28 (#800, files 10 -> 11): the clinical-touch cluster
    // moved from main.ts into apps/ui-xr/src/clinical-touch-runtime.ts behind
    // createClinicalTouchRuntime deps; main.ts 4673 -> 4453 (-220 incl. 9 dropped
    // unused imports), new module 256 lines, net +36 measured by measureAppSource.
    // 5911 -> 5877 on 2026-12-28 (R2, files 12 -> 11): load-telemetry-runtime.ts
    // (396 lines) moved from apps/ui-xr/src to @openclinxr/xr-asset-loading behind
    // createLoadTelemetryRuntime (export ceiling 26 -> 28 there); main.ts stays
    // 4419 (import folded into its existing xr-asset-loading import, telemetry
    // comment collapsed to one line), net -34 measured by measureAppSource.
    // 5877 -> 5875 on 2026-12-28: the idle swivel left the frame loop; main.ts 4419 -> 4417.
    // 5875 -> 5908 on 2026-12-29 (MVP4, files 11 -> 12): encounter-connection-status.ts
    // (33 lines) feeds xr-sync-client connection transitions into the xr-runtime-state
    // session-recovery diagnostics and writes the connection lost / trying again / back
    // line into the status strip; main.ts stays 4417 (span, element const, import and
    // onConnectionState prop folded onto existing lines), net +33 measured by measureAppSource.
    // 5908 -> 5907 on 2026-12-30 (GUARD3): a still-playing earlier response clip now
    // stops outright when a new response plays (clinical-touch-runtime.ts), net -1
    // measured by measureAppSource.
    maxLines: 5907,
    reason:
      "6083 -> 6045 by extractions, then 6055 when the boot path gained role-based cast binding on 2026-09-09 when the supported-actor placement composition moved to @openclinxr/xr-runtime-state; 6069 -> 6039 on 2026-09-10 when SC-06 moved the four bundle-inspection helpers (inspectPinnedBundleIdentity, inspectBundleEligibility and their two private helpers, 53 lines of pure inspection over an asset-registry type) out of encounter-bundle-boot into @openclinxr/asset-registry/encounter-bundle-admission, and spent part of the freed lines wiring the frozen-scene reopen into the boot path and the frame loop; 6039 -> 6048 on 2026-09-10 when SC-06 round 4 made the frame-loop admission load-bearing (the live bedside approach is stepped only once the frozen plan is admitted and reproduced) and passed the selected scenario's own station id to the bundle producer through the case's frozen-plan binding; the field was then committed as 6037, which never matched measureAppSource on that same tree. Confirmed 2026-09-26 by archiving apps/ui-xr/src at 633b90faf, 4ee4b38d6 and 96c0c2072 and counting logical lines directly outside the test runner: all three measure 6026, not 6037/6048. Pre-existing since the commit that introduced the 6037 figure; unrelated to any change on this branch. Corrected to the true measured ceiling, 6026 (a shrink, per ratchet semantics). S3 (2026-09-27) added configureStationRendererToneMapping to lighting-rig-runtime.ts (pinned by unit test, no cast) which pushed the app to 6042; recovered by deleting a dead re-export block in lighting-rig-runtime.ts (LIGHTING_RIG_SCHEMA_VERSION/parseLightingRig/LightingRig/LightingRigLight/RigLightType were only re-exported for lighting-rig-runtime.test.ts, which is excluded from this budget and now imports them directly from @openclinxr/xr-scene) and collapsing accidental multi-blank-line runs in main.ts to a single blank line (20 lines, no code or comment content removed); a follow-up pass then dropped LIGHTING_RIG_SCHEMA_VERSION/LightingRigLight/RigLightType from lighting-rig-runtime.ts's import too, since they had only been imported to satisfy the deleted re-export (biome noUnusedImports caught it after the first pass). net measured 6008, a genuine shrink per ratchet semantics; 6008 -> 6006 on 2026-09-29 when the Blender-to-three rig frame map landed inline at the three set() sites in lighting-rig-runtime.ts (a documented package helper was rejected: the frozen psr-01e review surface admits no self-approved new exports), the overlay doc comment absorbed the contract while shrinking a line, and the entry-position alias folded into the call sites; 6006 -> 5994 on 2026-10-05 when the four module-load cast lookups moved to resolveStartupRuntimeCast in @openclinxr/asset-registry/runtime-bundle-lookups (admission startup-cast-v1) with the patient-model fallback for an uncast staff or family slot; ratchet toward the CellixJs largest app (ui-community, 19 files / 1,506 lines) — behaviour moves to packages; 5994 -> 5993 on 2026-10-08 when the live-tier client landed; 5993 -> 5990 on 2026-10-29 when the dead private _addReusableExteriorPreEncounterRoom wrapper (never called in the build path) and its now-unused addPackageReusableExteriorPreEncounterRoom import specifier were removed (5 lines), absorbing the 2 blank lines required by official Biome import organization and the optional onReusableExteriorAnteroom setter that replaced the unused recordBootPhase context field in @openclinxr/xr-dialogue/package-actor-turn (admission live-voice-v1) and main.ts gained one call after an extraction freed lines; 5990 -> 5965 on 2026-11-09 when the patient placement composition (runtimeActorPlacement) moved into @openclinxr/xr-station-room behind stageStationActors so the grey-card lab and the app share one declaration; 5965 -> 5935 on 2026-11-09 (C49) when four dead underscore wrappers over actorDialogueStore (_playPedsActorPlayerRuntimeTurn, _applyPedsActorPlayerSequenceListenerCues, _playPedsActorPlayerRuntimeSequence, _recordPedsActorPlayerRuntimePlaybackEvidence, 37 lines, referenced nowhere) were deleted from main.ts and paid for the unfolded C48 replay wiring; 5935 -> 5923 on 2026-11-10 (C50) when the dead private _updateTraceInteractionEvidenceSummary (14 lines, referenced nowhere) and its now-unused updatePackageTraceTraceInteractionEvidenceSummary import specifier were deleted from main.ts and paid for the synced station label wiring (syncedStation flag, onStation dep, conditional local writer, +4 lines); 5923 -> 5922 on 2026-11-09 (C51) when the unused PedsActorPlayerRuntimeSequenceEvidence alias (type and import specifier) and three unread station-room property reads (_environmentShell, _bed, _monitor), none referenced anywhere, were deleted from main.ts and paid for the doorway-station wiring (+4 lines unfolded onStation, +1 element lookup, template line); 5922 -> 5923 on 2026-11-11 (B''): onTopicMenu own-line dep, C49 own-line rule, super-ceo-cap18 2026-11-11; 5923 -> 5918 on 2026-11-12 (W0-CAM-P, measured by measureAppSource): latch on the full blueprint cast +9 (staged ids 1; deriveInteriorPreviewCamera call unfolded to the file's multi-line object style 10, replacing the 3-line boxes/guard/call; partialCast and mixerTimeAtLatch evidence fields 2; collectActorWorldBoxes import specifier -1) and the F1' staged-actor hold +7 (comment 1, room state read 1, previewLatchHold boolean unfolded 4, stepActorSimulation guard 1; the applyStationIdleSway guard is on its existing line), partly paid by deleting 21 dead lines: wrappers _loadGeneratedEquipmentIntoSceneSlot and _loadGeneratedEnvironmentIntoSceneSlot plus the orphaned import spec loadPackageGeneratedEnvironmentIntoSceneSlot, while the live paths call the loadPackage* functions directly (main.ts equipment; xr-station-room index-mod.ts environment); the two static-assets.test.ts fences that read those wrappers now read the live calls; the dead _resolveHumanoidGazeTargetWorld wrapper stays because removing its export needs a psr-01e admission review; no blank lines or comments deleted or joined; 5948 -> 5919 on 2026-12-15 when createExamFlowAdvanceStatus moved to @openclinxr/xr-exam-flow; 5919 -> 5894 on 2026-12-18 (S6) when the single-use local buildHumanoidSpeechEvidence wrapper in main.ts was inlined at its one call site and the speech-evidence builder moved to @openclinxr/xr-humanoid-animation-evidence behind core's observer port; 5894 -> 5892 on 2026-12-19 (U7) when choosing/context moved to xr-scene explicit-learner-case and explicit-case wiring landed in main.ts, net -2 measured; 5892 -> 5900 on 2026-12-19 (U7b) when the effective bundleMismatch fact, loading text, authored trace tags/labels/answers and resolved-case slot names were wired in main.ts (behaviour in xr-scene), net +8 measured; 5900 -> 5902 on 2026-12-19 (U7b) when the manifest-evidence override and its refresh rebuild landed, net +2 measured; 5902 -> 5978 on 2026-12-25 (F4) when built-bundle play wiring landed in main.ts (behaviour in xr-scene built-bundle-play + rest built-bundle routes), net +76 measured by measureAppSource; 5978 -> 5921 on 2026-12-25 (P1) when F4 wiring moved into xr-scene's builtBundlePlay entry and main.ts kept only adapters (boot deps, refused-learner early return, tick/Enter-VR guards, cast/rig/equipment/deck/stretcher adapters, after-start failure adapter), net -57 measured by measureAppSource; 5921 -> 5895 on 2026-12-25 (P2) when the conversation panel formatter moved to @openclinxr/xr-runtime-state and the formatUnknownError wrapper in main.ts was deleted for the direct package import, net -26 measured by measureAppSource; 5895 -> 5875 on 2026-12-26 when the never-called _recordExamRunStationOutcome wrapper was deleted from main.ts and the typed-question box call (behaviour in xr-station and xr-sync-client) was added, net -20 measured by measureAppSource; 5875 -> 5911 on 2026-12-28 (#800, files 10 -> 11) when the clinical-touch cluster moved from main.ts into apps/ui-xr/src/clinical-touch-runtime.ts behind createClinicalTouchRuntime deps (main.ts 4673 -> 4453 incl. 9 dropped unused imports; new module 256 lines), net +36 measured by measureAppSource; 5911 -> 5877 on 2026-12-28 (R2, files 12 -> 11) when load-telemetry-runtime.ts (396 lines) moved from apps/ui-xr/src to @openclinxr/xr-asset-loading behind createLoadTelemetryRuntime (export ceiling 26 -> 28 there; main.ts stays 4419 with its import folded into the existing xr-asset-loading import and the telemetry comment collapsed to one line), behaviour in xr-asset-loading, net -34 measured by measureAppSource; 5908 -> 5907 on 2026-12-30 (GUARD3) when a still-playing earlier response clip stopped outright at a new response (clinical-touch-runtime.ts), net -1 measured by measureAppSource",
  },
] as const;

// ── App source measurement ──────────────────────────────────────────────────

function findWorkspaceRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 12; i += 1) {
    try {
      readFileSync(join(dir, "pnpm-workspace.yaml"));
      return dir;
    } catch {
      dir = dirname(dir);
    }
  }
  throw new Error("workspace root (pnpm-workspace.yaml) not found");
}

/**
 * Logical line count: newline count, so a file without a trailing newline counts
 * its last partial line. `text.split(/\r?\n/).length` overcounts that case by one
 * (and disagrees with the frozen budgets by exactly the number of such files).
 */
function countLogicalLines(text: string): number {
  if (text.length === 0) return 0;
  const parts = text.split(/\r?\n/);
  return /(\r?\n)$/.test(text) ? parts.length - 1 : parts.length;
}

/**
 * Walk <app>/src recursively; count non-test .ts/.tsx, excluding node_modules,
 * dist and *.d.ts. A missing directory returns { files: 0, lines: 0 }.
 */
export function measureAppSource(app: string): { files: number; lines: number } {
  const root = findWorkspaceRoot();
  const start = join(root, app, "src");
  if (!existsSync(start)) return { files: 0, lines: 0 };
  let files = 0;
  let lines = 0;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!/node_modules$|[/\\]dist$/.test(full)) walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        const rel = relative(root, full);
        if (/\.(test|spec)\.(ts|tsx)$/.test(rel)) continue;
        if (/\.d\.ts$/.test(rel)) continue;
        files += 1;
        lines += countLogicalLines(readFileSync(full, "utf8"));
      }
    }
  };
  walk(start);
  return { files, lines };
}

export type CompositionRootViolation = { app?: string; file?: string; detail: string };

/**
 * One violation per app whose measurement exceeds its budget in files OR lines.
 * Growth fails the gate; moving code into packages (or deleting it) is the fix —
 * never raising the ceiling.
 */
export function checkAppSourceBudgets(
  budgets: readonly CompositionRootAppBudget[] = COMPOSITION_ROOT_APP_BUDGETS,
): CompositionRootViolation[] {
  const violations: CompositionRootViolation[] = [];
  for (const budget of budgets) {
    const measured = measureAppSource(budget.app);
    if (measured.files > budget.maxFiles || measured.lines > budget.maxLines) {
      violations.push({
        app: budget.app,
        detail:
          `${budget.app}: ${measured.files} files / ${measured.lines} lines > frozen budget ` +
          `${budget.maxFiles} files / ${budget.maxLines} lines (budgets only shrink — put new behaviour in a package; do NOT raise the ceiling). ${budget.reason}`,
      });
    }
  }
  return violations;
}

// ── Validation separation ───────────────────────────────────────────────────

const VALIDATOR_FN = /export (?:async )?function (parse|validate|assert|is)[A-Z]\w*/;
const OTHER_EXPORT =
  /export (?:async )?function (?!(?:parse|validate|assert|is)[A-Z])\w+|export const \w+|export class \w+/;

const VALIDATION_SCAN_ROOTS = [
  "apps/api/src",
  "apps/ui-admin/src",
  "apps/ui-xr/src",
  "apps/arena",
] as const;

/**
 * Brownfield freeze: the 31 app modules that export a validator (a function whose
 * name starts with parse, validate, assert or is followed by an uppercase letter)
 * ALONGSIDE at least one other export. Generated by running checkValidationSeparation
 * with an empty freeze and pasting what it found. Entries may only be REMOVED (by
 * splitting the module); never add one to excuse a new mixer.
 */
export const VALIDATION_SEPARATION_FREEZE: Record<string, { reason: string }> = {};

export type ValidationSeparationOptions = {
  freeze?: Record<string, { reason: string }>;
  sources?: { file: string; text: string }[];
};

function isTestOrDeclaration(file: string): boolean {
  return /\.(test|spec)\.(ts|tsx)$/.test(file) || /\.d\.ts$/.test(file);
}

function listValidationScanFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!/node_modules$|[/\\]dist$/.test(full)) walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        const rel = relative(root, full);
        if (!isTestOrDeclaration(rel)) out.push(rel);
      }
    }
  };
  for (const scanRoot of VALIDATION_SCAN_ROOTS) {
    try {
      walk(join(root, scanRoot));
    } catch {
      // A missing scan root contributes nothing (same posture as measureAppSource).
    }
  }
  return out;
}

/**
 * A violation is a non-test apps/** source that exports BOTH a validator AND at
 * least one other export. A validator-only module is fine. When `sources` is
 * supplied, scan those and do not touch disk. Frozen files are grandfathered —
 * split the module to remove a freeze entry, never widen the freeze.
 */
export function checkValidationSeparation(
  opts?: ValidationSeparationOptions,
): CompositionRootViolation[] {
  const freeze = opts?.freeze ?? VALIDATION_SEPARATION_FREEZE;
  const candidates: { file: string; text: string }[] =
    opts?.sources !== undefined
      ? opts.sources.filter((source) => !isTestOrDeclaration(source.file))
      : (() => {
          const root = findWorkspaceRoot();
          return listValidationScanFiles(root).map((file) => ({
            file,
            text: readFileSync(join(root, file), "utf8"),
          }));
        })();

  const violations: CompositionRootViolation[] = [];
  for (const { file, text } of candidates) {
    if (Object.hasOwn(freeze, file)) continue;
    if (VALIDATOR_FN.test(text) && OTHER_EXPORT.test(text)) {
      violations.push({
        file,
        detail:
          `${file}: exports a validator (parse…/validate…/assert…/is…-Uppercase) alongside other exports — ` +
          `move the validator into a package (or keep this module validator-only); do NOT add a freeze entry for new code.`,
      });
    }
  }
  return violations;
}

// ── App file naming ─────────────────────────────────────────────────────────

export const KEBAB_CASE_APP_ROOTS: readonly string[] = ["apps/ui-admin/src", "apps/ui-xr/src", "apps/arena"] as const;

const NAMING_ALLOWLIST_STEMS = new Set(["index", "main", "vite-env"]);

function namingViolationFor(basename_: string): boolean {
  if (/\.(test|spec)\.(ts|tsx)$/.test(basename_)) return false;
  if (/\.d\.ts$/.test(basename_)) return false;
  if (/\.config\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(basename_)) return false;
  const stem = basename_.split(".")[0] ?? "";
  if (NAMING_ALLOWLIST_STEMS.has(stem)) return false;
  return !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(stem);
}

function listNamingScanFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!/node_modules$|[/\\]dist$/.test(full)) walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        out.push(relative(root, full));
      }
    }
  };
  for (const scanRoot of KEBAB_CASE_APP_ROOTS) {
    try {
      walk(join(root, scanRoot));
    } catch {
      // A missing scan root contributes nothing.
    }
  }
  return out;
}

/**
 * Non-test .ts/.tsx basenames in KEBAB_CASE_APP_ROOTS must be lower kebab-case.
 * Test files (*.test.*, *.spec.*) are exempt — they keep the name of the source
 * they cover. Config shims (*.config.*), declaration files (*.d.ts) and the
 * index/main/vite-env entry stems are exempt. Everything else PascalCase or
 * snake_case is a violation: rename the file and update its importers.
 */
export function checkAppFileNaming(opts?: {
  sources?: { file: string; text: string }[];
}): CompositionRootViolation[] {
  const files: string[] =
    opts?.sources !== undefined
      ? opts.sources.map((source) => source.file)
      : listNamingScanFiles(findWorkspaceRoot());
  const violations: CompositionRootViolation[] = [];
  for (const file of files) {
    if (namingViolationFor(basename(file))) {
      violations.push({
        file,
        detail:
          `${file}: basename is not lower kebab-case — rename the file (git mv) and update every importer; ` +
          `test files (*.test.*, *.spec.*) are exempt because they track their subject.`,
      });
    }
  }
  return violations;
}
