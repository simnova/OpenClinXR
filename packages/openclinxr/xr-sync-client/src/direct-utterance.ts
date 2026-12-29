/**
 * PHY10: the learner free-text box without the sync server.
 *
 * The synced room already mounts its own utterance box + speech capture
 * (encounter-turns.ts); those stay exactly as they are. This box is the
 * direct API path used in authored cases, where no sync room is joined:
 * the typed sentence goes to POST /actor-response (via the caller's submit
 * callback, wired in the shell) for the person addressed by name or role,
 * else the patient. Desktop and headset-safe: a plain DOM input/button in
 * the same parent the synced box uses, with the shell's keyboard shortcuts
 * suppressed while typing.
 */
import { addressTermsForRole, type GazeView, gazedActorId as actorInView, vocativeActorId } from "@xr-sync-client-lib/addressed-actor";
import type { UtteranceBoxDeps, UtteranceBoxElement } from "./encounter-turns.js";

export interface DirectUtteranceCastActor {
  actorId: string;
  role: string;
  displayName?: string | undefined;
}

function addressTermsFor(actor: DirectUtteranceCastActor): string[] {
  const terms = [...addressTermsForRole(actor.role)];
  const displayName = actor.displayName?.trim();
  if (displayName) {
    terms.push(displayName);
    const firstName = displayName.split(/\s+/u)[0];
    if (firstName !== undefined && firstName.length >= 2) terms.push(firstName);
  }
  return terms;
}

/**
 * Who a typed sentence addresses: an explicit name/role vocative first
 * ("Lay2 Relative, ...", "Maria, ...", "Nurse, ..." — exactly one match),
 * then the actor in view, then the patient, then the first cast actor.
 */
export function resolveDirectAddressee(
  text: string,
  cast: readonly DirectUtteranceCastActor[],
  gazedActorId?: string,
): string | undefined {
  if (cast.length === 0) return undefined;
  const vocative = vocativeActorId(
    text,
    cast.map((actor) => ({ actorId: actor.actorId, terms: addressTermsFor(actor) })),
  );
  if (vocative !== undefined) return vocative;
  if (gazedActorId !== undefined && cast.some((actor) => actor.actorId === gazedActorId)) return gazedActorId;
  return cast.find((actor) => actor.role === "patient")?.actorId ?? cast[0]?.actorId;
}

export interface DirectLearnerUtteranceDeps {
  box: UtteranceBoxDeps;
  cast(): readonly DirectUtteranceCastActor[];
  /**
   * Sends the sentence for the addressed actor. PHY12 fix 3: the learner
   * status line never shows technical movement detail — while waiting it
   * shows only "Waiting for reply", on failure one plain sentence, and the
   * movement summary stays in window evidence instead. So submit returns void.
   */
  submit(actorId: string, text: string): Promise<void>;
  /** The learner's view, so a sentence that names nobody goes to the person they look at. */
  gazeView?(): GazeView | undefined;
  /** False while the synced room owns the conversation (its box is the one to use). */
  enabled?(): boolean;
}

export interface DirectLearnerUtteranceHandle {
  input: UtteranceBoxElement;
  button: UtteranceBoxElement;
  caption: UtteranceBoxElement;
  status: UtteranceBoxElement;
}

export function mountDirectLearnerUtteranceBox(deps: DirectLearnerUtteranceDeps): DirectLearnerUtteranceHandle {
  const caption = deps.box.doc.createElement("div");
  caption.id = "direct-learner-caption";
  caption.textContent = "";
  const input = deps.box.doc.createElement("input");
  input.id = "direct-utterance-input";
  input.type = "text";
  input.placeholder = "Type what you say to the patient";
  const button = deps.box.doc.createElement("button");
  button.id = "direct-utterance-send";
  button.textContent = "Say";
  const status = deps.box.doc.createElement("div");
  status.id = "direct-movement-status";
  status.textContent = "";
  deps.box.parent.appendChild(caption);
  deps.box.parent.appendChild(input);
  deps.box.parent.appendChild(button);
  deps.box.parent.appendChild(status);

  let inFlight = false;
  const submit = (): void => {
    if (inFlight) return;
    const text = (input.value ?? "").trim();
    if (text === "" || text.length > 500) return;
    if (deps.enabled !== undefined && !deps.enabled()) {
      status.textContent = "Please use the other conversation box.";
      return;
    }
    const view = deps.gazeView?.();
    const gazed = view === undefined ? undefined : actorInView(view.eye, view.forward, view.actors);
    const actorId = resolveDirectAddressee(text, deps.cast(), gazed);
    if (actorId === undefined || actorId === "") return;
    input.value = "";
    caption.textContent = `You said: ${text}`;
    status.textContent = "Waiting for reply";
    inFlight = true;
    deps
      .submit(actorId, text)
      .then(() => {
        status.textContent = "";
      })
      .catch(() => {
        status.textContent = "The reply failed. Please try again.";
      })
      .finally(() => {
        inFlight = false;
      });
  };
  button.addEventListener("click", submit);
  input.addEventListener("keydown", (event) => {
    event.stopPropagation?.();
    if (event.key !== "Enter" || event.shiftKey === true || event.isComposing === true) return;
    event.preventDefault?.();
    submit();
  });
  return { input, button, caption, status };
}
