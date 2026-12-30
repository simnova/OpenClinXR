import { hasFacultyAccess } from "@openclinxr/auth";
import { routeById } from "@openclinxr/rest/route-catalog";
import { createLearnerScenarioView } from "@openclinxr/scenario-fixtures";
import { childSafetyProblems, type Scenario, validateScenario } from "@openclinxr/shared-schemas";
import type { Context, Hono } from "hono";
import type { ApiAppContext } from "../api-app-context.js";
import type { ApiAppVariables } from "../api-types.js";
import { readJsonBody } from "../json-body.js";
import { coerceAuthoredScenarioWriteAgainstStore, findBankFixtureScenario, pediatricianClinicalApprovalCounts } from "@openclinxr/case-approval";
import { retiredAtOrAbove } from "@rest-lib/exam-assembly";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import {
  authoredContentIdentity,
  forkDraftFromImmutableVersion,
  retireScenarioBankVersion,
  scenarioStatusForLifecycle,
  SCENARIO_BANK_INVALID_TRANSITION_ERROR,
  type ScenarioBankRevision,
} from "@openclinxr/domain";
import { submitScenarioBankForReview } from "@openclinxr/review-workflow";
import { registerBuiltBundleRoutes } from "./built-bundle-routes.js";
import { registerScenarioProposalRoutes } from "./scenario-proposal/index.js";

/**
 * Learner-address paths (U6c). `/scenarios` is also an SPA page route in the
 * admin app, and the XR learner fetch reads authored cases here, so these
 * GET mounts ALWAYS serve the learner view (see below). The admin SPA calls
 * the catalog paths (/admin/authored-scenarios) for the full case. POST save
 * keeps both mounts, as before.
 */
const legacySaveAuthoredScenarioPath = "/scenarios";
const legacyGetAuthoredScenarioPath = "/scenarios/:scenarioId";

