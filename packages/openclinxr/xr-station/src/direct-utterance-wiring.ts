/**
 * PHY12 fix 8: the whole direct-question wiring that used to be packed into
 * one ~1,700-character line in apps/ui-xr/src/main.ts, as a package function
 * taking its dependencies. main.ts keeps only a short readable call handing
 * in the shell's live-turn, dialogue and cue primitives.
 *
 * Fix 7 lives here too: `directUtteranceCast` builds the cast the text box
 * addresses by name. Scenario actors win when the authored case supplies
 * them; otherwise the built bundle's cast is used, carrying each actor's
 * display name so "Lay2 Relative, ..." still reaches the relative.
 */

import type { StationApiClient } from "@xr-station-lib/station-api";
import { sendDirectActorUtterance } from "@xr-station-lib/station-api";
import type { ActorMovementSummary, ValidatedActorMovementClip } from "@xr-station-lib/actor-movement";

export interface DirectUtteranceCastActorInput {
  actorId: string;
  role: string;
  displayName?: string | undefined;
}

export interface DirectUtteranceCastActor {
  actorId: string;
  role: string;
  displayName?: string | undefined;
}

function isCastActor(value: unknown): value is DirectUtteranceCastActorInput {
  return (
    isRecord(value) &&
    typeof value["actorId"] === "string" &&
    typeof value["role"] === "string" &&
    (value["displayName"] === undefined || typeof value["displayName"] === "string")
  );
}

function withDisplayName(actor: DirectUtteranceCastActorInput): DirectUtteranceCastActor {
  const displayName = actor.displayName?.trim();
  return displayName
    ? { actorId: actor.actorId, role: actor.role, displayName }
    : { actorId: actor.actorId, role: actor.role };
}

/**
 * Cast for direct addressing: authored scenario actors when the case
 * supplies any, else the runtime bundle's actors (built bundles carry
 * display names since PHY12 fix 7). No name match falls back to the patient
 * inside resolveDirectAddressee.
 */
export function directUtteranceCast(input: {
  /** The authored case record as the learner app holds it; its `actors` list is read here. */
  scenario?: Readonly<Record<string, unknown>> | undefined;
  bundleActors: readonly DirectUtteranceCastActorInput[];
}): DirectUtteranceCastActor[] {
  const actors: unknown = input.scenario?.["actors"];
  const authored = Array.isArray(actors) ? actors.filter(isCastActor) : [];
  if (authored.length > 0) return authored.map(withDisplayName);
  return input.bundleActors.map(withDisplayName);
}

export interface DirectActorUtteranceSubmitDeps {
  client: () =>
    | Pick<StationApiClient, "requestActorResponse" | "getActorMovement" | "synthesizeActorSpeech">
    | undefined;
  stationRunId: () => string | undefined;
  atSecond: () => number;
  scenarioId: () => string;
  parseLiveTurn: (
    payload: Record<string, unknown>,
  ) => { plan: unknown; execution: unknown } | undefined;
  registerLiveTurn: (plan: unknown, execution: unknown, tag: string) => unknown;
  setDialogueText: (text: string) => void;
  triggerDialogue: (actorId: string, text: string) => void;
  slotForActor: (actorId: string) => unknown;
  attachCues: (slot: unknown, caption: string, scenarioId: string, audioEvents: unknown, recachedMouthCues: unknown) => void;
  onMovement: (movement: ActorMovementSummary) => void;
  /** PHY11: hands a checked clip to the movement player; absent means no player is wired (refused/no_player). */
  playMovementClip?: (input: {
    actorId: string;
    movementId: string | null;
    clip: ValidatedActorMovementClip;
    generation: string;
  }) => { playback: "playing" | "refused"; reason?: string };
  /** PHY11: publishes this turn's case generation so a clip from an older case is refused. */
  setMovementGeneration?: (generation: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function idOf(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

/**
 * The submit callback for the direct utterance box: sends the sentence,
 * plays the reply through the caller's dialogue path, and hands the checked
 * movement summary to evidence (window.__openClinXrActorMovement in the
 * shell) — never to the learner as text (fix 3).
 */
export function createDirectActorUtteranceSubmit(
  deps: DirectActorUtteranceSubmitDeps,
): (actorId: string, text: string) => Promise<void> {
  let latestTurn = 0;
  return async (actorId, text) => {
    const turn = ++latestTurn;
    const client = deps.client();
    const runId = deps.stationRunId();
    if (client === undefined || runId === undefined) {
      throw new Error("direct utterance not connected");
    }
    // PHY11: this turn's case generation. A clip arriving after the run or
    // case changed (or after a newer question replaced this turn) is refused.
    const scenarioIdAtSubmit = deps.scenarioId();
    const generation = `${runId}#${scenarioIdAtSubmit}#${turn}`;
    deps.setMovementGeneration?.(generation);
    const result = await sendDirectActorUtterance({
      client,
      stationRunId: runId,
      actorId,
      text,
      atSecond: deps.atSecond(),
      notice: (message) => deps.setDialogueText(message),
      onMovementClip: ({ actorId: clipActorId, movementId, clip }) => {
        if (turn !== latestTurn || deps.stationRunId() !== runId || deps.scenarioId() !== scenarioIdAtSubmit) {
          return { playback: "refused" as const, reason: "case_changed" };
        }
        if (deps.playMovementClip === undefined) return { playback: "refused" as const, reason: "no_player" };
        return deps.playMovementClip({ actorId: clipActorId, movementId, clip, generation });
      },
      speak: async ({ caption, response }) => {
        const parsed = deps.parseLiveTurn(response as Record<string, unknown>);
        if (parsed) deps.registerLiveTurn(parsed.plan, parsed.execution, "free_text");
        deps.setDialogueText(caption);
        deps.triggerDialogue(actorId, caption);
        try {
          const voice = await client.synthesizeActorSpeech(runId, {
            actorId,
            voiceId: "",
            text: caption,
            atSecond: deps.atSecond(),
          });
          const voiceRecord = isRecord(voice) ? voice : undefined;
          const joined = parsed
            ? deps.parseLiveTurn({ actorTurnPlan: parsed.plan, actorTurnExecution: voiceRecord?.["actorTurnExecution"] })
            : undefined;
          if (
            joined?.execution &&
            parsed &&
            idOf(joined.execution, "planId") === idOf(parsed.plan, "planId") &&
            idOf(joined.execution, "turnId") === idOf(parsed.plan, "turnId")
          ) {
            deps.registerLiveTurn(joined.plan, joined.execution, "free_text");
          }
          const slot = deps.slotForActor(actorId);
          if (isRecord(slot) && slot["activeSpeech"]) {
            deps.attachCues(slot, caption, deps.scenarioId(), voiceRecord?.["audioEvents"], voiceRecord?.["recachedMouthCues"]);
          }
        } catch {
          // Local dialogue already played; voice synth failure must not block the movement receipt.
        }
      },
    });
    // The box is free again once the reply is out; the movement follows on its own,
    // unless a newer question has replaced it.
    void result.movement.then((movement) => {
      if (turn === latestTurn) deps.onMovement(movement);
    });
  };
}
