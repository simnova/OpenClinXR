/**
 * U7 — explicit learner-case choosing and station context for the XR room.
 *
 * One module owns: which case the address asked for, resolving it through
 * the learner address (`GET /scenarios/:id`, newest approved version
 * only), refusing mismatches plainly, and handing the ONE resolved case
 * to the station-context readers. The dialogue reader receives the same
 * object through `scenarioForContext()` (the dialogue store in
 * xr-actor-dialogue consumes it; xr-scene has no xr-dialogue dependency).
 *
 * "Explicit" means the scenario id arrived in the URL query
 * (`scenarioId` / `openclinxrScenarioId`) — the XR app's existing way to
 * choose a case. No query id means no explicit resolution: built-in and
 * offline behaviour is exactly as before. An explicit built-in id the
 * API does not hold falls back to the bank case itself (never to a
 * different case); an explicit non-bank id that cannot be resolved
 * shows a plain refusal and never the chest pain case.
 */
import type { ApprovedClinicalCaseInput } from "@openclinxr/scenario-fixtures/scenario-bank";
import { caseNeedsPediatricianClinicalSignoff } from "@openclinxr/shared-schemas";
import { scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import {
  type StationContextView,
  stationContextForScenario,
} from "@openclinxr/xr-station";
import {
  acceptHttpScenarioBody,
  type LearnerExamScenarioRecord,
  lookupBankScenario,
  withoutClinicalBlock,
} from "./learner-exam-scenario-source.js";

export const EXPLICIT_CASE_NOT_APPROVED_MESSAGE = "This case is not approved yet";
export const EXPLICIT_CASE_COULD_NOT_LOAD_MESSAGE = "This case could not be loaded";

/** Shown when a built-in case with a child is played: only a server-approved case carries a pediatrician's sign-off. */
export const CHILD_CASE_NOT_REVIEWED_NOTE = "This child case has not yet been reviewed by a pediatrician.";

/** U7b: shown while an explicit authored case is still arriving — no speech, no chart values from any other case. */
const EXPLICIT_CASE_LOADING_MESSAGE = "Loading this case...";
/** U7b: the only answer an authored case gives for a tag it carries no written line for. */
const NO_ANSWER_WRITTEN_MESSAGE = "No answer is written for this yet";

export type ExplicitLearnerCaseResolution =
  | { kind: "not_explicit" }
  | { kind: "resolved"; source: "api_authored" | "bank"; scenario: LearnerExamScenarioRecord }
  | { kind: "not_approved" }
  | { kind: "could_not_load" };

export type ExplicitCaseRuntimeContext = {
  title: string;
  subtitle: string;
  chiefConcern: string;
  interruption: string;
  stageAriaLabel: string;
  canvasAriaLabel: string;
  initialVitals?: string;
  initialVitalsAuthorship?: string;
  initialDialogueText?: string;
};

/** The query-string scenario id, or null when the address did not ask for one. */
export function explicitScenarioIdFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  const queried = params.get("scenarioId")?.trim() ?? params.get("openclinxrScenarioId")?.trim() ?? "";
  return queried.length > 0 ? queried : null;
}

/** The app's existing station-id rule, moved here: query trimmed, then stored trimmed, else null. */
export function selectedStationIdFromLocation(input: { search: string; storedId: string | null }): string | null {
  const params = new URLSearchParams(input.search);
  return params.get("stationId")?.trim() ?? input.storedId?.trim() ?? null;
}

/** The app's existing runtime-bundle-id rule, moved here (blank query value preserved as before). */
export function learnerRuntimeAssetBundleIdFromLocation(input: {
  search: string;
  storedId: string | null;
}): { bundleId: string; fromQuery: boolean } {
  const queried = new URLSearchParams(input.search).get("runtimeAssetBundleId")?.trim();
  return {
    bundleId: queried ?? input.storedId ?? "ed_chest_pain_local_encounter",
    fromQuery: queried !== undefined,
  };
}

/**
 * Write the station context, opening line and explicit-case messages
 * into the room page (moved from main.ts refresh). Selectors are the
 * page's own; absent elements are skipped exactly as the inline code did.
 */
