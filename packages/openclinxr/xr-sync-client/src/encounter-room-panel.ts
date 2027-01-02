import type { UtteranceBoxDeps, UtteranceBoxElement } from "./encounter-turns.js";
import type { EncounterSnapshot } from "./index.js";

export interface RoomPanel {
  render(snapshot: EncounterSnapshot): void;
  refuse(reason: string, kind?: string): void;
}

const INITIAL_DRAFT_RETRY_MS = 2_000;
const MAX_DRAFT_RETRY_MS = 30_000;

function noteStatusLine(source: string | undefined, chars: number): string {
  if (source === "draft-cut-short") return `Your last text was too long. The last version that fitted was collected, ${chars} characters`;
  return source === "draft" ? `Note auto-collected at time end, ${chars} characters` : `Note accepted, ${chars} characters`;
}

export function mountRoomPanel(box: UtteranceBoxDeps, onTopic: (tag: string) => void, note?: { text(): string; submit(text: string): Promise<{ status: string; reason?: string }>; draft?(text: string): Promise<{ status: string; reason?: string }> }, readOnly = false, nowMs: () => number = Date.now): RoomPanel {
  const panel: UtteranceBoxElement = box.doc.createElement("div");
  panel.id = "room-panel";
  const cast: UtteranceBoxElement = box.doc.createElement("div");
  cast.id = "room-cast";
  cast.textContent = "";
  const topics: UtteranceBoxElement = box.doc.createElement("div");
  topics.id = "room-topics";
  topics.textContent = "";
  const countdown: UtteranceBoxElement = box.doc.createElement("div");
  countdown.id = "room-countdown";
  if (readOnly) countdown.setAttribute?.("class", "label");
  countdown.textContent = "";
  const refusal: UtteranceBoxElement = box.doc.createElement("div");
  refusal.id = "room-refusal";
  const interruption: UtteranceBoxElement = box.doc.createElement("div");
  interruption.id = "room-turn-interruption";
  interruption.textContent = "";
  refusal.textContent = "";
  let phase: string = "";
  let remaining: number = 0;
  let noteButton: UtteranceBoxElement | undefined;
  let noteStatus: UtteranceBoxElement | undefined;
  let draftWarning: UtteranceBoxElement | undefined;
  let noteAccepted = false;
  /** True while the room holds a version of this note that fitted. */
  let draftHeld = false;
  const markNoteAccepted = (): void => {
    noteAccepted = true;
    if (draftWarning) draftWarning.textContent = "";
  };
  let refusalFromNote = false;
  let settledDraft: string | null = "";
  let failedDraft: string | null = null;
  let draftRetryAtMs = 0;
  let draftRetryDelayMs = INITIAL_DRAFT_RETRY_MS;
  let draftEpoch = 0;
  let lastStation: string | undefined;
  let heldDoorwaySeconds = 0;
  let draftInFlight = false;
  let submitSeq = 0;
  /** The station on screen. A reply that lands after the room moved on still belongs to the station it was sent from. */
  let station: { number?: number | undefined; settledSeq: number } = { settledSeq: 0 };
  let earlierFrom: typeof station | undefined;
  let earlierNote: UtteranceBoxElement | undefined;
  const showEarlier = (from: typeof station | undefined, text: string): void => {
    earlierFrom = from;
    if (earlierNote) earlierNote.textContent = text;
  };
  const stationName = (from: typeof station): string => (from.number === undefined ? "The station before" : `Station ${from.number}`);
  let noteBoxElement: UtteranceBoxElement | undefined;
  const resetDraftRetry = (): void => {
    failedDraft = null;
    draftRetryAtMs = 0;
    draftRetryDelayMs = INITIAL_DRAFT_RETRY_MS;
  };
  const deferDraftRetry = (current: string): void => {
    draftRetryDelayMs = failedDraft === current
      ? Math.min(draftRetryDelayMs * 2, MAX_DRAFT_RETRY_MS)
      : INITIAL_DRAFT_RETRY_MS;
    failedDraft = current;
    draftRetryAtMs = nowMs() + draftRetryDelayMs;
    settledDraft = null;
  };
  if (note !== undefined) {
    const noteBox: UtteranceBoxElement = box.doc.createElement("div");
    noteBox.id = "room-note";
    noteBox.textContent = "";
    const submitButton: UtteranceBoxElement = box.doc.createElement("button");
    submitButton.id = "room-note-submit";
    submitButton.type = "button";
    submitButton.textContent = "Submit note";
    submitButton.hidden = true;
    submitButton.disabled = true;
    submitButton.addEventListener("click", () => {
      if (phase !== "note") return;
      // Each click carries an id; a result older than one already applied is dropped, so out-of-order replies leave the newest submit's outcome.
      const id = ++submitSeq;
      const epoch = draftEpoch;
      const from = station;
      void note.submit(note.text()).then((result) => {
        if (id < from.settledSeq) return;
        from.settledSeq = id;
        if (from !== station) {
          if (result.status === "ack") {
            if (earlierFrom === from) showEarlier(undefined, "");
          } else {
            showEarlier(from, `${stationName(from)}: your last note was not accepted${result.reason === undefined ? "" : ` (${result.reason})`}.`);
          }
          return;
        }
        if (result.status === "ack") {
          if (epoch === draftEpoch) markNoteAccepted();
          if (refusalFromNote) { refusal.textContent = ""; refusalFromNote = false; }
        } else if (result.reason !== undefined) {
          showRefusal(result.reason, "note-submit");
        }
      }).catch(() => {
        // No reply (timeout or transport error): same click-id ordering; the server never answered, so no "Not accepted:" prefix and no status change.
        if (id < from.settledSeq) return;
        from.settledSeq = id;
        if (from !== station) {
          showEarlier(from, `${stationName(from)}: the room did not confirm your note, so your last changes may not be saved.`);
          return;
        }
        if (refusal.textContent !== "" && !refusalFromNote) return;
        refusal.textContent = "Note not sent: no reply from the room";
        refusalFromNote = true;
      });
    });
    const status: UtteranceBoxElement = box.doc.createElement("div");
    status.id = "room-note-status";
    status.textContent = "";
    noteBox.appendChild(submitButton);
    noteBox.appendChild(status);
    earlierNote = box.doc.createElement("div");
    earlierNote.id = "room-note-earlier";
    earlierNote.setAttribute?.("role", "alert");
    earlierNote.textContent = "";
    draftWarning = box.doc.createElement("div");
    draftWarning.id = "room-note-warning";
    draftWarning.setAttribute?.("role", "alert");
    draftWarning.textContent = "";
    noteBox.appendChild(draftWarning);
    noteButton = submitButton;
    noteStatus = status;
    noteBoxElement = noteBox;
  }
  panel.appendChild(cast);
  panel.appendChild(topics);
  panel.appendChild(countdown);
  panel.appendChild(interruption);
  if (noteBoxElement !== undefined) panel.appendChild(noteBoxElement);
  panel.appendChild(refusal);
  if (earlierNote !== undefined) panel.appendChild(earlierNote);
  if (!readOnly) box.parent.appendChild(panel);
  else {
    const anchor = box.replayAnchor as (UtteranceBoxElement & { parentNode?: { insertBefore(child: UtteranceBoxElement, ref: UtteranceBoxElement): unknown; firstChild?: UtteranceBoxElement | null } | null }) | undefined;
    const top = box.parent as UtteranceBoxElement & { prepend?(child: UtteranceBoxElement): void };
    const column = anchor?.parentNode;
    if (column) column.insertBefore(panel, column.firstChild ?? anchor as UtteranceBoxElement);
    else if (top.prepend) top.prepend(panel);
    else box.parent.appendChild(panel);
  }
  const buttons = new Map<string, UtteranceBoxElement>();
  let lastOrder: string[] = [];
  const render = (snapshot: EncounterSnapshot): void => {
    const stationChanged = snapshot.stationId !== lastStation;
    if (stationChanged || (phase === "note" && snapshot.phase !== "note")) {
      draftEpoch += 1;
      settledDraft = "";
      resetDraftRetry();
      noteAccepted = false;
      draftHeld = false;
      if (draftWarning) draftWarning.textContent = "";
    }
    phase = snapshot.phase;
    if (stationChanged) {
      // The room counts stations from 0; learners count from 1.
      station = { number: snapshot.stationIndex === undefined ? undefined : snapshot.stationIndex + 1, settledSeq: 0 };
      showEarlier(undefined, "");
      lastStation = snapshot.stationId;
      heldDoorwaySeconds = 0;
    }
    remaining = snapshot.phaseRemainingS ?? 0;
    if (phase === "doorway" && snapshot.stationStarted === false) {
      heldDoorwaySeconds = Math.max(heldDoorwaySeconds, remaining);
      remaining = heldDoorwaySeconds;
    }
    const entries = Object.values(snapshot.actors ?? {}).filter(
      (actor) => actor.displayName !== "" && actor.displayName !== undefined,
    );
    cast.textContent =
      entries.length === 0
        ? ""
        : "Cast: " +
          entries.map((actor) => `${actor.displayName} (${actor.role ?? ""})`).join("; ");
    const menu = snapshot.topicMenu ?? [];
    const order = menu.map((entry) => entry.tag);
    if (order.length !== lastOrder.length || order.some((tag, index) => tag !== lastOrder[index])) {
      topics.textContent = "";
      buttons.clear();
      for (const entry of menu) {
        const button: UtteranceBoxElement = box.doc.createElement("button");
        button.id = "topic-" + entry.tag;
        button.type = "button";
        if (readOnly) {
          button.disabled = true;
        } else {
          button.addEventListener("click", () => onTopic(entry.tag));
        }
        topics.appendChild(button);
        buttons.set(entry.tag, button);
      }
      lastOrder = order;
    }
    for (const entry of menu) {
      const button = buttons.get(entry.tag);
      if (button === undefined) continue;
      const display = entry.labelSource === "tag" ? entry.tag.replaceAll("_", " ") : entry.label;
      button.textContent = (entry.asked ? "✓ " : "") + display;
      button.setAttribute?.("data-asked", String(entry.asked));
      if (button.style !== undefined) button.style.background = entry.asked ? "#2e7d32" : "";
    }
    if (readOnly) {
      countdown.textContent = "Replay";
    } else if (phase === "doorway") {
      countdown.textContent = `Encounter opens in ${remaining} s`;
    } else if (phase === "encounter") {
      countdown.textContent = `Encounter: ${remaining} s left`;
    } else if (phase === "note") {
      countdown.textContent = `Note: ${remaining} s left`;
    } else if (phase === "break") {
      countdown.textContent = `Break: ${remaining} s left`;
    } else if (phase === "closed") {
      countdown.textContent = "Station closed";
    } else {
      countdown.textContent = "";
    }
    interruption.textContent = snapshot.lastTurnInterruption ?? "";
    if (phase === "encounter" || (stationChanged && refusalFromNote)) {
      refusal.textContent = "";
      refusalFromNote = false;
    }
    if (noteButton !== undefined && noteStatus !== undefined) {
      const inWindow = phase === "note";
      noteButton.hidden = !inWindow;
      noteButton.disabled = !inWindow;
      if (inWindow && snapshot.noteStatus === "submitted") markNoteAccepted();
      noteStatus.textContent = snapshot.noteStatus === "submitted" ? noteStatusLine(snapshot.noteSource, snapshot.noteChars ?? 0) : "";
      if (note?.draft !== undefined && phase === "note" && !draftInFlight) {
        const current = note.text();
        const retryBlocked = failedDraft === current && nowMs() < draftRetryAtMs;
        if (current !== settledDraft && !retryBlocked) {
          draftInFlight = true;
          const epoch = draftEpoch;
          void note.draft(current).then((result) => {
            if (epoch !== draftEpoch) return;
            if (result.status === "ack") {
              settledDraft = current;
              draftHeld = true;
              resetDraftRetry();
              if (draftWarning) draftWarning.textContent = "";
            } else if (result.status === "reject" && result.reason !== "draft-rate-limited") {
              settledDraft = current;
              if (result.reason === "invalid-note") draftHeld = false;
              if (result.reason === "note-too-long" && !noteAccepted && note.text().length >= current.length && draftWarning) {
                draftWarning.textContent = draftHeld
                  ? "Your note is too long. Shorten it, or only the last version that fitted will be collected when time runs out."
                  : "Your note is too long to be auto-collected. Shorten it before time runs out.";
              }
            } else {
              deferDraftRetry(current);
            }
          }).catch(() => { if (epoch === draftEpoch) deferDraftRetry(current); }).finally(() => {
            draftInFlight = false;
          });
        }
      }
    }
  };
  const showRefusal = (reason: string, kind?: string): void => {
    refusalFromNote = kind === "note-submit";
    if (reason === "outside-encounter-phase" && phase === "doorway") {
      refusal.textContent = `Not open yet: the encounter opens in ${remaining} s.`;
    } else if (reason === "outside-encounter-phase" && phase !== "" && phase !== "doorway") {
      refusal.textContent = `Not accepted: the station is in the ${phase} phase.`;
    } else {
      refusal.textContent = `Not accepted: ${reason}`;
    }
  };
  // A note-submit reject is shown by the submit's own result (ordered by click id), not by the shared refusal hook.
  const refuse = (reason: string, kind?: string): void => { if (kind !== "note-submit" && kind !== "note-draft") showRefusal(reason, kind); };
  return { render, refuse };
}