/** Authoring domain routes (composition-root migration). */
export function registerAuthoringRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { persistence } = ctx;
  registerScenarioProposalRoutes(app, ctx);

  // The exact stored document for one case version: the version-aware list
  // first, then a sink's latest-only read when it is exactly this version.
  async function findStoredAuthoredScenario(scenarioId: string, version: number): Promise<Scenario | undefined> {
    const listed = (await persistence.listAuthoredScenarios?.()) ?? [];
    const exact = listed.find((candidate) => candidate.scenarioId === scenarioId && candidate.version === version);
    if (exact) return exact;
    const fetched = await persistence.getAuthoredScenario?.(scenarioId);
    return fetched !== undefined && fetched.scenarioId === scenarioId && fetched.version === version ? fetched : undefined;
  }
  // P1: built-bundle play routes ride the authoring registration so the
  // composition root gains no new export for them.
  registerBuiltBundleRoutes(app, ctx);

  const saveAuthoredScenario = async (context: Context<{ Variables: ApiAppVariables }>) => {
    // Writing a case is author work on both addresses: a learner token may not.
    if (!hasFacultyAccess(context.get("identity"))) {
      return forbidden(context);
    }
    const body = (await readJsonBody(context)) as { scenario?: unknown };
    const validation = validateScenario(body.scenario);
    if (!validation.ok) {
      return context.json({ error: "invalid_scenario", details: validation.errors }, 400);
    }
    // MVP8B: saving over a retired version is refused — a retired case stays
    // retired until a NEWER version is started from it. Other statuses keep
    // today's behaviour (see coerce below).
    const incoming = body.scenario as Scenario;
    const storedExact = await findStoredAuthoredScenario(incoming.scenarioId, incoming.version);
    if (storedExact?.status === "retired") {
      return context.json({ error: "scenario_version_retired" }, 409);
    }
    // #39: client cannot self-assert exam-pool approval; review submit path alone promotes.
    // U8: the validation-stage basis is server-owned — a client-sent basis or
    // above-stage_0 stage saves without the basis, at the stage the store
    // already holds for exactly this content, else stage_0.
    const scenario = await coerceAuthoredScenarioWriteAgainstStore(persistence, body.scenario as Scenario);
    if (!persistence.saveAuthoredScenario) {
      return context.json({ error: "authored_scenario_persistence_unavailable" }, 503);
    }
    await persistence.saveAuthoredScenario(scenario);
    // An edit supersedes any in-memory review override for this version: the
    // listing must derive from the edited document (plus recorded decisions,
    // which the panel then shows as stale by content identity) instead of
    // the pre-edit scenario the submit path left behind.
    ctx.adminScenarioOverrides?.delete(`${scenario.scenarioId}:${scenario.version}`);
    // CH1: child-safety problems are shown as warnings on save. Saving a
    // draft is allowed so authors can fix them; approval blocks instead.
    return context.json(
      {
        saved: true,
        scenarioId: scenario.scenarioId,
        version: scenario.version,
        warnings: childSafetyProblems(scenario),
      },
      201,
    );
  };

  // U6c secrecy by ADDRESS, not by token presence. The full case (clinical
  // block and hidden facts included) is faculty/author content:
  // - LEARNER address (/scenarios, /scenarios/:id): ALWAYS the shared learner
  //   view (`createLearnerScenarioView`: no clinical block, no hidden facts,
  //   no manual rubric rows, plus the approved chart vitals text), for every
  //   role — a faculty token here still gets the learner view. U7: the
  //   learner SINGLE address serves only the newest APPROVED version (a
  //   newer draft must not shadow the approval a learner opens); when no
  //   version is approved it refuses with 404 reason "not_approved", which
  //   is distinct from a missing id ("authored_scenario_not_found"). The
  //   learner LIST still carries every version's learner view, as before.
  // - ADMIN address (/admin/authored-scenarios, /:id): the full case when
  //   `hasFacultyAccess(identity)`. The local default identity counts, as on
  //   every other admin route, so a tokenless caller in the default
  //   configuration gets the full case; a learner token gets 403. (No token
  //   is baked into any website — U6b's shipped dev admin token is gone.)
  // With the dev default identity disabled, tokenless requests are refused
  // by the middleware (401) before reaching either address.
  const forbidden = (context: Context<{ Variables: ApiAppVariables }>) =>
    context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);

  const listAuthoredScenarios =
    (address: "learner" | "admin") => async (context: Context<{ Variables: ApiAppVariables }>) => {
      if (address === "admin" && !hasFacultyAccess(context.get("identity"))) {
        return forbidden(context);
      }
      const scenarios = (await persistence.listAuthoredScenarios?.()) ?? [];
      return context.json({
        scenarios: address === "admin" ? scenarios : scenarios.map((scenario) => createLearnerScenarioView(scenario)),
      });
    };

  const getAuthoredScenario =
    (address: "learner" | "admin") => async (context: Context<{ Variables: ApiAppVariables }>) => {
      if (address === "admin" && !hasFacultyAccess(context.get("identity"))) {
        return forbidden(context);
      }
      const scenarioId = context.req.param("scenarioId") ?? "";
      if (address === "learner") {
        // U7: newest APPROVED version only (see the address rule above).
        // The list is the version-aware read; sinks without one fall back to
        // their latest-only read, which can only ever serve that latest
        // version when it happens to be the approved one.
        const listed = (await persistence.listAuthoredScenarios?.()) ?? [];
        const versions = listed.filter((candidate) => candidate.scenarioId === scenarioId);
        const pool = versions.length > 0
          ? versions
          : [(await persistence.getAuthoredScenario?.(scenarioId))].filter((candidate) => candidate !== undefined);
        if (pool.length === 0) {
          return context.json({ error: "authored_scenario_not_found" }, 404);
        }
        // RV1: a child case approved before the specialty statement existed
        // is not served as approved until its clinical step states
        // pediatrician again.
        const reviewDecisions = await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? []);
        const approved = pool
          .filter((candidate) => candidate.status === "approved" && pediatricianClinicalApprovalCounts(candidate, reviewDecisions)
            && !retiredAtOrAbove(pool, candidate))
          .sort((a, b) => b.version - a.version)[0];
        if (!approved) {
          return context.json({ error: "authored_scenario_not_approved", reason: "not_approved" }, 404);
        }
        return context.json({ scenario: createLearnerScenarioView(approved) });
      }
      const scenario = await persistence.getAuthoredScenario?.(scenarioId);
      if (!scenario) {
        return context.json({ error: "authored_scenario_not_found" }, 404);
      }
      return context.json({ scenario });
    };

  // The sealed scenario as a domain revision: the lifecycle functions below
  // decide the transition (next version, parent, provenance, snapshot); this
  // route only maps the stored Scenario onto that revision and back.
  const revisionFromScenario = (scenario: Scenario): ScenarioBankRevision<Scenario> => {
    const identity = authoredContentIdentity(scenario);
    return {
      scenarioId: scenario.scenarioId,
      revisionId: `rev:${scenario.scenarioId}:v${scenario.version}:${identity}`,
      version: scenario.version,
      lifecycle:
        scenario.status === "approved"
          ? "approved_version"
          : scenario.status === "retired"
            ? "retired_version"
            : "draft",
      authoredContentIdentity: identity,
      authoredContent: scenario,
      provenance: [],
    };
  };

  const withLifecycleMarker = (scenario: Scenario, marker: string): Scenario => {
    if (scenario.governance.sourceIds.includes(marker)) return scenario;
    return { ...scenario, governance: { ...scenario.governance, sourceIds: [...scenario.governance.sourceIds, marker] } };
  };

  // MVP8B: an approved built-in case may never have been stored. Both
  // lifecycle buttons then act on the built-in document — the same lookup
  // review promotion clones from (findBankFixtureScenario) — and retiring it
  // saves the retired document, which is what keeps the built-in out of the
  // exam pool afterwards.
  const findExactAuthoredScenario = async (scenarioId: string, version: number): Promise<Scenario | undefined> =>
    (await findStoredAuthoredScenario(scenarioId, version)) ?? findBankFixtureScenario(scenarioId, version);

  // Start a new version of a sealed (approved or retired) case: the stored
  // version stays exactly as it is and stays playable; the fork is a new
  // draft document at the next version with gates and stage reset, exactly
  // as the authoring form's save fork leaves it. Approval of the new draft
  // still goes through the four-gate sign-off only.
  const startNewScenarioVersion = async (context: Context<{ Variables: ApiAppVariables }>) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return forbidden(context);
    }
    const scenarioId = context.req.param("scenarioId") ?? "";
    const version = Number(context.req.param("version"));
    if (!Number.isInteger(version) || version < 1) {
      return context.json({ error: "invalid_version" }, 400);
    }
    const body = (await readJsonBody(context)) as { confirm?: unknown };
    if (body.confirm !== true) {
      return context.json({ error: "confirmation_required" }, 400);
    }
    const scenario = await findExactAuthoredScenario(scenarioId, version);
    if (!scenario) {
      return context.json({ error: "authored_scenario_not_found" }, 404);
    }
    if (!persistence.saveAuthoredScenario) {
      return context.json({ error: "authored_scenario_persistence_unavailable" }, 503);
    }
    const actorId = context.get("identity").subject;
    const now = new Date().toISOString();
    // MVP8B: the next number is the highest version of this case — stored or
    // built-in — plus one, never merely the copied version plus one (that
    // number may already exist, and the person only saw an error code).
    const listed = (await persistence.listAuthoredScenarios?.()) ?? [];
    const highestVersion = Math.max(
      scenario.version,
      ...listed.filter((candidate) => candidate.scenarioId === scenarioId).map((candidate) => candidate.version),
      ...scenarioBank.filter((candidate) => candidate.scenarioId === scenarioId).map((candidate) => candidate.version),
    );
    const nextVersion = highestVersion + 1;
    let forked: ScenarioBankRevision<Scenario>;
    try {
      forked = forkDraftFromImmutableVersion(
        revisionFromScenario(scenario),
        { ...scenario, version: nextVersion },
        { actorId, now, nextVersion },
      );
    } catch (error) {
      if (error instanceof Error && error.message === SCENARIO_BANK_INVALID_TRANSITION_ERROR) {
        return context.json(
          { error: "invalid_lifecycle_transition", reason: "only an approved or retired version can start a new version" },
          409,
        );
      }
      throw error;
    }
    if (listed.some((candidate) => candidate.scenarioId === scenarioId && candidate.version === forked.version)) {
      return context.json({ error: "scenario_version_already_exists" }, 409);
    }
    const governance: Scenario["governance"] & { validationStageBasis?: unknown } = { ...forked.authoredContent.governance };
    delete governance.validationStageBasis;
    governance.validationStage = "stage_0_synthetic_draft";
    // MVP8B: a draft forked from a retired version must not carry the old
    // version's retire marker (it would read as retired-by-person record on
    // a live draft); the fork marker below is this draft's own record.
    governance.sourceIds = governance.sourceIds.filter((sourceId) => !sourceId.startsWith("lifecycle_retire_version:"));
    const draft = withLifecycleMarker(
      {
        ...forked.authoredContent,
        version: forked.version,
        status: scenarioStatusForLifecycle(forked.lifecycle),
        review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
        governance,
      },
      `lifecycle_fork_draft:${actorId}@${now}`,
    );
    const validation = validateScenario(draft);
    if (!validation.ok) {
      return context.json({ error: "invalid_scenario", details: validation.errors }, 400);
    }
    await persistence.saveAuthoredScenario(draft);
    ctx.adminScenarioOverrides?.delete(`${draft.scenarioId}:${draft.version}`);
    return context.json(
      {
        started: true,
        action: "start_new_version",
        scenarioId: draft.scenarioId,
        version: draft.version,
        parentVersion: scenario.version,
        status: draft.status,
        recordedBy: actorId,
        recordedAt: now,
      },
      201,
    );
  };

  // Retire an approved version: the document stays in the store (exams
  // already taken and their records still open) but its status leaves every
  // approved-only list — exam assembly and the learner address both read
  // status === "approved" — so it is out of the lists for new exams.
  // MVP8B: retiring version N also retires every older approved version of
  // the case (returned as alsoRetired); otherwise the learner address and
  // the pool would serve the next older approved version straight back.
  const retireScenarioVersion = async (context: Context<{ Variables: ApiAppVariables }>) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return forbidden(context);
    }
    const scenarioId = context.req.param("scenarioId") ?? "";
    const version = Number(context.req.param("version"));
    if (!Number.isInteger(version) || version < 1) {
      return context.json({ error: "invalid_version" }, 400);
    }
    const body = (await readJsonBody(context)) as { confirm?: unknown };
    if (body.confirm !== true) {
      return context.json({ error: "confirmation_required" }, 400);
    }
    const scenario = await findExactAuthoredScenario(scenarioId, version);
    if (!scenario) {
      return context.json({ error: "authored_scenario_not_found" }, 404);
    }
    if (!persistence.saveAuthoredScenario) {
      return context.json({ error: "authored_scenario_persistence_unavailable" }, 503);
    }
    const actorId = context.get("identity").subject;
    const now = new Date().toISOString();
    let retired: ScenarioBankRevision<Scenario>;
    try {
      retired = retireScenarioBankVersion(revisionFromScenario(scenario), { actorId, now });
    } catch (error) {
      if (error instanceof Error && error.message === SCENARIO_BANK_INVALID_TRANSITION_ERROR) {
        return context.json(
          { error: "invalid_lifecycle_transition", reason: "only an approved version can be retired" },
          409,
        );
      }
      throw error;
    }
    const stored = withLifecycleMarker(
      { ...scenario, status: scenarioStatusForLifecycle(retired.lifecycle) },
      `lifecycle_retire_version:${actorId}@${now}`,
    );
    const listed = (await persistence.listAuthoredScenarios?.()) ?? [];
    const olderApproved = listed
      .filter((candidate) => candidate.scenarioId === scenarioId && candidate.version < scenario.version && candidate.status === "approved")
      .sort((a, b) => a.version - b.version);
    const retiredOlder: Scenario[] = [];
    for (const older of olderApproved) {
      let olderRetired: ScenarioBankRevision<Scenario>;
      try {
        olderRetired = retireScenarioBankVersion(revisionFromScenario(older), { actorId, now });
      } catch (error) {
        if (error instanceof Error && error.message === SCENARIO_BANK_INVALID_TRANSITION_ERROR) continue;
        throw error;
      }
      retiredOlder.push(withLifecycleMarker(
        { ...older, status: scenarioStatusForLifecycle(olderRetired.lifecycle) },
        `lifecycle_retire_version:${actorId}@${now}`,
      ));
    }
    for (const candidate of [stored, ...retiredOlder]) {
      const validation = validateScenario(candidate);
      if (!validation.ok) {
        return context.json({ error: "invalid_scenario", details: validation.errors }, 400);
      }
    }
    await persistence.saveAuthoredScenario(stored);
    ctx.adminScenarioOverrides?.delete(`${stored.scenarioId}:${stored.version}`);
    for (const olderStored of retiredOlder) {
      await persistence.saveAuthoredScenario(olderStored);
      ctx.adminScenarioOverrides?.delete(`${olderStored.scenarioId}:${olderStored.version}`);
    }
    return context.json({
      retired: true,
      action: "retire_version",
      scenarioId: stored.scenarioId,
      version: stored.version,
      alsoRetired: retiredOlder.map((candidate) => candidate.version),
      status: stored.status,
      recordedBy: actorId,
      recordedAt: now,
    });
  };

  // Submit a draft for review: records who submitted it and when (on the
  // revision provenance and as a governance marker the approval page reads).
  // Nothing approves by submitting — status stays draft and approval remains
  // the four-gate sign-off, pediatrician rule for child cases included.
  const submitScenarioForReview = async (context: Context<{ Variables: ApiAppVariables }>) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return forbidden(context);
    }
    const scenarioId = context.req.param("scenarioId") ?? "";
    const version = Number(context.req.param("version"));
    if (!Number.isInteger(version) || version < 1) {
      return context.json({ error: "invalid_version" }, 400);
    }
    const body = (await readJsonBody(context)) as { confirm?: unknown };
    if (body.confirm !== true) {
      return context.json({ error: "confirmation_required" }, 400);
    }
    const scenario = await findExactAuthoredScenario(scenarioId, version);
    if (!scenario) {
      return context.json({ error: "authored_scenario_not_found" }, 404);
    }
    if (!persistence.saveAuthoredScenario) {
      return context.json({ error: "authored_scenario_persistence_unavailable" }, 503);
    }
    const actorId = context.get("identity").subject;
    const now = new Date().toISOString();
    let submitted: ScenarioBankRevision<Scenario>;
    try {
      submitted = submitScenarioBankForReview(revisionFromScenario(scenario), { actorId, now });
    } catch (error) {
      if (error instanceof Error && error.message === SCENARIO_BANK_INVALID_TRANSITION_ERROR) {
        return context.json(
          { error: "invalid_lifecycle_transition", reason: "only a draft version can be submitted for review" },
          409,
        );
      }
      throw error;
    }
    const stored = withLifecycleMarker(
      { ...scenario, status: scenarioStatusForLifecycle(submitted.lifecycle) },
      `lifecycle_submit_for_review:${actorId}@${now}`,
    );
    const validation = validateScenario(stored);
    if (!validation.ok) {
      return context.json({ error: "invalid_scenario", details: validation.errors }, 400);
    }
    await persistence.saveAuthoredScenario(stored);
    ctx.adminScenarioOverrides?.delete(`${stored.scenarioId}:${stored.version}`);
    return context.json({
      submitted: true,
      action: "submit_for_review",
      scenarioId: stored.scenarioId,
      version: stored.version,
      status: stored.status,
      recordedBy: actorId,
      recordedAt: now,
    });
  };

  app.post(routeById("submit-scenario-for-review").path, submitScenarioForReview);
  app.post(routeById("retire-scenario-version").path, retireScenarioVersion);
  app.post(routeById("start-new-scenario-version").path, startNewScenarioVersion);
  app.post(routeById("save-authored-scenario").path, saveAuthoredScenario);
  app.post(legacySaveAuthoredScenarioPath, saveAuthoredScenario);
  app.get(routeById("list-authored-scenarios").path, listAuthoredScenarios("admin"));
  app.get(legacySaveAuthoredScenarioPath, listAuthoredScenarios("learner"));
  app.get(routeById("get-authored-scenario").path, getAuthoredScenario("admin"));
  app.get(legacyGetAuthoredScenarioPath, getAuthoredScenario("learner"));
}