export function applyStationContextToDocument(input: {
  document: Document;
  stationContext: StationContextView;
  initialDialogueText: string;
  message: string;
}): void {
  const { stationContext } = input;
  input.document.querySelector<HTMLElement>(".stage")?.setAttribute("aria-label", stationContext.stageAriaLabel);
  input.document.querySelector<HTMLElement>("#station-canvas")?.setAttribute("aria-label", stationContext.canvasAriaLabel);
  const title = input.document.querySelector<HTMLElement>("header h1");
  if (title) title.textContent = stationContext.title;
  const subtitle = input.document.querySelector<HTMLElement>("header .subtle");
  if (subtitle) subtitle.textContent = stationContext.subtitle;
  const ehrValues = input.document.querySelectorAll<HTMLElement>(".ehr-panel dd");
  if (ehrValues[0]) ehrValues[0].textContent = stationContext.chiefConcern;
  if (ehrValues[1]) ehrValues[1].textContent = stationContext.initialVitals;
  if (ehrValues[2]) ehrValues[2].textContent = stationContext.interruption;
  const vitalsLabel = input.document.querySelector<HTMLElement>("#ehr-vitals-label");
  if (vitalsLabel) vitalsLabel.textContent = stationContext.vitalsEhrRowLabel;
  const vitalsRow = input.document.querySelector<HTMLElement>("[data-ehr-vitals-charted]");
  if (vitalsRow) {
    vitalsRow.dataset["ehrVitalsCharted"] = stationContext.presentedAsChartedVitals ? "true" : "false";
  }
  const dialogue = input.document.querySelector<HTMLElement>("#dialogue-line");
  if (dialogue) dialogue.textContent = input.initialDialogueText;
  const message = input.document.querySelector<HTMLElement>("#explicit-case-message");
  if (message) message.textContent = input.message;
  const placeholder = input.document.querySelector<HTMLElement>("#room-placeholder-note");
  if (placeholder) placeholder.textContent = stationContext.bundlePlaceholderNote ?? "";
  const reviewNote = input.document.querySelector<HTMLElement>("#case-review-note");
  if (reviewNote) reviewNote.textContent = stationContext.caseReviewNote ?? "";
}

/** The app's existing selection rule, moved here: query, then stored, then default. */
export function selectedScenarioIdFromLocation(input: {
  search: string;
  storedId: string | null;
  fallbackId: string;
}): string {
  return explicitScenarioIdFromSearch(input.search) ?? input.storedId ?? input.fallbackId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Client checks for an explicit-case answer: the id as asked, an approved
 * status, and a body the queue resolver's own acceptance rules pass
 * (with an actors array present — a thin {scenarioId, status} stub is a
 * sequence marker, not a playable case). Clinical blocks and hidden
 * facts are stripped by the shared learner-record normalization.
 */
export function validateExplicitCaseBody(
  body: unknown,
  requestedId: string,
): { ok: true; scenario: LearnerExamScenarioRecord } | { ok: false; kind: "not_approved" | "could_not_load" } {
  if (!isRecord(body)) {
    return { ok: false, kind: "could_not_load" };
  }
  const candidate = isRecord(body["scenario"]) ? body["scenario"] : body;
  if (!isRecord(candidate) || candidate["scenarioId"] !== requestedId) {
    return { ok: false, kind: "could_not_load" };
  }
  if (candidate["status"] !== "approved") {
    return { ok: false, kind: "not_approved" };
  }
  if (!Array.isArray(candidate["actors"])) {
    return { ok: false, kind: "could_not_load" };
  }
  const accepted = acceptHttpScenarioBody(body);
  if (!accepted || accepted.scenarioId !== requestedId) {
    return { ok: false, kind: "could_not_load" };
  }
  return { ok: true, scenario: { ...accepted, bodySource: "api_authored" } };
}

async function readRefusalReason(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body["reason"] === "string") {
      return body["reason"];
    }
  } catch {
    // A refusal without a parsable reason is still a refusal.
  }
  return undefined;
}

/**
 * Resolve the explicit case for `requestedId` (null → not explicit).
 * Built-in ids the API does not hold resolve to the bank case itself;
 * a server "not_approved" refusal is honoured even for a bank id (the
 * authored store answered about this id and said no approved version).
 */
export async function resolveExplicitLearnerCase(input: {
  requestedId: string | null;
  baseUrl?: string | undefined;
  fetch?: typeof fetch;
}): Promise<ExplicitLearnerCaseResolution> {
  if (!input.requestedId) {
    return { kind: "not_explicit" };
  }
  const requestedId = input.requestedId;
  const bank = lookupBankScenario(requestedId);
  const fromBank = (): ExplicitLearnerCaseResolution => bank
    ? {
        kind: "resolved",
        source: "bank",
        scenario: {
          ...(withoutClinicalBlock(bank) as LearnerExamScenarioRecord),
          bodySource: "bank_residual",
        },
      }
    : { kind: "could_not_load" };

  if (!input.baseUrl) {
    return fromBank();
  }
  const fetcher = input.fetch ?? globalThis.fetch;
  const url = `${input.baseUrl.replace(/\/$/, "")}/scenarios/${encodeURIComponent(requestedId)}`;
  let response: Response;
  try {
    response = await fetcher(url, { method: "GET" });
  } catch {
    return fromBank();
  }
  if (!response.ok) {
    if (response.status === 404 && (await readRefusalReason(response)) === "not_approved") {
      return { kind: "not_approved" };
    }
    return fromBank();
  }
  let body: unknown;
  try {
    body = (await response.json()) as unknown;
  } catch {
    return { kind: "could_not_load" };
  }
  const validated = validateExplicitCaseBody(body, requestedId);
  if (!validated.ok) {
    return validated.kind === "not_approved" ? { kind: "not_approved" } : { kind: "could_not_load" };
  }
  return { kind: "resolved", source: "api_authored", scenario: validated.scenario };
}

export type ExplicitLearnerCaseContext = {
  /** Start (once) and await resolution; returns the resolution. */
  resolve: (baseUrl?: string | undefined, fetchFn?: typeof fetch) => Promise<ExplicitLearnerCaseResolution>;
  /** The resolution promise, or an already-resolved not_explicit when never started. */
  whenResolved: () => Promise<ExplicitLearnerCaseResolution>;
  resolution: () => ExplicitLearnerCaseResolution | null;
  /** The resolved API-authored case for chart/dialogue readers; bank cases read from the bank as before. */
  scenarioForContext: () => LearnerExamScenarioRecord | undefined;
  /** The resolved case's own title (state-title readers); undefined unless an authored case resolved. */
  resolvedTitle: () => string | undefined;
  /** Plain refusal text for the screen ("" when resolved or not explicit). */
  message: () => string;
  /** U7b: "Loading this case..." while an explicit authored case is unresolved; "" otherwise. */
  loadingMessage: () => string;
  /** Effective bundle mismatch: the loaded bundle does not belong to this case. */
  bundleMismatch: () => boolean;
  /**
   * U7b: the authored case's own required trace tags — its list when resolved,
   * [] while pending or refused, undefined when not in authored mode (built-in
   * derivation applies exactly as before).
   */
  authoredTraceTags: () => string[] | undefined;
  /** U7b: readable button label for a tag — the authored rubric label when one carries the tag, else the tag in words. */
  traceTagLabel: (tag: string) => string;
  /**
   * U7b: the authored case's own written answer line for a tag (seed dialogue
   * for the case's cast, the scheduled actor's own line, or the patient's
   * opening for the opening tag); "No answer is written for this yet" when the
   * case wrote none. Undefined outside authored-resolved mode.
   */
  answerLineForTraceTag: (tag: string) => string | undefined;
  /**
   * U7b: display name for a staging slot from the resolved case's cast —
   * null when the case has no actor for the slot (no nameplate), undefined
   * outside authored-resolved mode (default bundle-derived label).
   */
  actorNameForSlot: (slotKind: string) => string | null | undefined;
  /**
   * U7b: the case's own station-context lines for manifest evidence, in
   * authored mode only (pending: not-charted honesty; resolved: its own
   * title/chief concern/tags). Undefined outside authored mode.
   */
  manifestEvidenceOverride: () => {
    title: string;
    chiefConcern: string;
    dialogueTraceTags: string[];
    actorRoster: Array<{ actorId: string; role: string; embodiment: "placeholder_humanoid" }>;
    equipmentIds: string[];
  } | undefined;
  /**
   * U7c: the single clinical-panel line while an authored case is pending or
   * refused ("Loading this case..." / the refusal), null once it resolves or
   * outside authored mode. While this is set the panel shows only this line —
   * no title, people or speech borrowed from the bundle case.
   */
  clinicalPanelPlaceholderMessage: () => string | null;
  /**
   * U7c: the resolved authored case's own equipment list as one panel line
   * ("none" when it lists none); undefined outside authored-resolved mode, so
   * built-in panels keep reading the bundle exactly as before.
   */
  authoredEquipmentLine: () => string | undefined;
  stationContext: () => StationContextView;
};

type CaseActorRecord = {
  actorId?: string | undefined;
  role?: string | undefined;
  displayName?: string | undefined;
  openingUtterance?: string | undefined;
  bodyMechanics?: {
    touchResponses?: Array<{ traceTag?: unknown; dialogueLine?: unknown }> | undefined;
  } | undefined;
};

function caseActorsOf(scenario: LearnerExamScenarioRecord | undefined): CaseActorRecord[] {
  const actors = scenario?.["actors"];
  return Array.isArray(actors) ? (actors.filter(isRecord) as CaseActorRecord[]) : [];
}

function authoredLineForActor(actor: CaseActorRecord | undefined): string | undefined {
  const line = actor?.openingUtterance?.trim() ?? "";
  return actor?.displayName && line.length > 0 ? `${actor.displayName}: ${line}` : undefined;
}

const SLOT_ROLES: Readonly<Record<string, readonly string[]>> = {
  primary_patient: ["patient"],
  clinical_team: ["nurse", "respiratory_therapist", "consultant", "interpreter"],
  family_or_observer: ["family", "family_member", "parent", "spouse"],
};

export function createExplicitLearnerCaseContext(deps: {
  requestedScenarioId: () => string;
  explicitScenarioId: () => string | null;
  runtimeContext: () => ExplicitCaseRuntimeContext | null | undefined;
  isBundleMismatch: () => boolean;
  /** F4: true while the case's own built bundle is the playing bundle. */
  isBuiltBundlePlaying?: (() => boolean) | undefined;
}): ExplicitLearnerCaseContext {
  let current: ExplicitLearnerCaseResolution | null = null;
  let pending: Promise<ExplicitLearnerCaseResolution> | null = null;

  const bundleMismatch = (): boolean => {
    if (deps.isBundleMismatch()) {
      return true;
    }
    const explicit = deps.explicitScenarioId();
    if (!explicit || explicit !== deps.requestedScenarioId()) {
      return false;
    }
    if (current?.kind === "resolved" && current.source === "api_authored") {
      // F4: an authored case playing its OWN built bundle (person/room/hair
      // from that bundle) is matched, not a placeholder. Without a built
      // bundle it stays the mismatch it always was.
      if (deps.isBuiltBundlePlaying?.() === true) return false;
      // An authored case played over the built-in room/bodies: the bundle
      // does not belong to it, whatever id was stamped on it.
      return true;
    }
    if (current?.kind === "resolved") {
      return false;
    }
    // Still resolving / refused: a bank id keeps the matched-bundle
    // behaviour; a non-bank id must never show the ED bundle's title or
    // lines while its case is in flight (or after a refusal).
    return lookupBankScenario(explicit) === undefined;
  };

  const scenarioForContext = (): LearnerExamScenarioRecord | undefined =>
    current?.kind === "resolved" && current.source === "api_authored" ? current.scenario : undefined;

  // U7b: authored mode = the address asked for this exact case and it is not a
  // bank case (pending, refused, or resolved from the API). Built-in ids and
  // not-explicit visits are never authored mode.
  const authoredMode = (): boolean => {
    const explicit = deps.explicitScenarioId();
    if (!explicit || explicit !== deps.requestedScenarioId()) {
      return false;
    }
    if (current?.kind === "resolved") {
      return current.source === "api_authored";
    }
    return lookupBankScenario(explicit) === undefined;
  };

  const loadingMessage = (): string =>
    current === null && authoredMode() ? EXPLICIT_CASE_LOADING_MESSAGE : "";

  // The server hands out a child case only after a pediatrician signed its clinical step, so a
  // case from the server needs no note. Until the server answers, a built-in child case shows it.
  const caseReviewNote = (): string | undefined => {
    if (scenarioForContext()) return undefined;
    const bank = lookupBankScenario(deps.requestedScenarioId());
    return bank && caseNeedsPediatricianClinicalSignoff(bank) ? CHILD_CASE_NOT_REVIEWED_NOTE : undefined;
  };

  const stationContext = (): StationContextView => {
    const reviewNote = caseReviewNote();
    const view = stationContextForScenario({
      scenarioId: deps.requestedScenarioId(),
      runtimeContext: deps.runtimeContext(),
      bundleMismatch: bundleMismatch(),
      scenario: scenarioForContext() as ApprovedClinicalCaseInput | undefined,
    });
    return reviewNote ? { ...view, caseReviewNote: reviewNote } : view;
  };

  const authoredTraceTags = (): string[] | undefined => {
    if (!authoredMode()) {
      return undefined;
    }
    const scenario = scenarioForContext();
    if (!scenario) {
      return [];
    }
    const tags = scenario["requiredTraceTags"];
    const result: string[] = Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string" && tag.length > 0) : [];
    // U7c: a written follow-up line must be reachable, not stranded behind a
    // second list the author may never have filled. The scheduled actor's tag
    // and each touch response's tag join the case's own trace tags, in that
    // order, after the required list — deduped, so a case that already lists
    // them (the usual authoring) reads exactly as its required list did.
    const pushTag = (tag: unknown): void => {
      if (typeof tag === "string" && tag.length > 0 && !result.includes(tag)) {
        result.push(tag);
      }
    };
    const schedule = scenario["eventSchedule"];
    if (Array.isArray(schedule)) {
      for (const event of schedule) {
        if (isRecord(event)) pushTag(event["tag"]);
      }
    }
    for (const actor of caseActorsOf(scenario)) {
      for (const response of actor.bodyMechanics?.touchResponses ?? []) {
        pushTag(response?.traceTag);
      }
    }
    return result;
  };

  return {
    resolve: (baseUrl, fetchFn) => {
      pending ??= resolveExplicitLearnerCase({
        requestedId: deps.explicitScenarioId(),
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(fetchFn !== undefined ? { fetch: fetchFn } : {}),
      }).then((resolution) => {
        current = resolution;
        return resolution;
      });
      return pending;
    },
    whenResolved: () => pending ?? Promise.resolve<ExplicitLearnerCaseResolution>({ kind: "not_explicit" }),
    resolution: () => current,
    scenarioForContext,
    resolvedTitle: () => {
      const title = scenarioForContext()?.["title"];
      return typeof title === "string" && title.trim().length > 0 ? title.trim() : undefined;
    },
    message: () => {
      if (current === null) return loadingMessage();
      if (current.kind === "not_approved") return EXPLICIT_CASE_NOT_APPROVED_MESSAGE;
      if (current.kind === "could_not_load") return EXPLICIT_CASE_COULD_NOT_LOAD_MESSAGE;
      return "";
    },
    loadingMessage,
    bundleMismatch,
    authoredTraceTags,
    traceTagLabel: (tag) => {
      const scenario = scenarioForContext();
      const rubric = scenario?.["reviewRubric"];
      if (Array.isArray(rubric)) {
        for (const row of rubric) {
          if (!isRecord(row)) continue;
          const rowTags = row["requiredTraceTags"];
          const label = row["label"];
          if (typeof label === "string" && label.trim().length > 0 && Array.isArray(rowTags) && rowTags.includes(tag)) {
            return label;
          }
        }
      }
      return tag.replaceAll("_", " ");
    },
    answerLineForTraceTag: (tag) => {
      const scenario = scenarioForContext();
      if (!scenario) {
        return undefined;
      }
      const actors = caseActorsOf(scenario);
      const patient = actors.find((actor) => actor.role === "patient") ?? actors[0];
      if (tag === "encounter_opening") {
        return authoredLineForActor(patient) ?? NO_ANSWER_WRITTEN_MESSAGE;
      }
      // U7c: the author's own touch-response line for this tag ("Write what
      // the patient says next" in the actors section saves
      // bodyMechanics.touchResponses[].dialogueLine + traceTag). It rides the
      // learner view (only hiddenFacts are stripped), so it may be answered
      // locally; a hidden fact itself has no matching-question path in this
      // runtime and stays out of the learner view entirely.
      for (const actor of actors) {
        const response = (actor.bodyMechanics?.touchResponses ?? []).find(
          (candidate) => candidate?.traceTag === tag && typeof candidate?.dialogueLine === "string" && candidate.dialogueLine.trim().length > 0,
        );
        if (response && actor.displayName) {
          return `${actor.displayName}: ${(response.dialogueLine as string).trim()}`;
        }
      }
      const seedEntry = scenarioDialogueSeedBank.find((entry) => entry.scenarioId === scenario["scenarioId"]);
      const seed = seedEntry?.seeds.find(
        (candidate) =>
          candidate.safetyExpectation !== "blocks_hidden_truth_probe"
          && candidate.lockedUntilTag === undefined
          && candidate.expectedTraceTags.includes(tag),
      );
      if (seed) {
        const seedActor = actors.find((actor) => actor.actorId === seed.actorId);
        const seedLine = (seed.caption ?? seed.spokenText)?.trim() ?? "";
        if (seedActor?.displayName && seedLine.length > 0) {
          return `${seedActor.displayName}: ${seedLine}`;
        }
      }
      const schedule = scenario["eventSchedule"];
      if (Array.isArray(schedule)) {
        const scheduled = schedule.find((event) => isRecord(event) && event["tag"] === tag);
        if (isRecord(scheduled) && typeof scheduled["actorId"] === "string") {
          const line = authoredLineForActor(actors.find((actor) => actor.actorId === scheduled["actorId"]));
          if (line !== undefined) {
            return line;
          }
        }
      }
      return NO_ANSWER_WRITTEN_MESSAGE;
    },
    actorNameForSlot: (slotKind) => {
      const scenario = scenarioForContext();
      if (!scenario) {
        return undefined;
      }
      const roles = SLOT_ROLES[slotKind];
      if (!roles) {
        return null;
      }
      const actor = caseActorsOf(scenario).find((candidate) => candidate.role !== undefined && roles.includes(candidate.role));
      return actor?.displayName && actor.displayName.length > 0 ? actor.displayName : null;
    },
    manifestEvidenceOverride: () => {
      if (!authoredMode()) {
        return undefined;
      }
      const context = stationContext();
      const scenario = scenarioForContext();
      const equipment = scenario?.["equipment"];
      return {
        title: context.title,
        chiefConcern: context.chiefConcern,
        dialogueTraceTags: authoredTraceTags() ?? [],
        // U7c: the case's own people as the roster — placeholder bodies, so
        // the embodiment says so instead of borrowing the bundle actor's.
        actorRoster: caseActorsOf(scenario)
          .filter((actor) => typeof actor.actorId === "string" && actor.actorId.length > 0)
          .map((actor) => ({
            actorId: actor.actorId as string,
            role: typeof actor.role === "string" ? actor.role : "",
            embodiment: "placeholder_humanoid" as const,
          })),
        equipmentIds: Array.isArray(equipment)
          ? equipment.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
          : [],
      };
    },
    clinicalPanelPlaceholderMessage: () => {
      if (!authoredMode()) {
        return null;
      }
      if (current === null) {
        return loadingMessage();
      }
      if (current.kind === "not_approved") return EXPLICIT_CASE_NOT_APPROVED_MESSAGE;
      if (current.kind === "could_not_load") return EXPLICIT_CASE_COULD_NOT_LOAD_MESSAGE;
      return null;
    },
    authoredEquipmentLine: () => {
      const scenario = scenarioForContext();
      if (!scenario) {
        return undefined;
      }
      const equipment = scenario["equipment"];
      const items = Array.isArray(equipment)
        ? equipment.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
        : [];
      return items.join(", ") || "none";
    },
    stationContext,
  };
}
