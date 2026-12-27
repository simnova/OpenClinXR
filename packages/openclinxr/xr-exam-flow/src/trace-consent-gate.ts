/**
 * Learner trace-recording consent gate (CON-PRIV-02).
 *
 * No learner session starts and no live synced room is joined until the
 * learner accepts trace recording. Acceptance is a real click on the
 * dialog's Accept button, or a one-shot sessionStorage token carried from
 * the previous station when the app itself navigated there. Decline never
 * resolves the gate: nothing starts on this page load, and reloading asks
 * again.
 */

/** Dialog copy. pending legal/compliance review */
export const TRACE_CONSENT_COPY = {
  heading: "Consent",
  body: "Record trace events. Required for review, scoring and debrief.",
  scope: "This choice covers trace events only.",
  accept: "Accept",
  decline: "Decline",
  declined: "Consent declined. The station has not started.",
} as const;

/** One-shot carry-over token key (sessionStorage only, never localStorage). */
export const TRACE_CONSENT_CARRY_TOKEN_KEY = "openclinxr.traceConsentCarry.v1";

export type TraceConsentGateEvent = { preventDefault?: () => void };

export type TraceConsentElement = {
  textContent: string | null;
  hidden?: boolean;
  type?: string;
  appendChild(child: TraceConsentElement): unknown;
  addEventListener(type: string, listener: (event: TraceConsentGateEvent) => void): void;
  setAttribute(name: string, value: string): void;
  focus?: () => void;
};

export type TraceConsentDialogElement = TraceConsentElement & {
  open: boolean;
  showModal(): void;
  close(): void;
};

export type TraceConsentDocumentLike = {
  createElement(tag: string): TraceConsentElement;
  body: TraceConsentElement;
};

export type TraceConsentStorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type TraceConsentGateOptions = {
  document: TraceConsentDocumentLike;
  storage: TraceConsentStorageLike | null | undefined;
  search: string;
  /** True when an API base URL is configured for this page. */
  hasApi: boolean;
  examRunId: string;
  scenarioId: string;
};

export type TraceConsentGate = {
  /**
   * Resolves `true` after an actual acceptance. Resolves `false` when the
   * consent step does not apply to this page. Stays pending while waiting
   * and after a decline.
   */
  whenResolved(): Promise<boolean>;
  /** True only after an actual acceptance (click or matching carry token). */
  isAccepted(): boolean;
  /** The step applies and consent is not accepted. Remains true after a decline. */
  isPending(): boolean;
  /**
   * When accepted, write the one-shot token for the next station of this
   * exam run. Writes nothing without acceptance.
   */
  carryTo(nextScenarioId: string): void;
};

export function createTraceConsentGate(options: TraceConsentGateOptions): TraceConsentGate {
  const params = new URLSearchParams(options.search);
  const replayOrLobby = params.get("encounterReplayStation") !== null
    || params.get("encounterReviewLobby") === "1";
  const liveRoom = !replayOrLobby && Boolean(params.get("encounterSync"));
  const applies = !replayOrLobby && (options.hasApi || liveRoom);

  let accepted = false;
  let resolveGate: (value: boolean) => void = () => undefined;
  const resolved = new Promise<boolean>((resolve) => {
    resolveGate = resolve;
  });
  if (!applies) resolveGate(false);

  // The carry token is always read and deleted on load; it counts as
  // acceptance only when both ids match exactly. Any storage error asks again.
  if (readCarryToken(options.storage, options.examRunId, options.scenarioId) && applies) {
    accepted = true;
    resolveGate(true);
  }

  if (applies && !accepted) {
    showConsentDialog(options.document, () => {
      accepted = true;
      resolveGate(true);
    });
  }

  return {
    whenResolved: () => resolved,
    isAccepted: () => accepted,
    isPending: () => applies && !accepted,
    carryTo: (nextScenarioId: string) => {
      if (!accepted) return;
      try {
        options.storage?.setItem(
          TRACE_CONSENT_CARRY_TOKEN_KEY,
          JSON.stringify({ examRunId: options.examRunId, scenarioId: nextScenarioId }),
        );
      } catch {
        // Storage unavailable: the next page load simply asks again.
      }
    },
  };
}

function readCarryToken(
  storage: TraceConsentStorageLike | null | undefined,
  examRunId: string,
  scenarioId: string,
): boolean {
  if (!storage) return false;
  let raw: string | null;
  try {
    raw = storage.getItem(TRACE_CONSENT_CARRY_TOKEN_KEY);
  } catch {
    return false;
  }
  try {
    storage.removeItem(TRACE_CONSENT_CARRY_TOKEN_KEY);
  } catch {
    return false;
  }
  if (raw === null) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
    const record = parsed as { examRunId?: unknown; scenarioId?: unknown };
    return record.examRunId === examRunId && record.scenarioId === scenarioId;
  } catch {
    return false;
  }
}

function showConsentDialog(doc: TraceConsentDocumentLike, onAccept: () => void): void {
  const dialog = doc.createElement("dialog") as TraceConsentDialogElement;
  dialog.setAttribute("closedby", "none");
  dialog.setAttribute("aria-label", TRACE_CONSENT_COPY.heading);
  dialog.setAttribute("class", "trace-consent-dialog");

  const heading = doc.createElement("h2");
  heading.setAttribute("tabindex", "-1");
  heading.textContent = TRACE_CONSENT_COPY.heading;
  const body = doc.createElement("p");
  body.textContent = TRACE_CONSENT_COPY.body;
  const scope = doc.createElement("p");
  scope.textContent = TRACE_CONSENT_COPY.scope;
  const declinedMessage = doc.createElement("p");
  declinedMessage.setAttribute("role", "status");
  declinedMessage.textContent = "";

  const actions = doc.createElement("div");
  actions.setAttribute("class", "trace-consent-actions");
  const acceptButton = doc.createElement("button");
  acceptButton.type = "button";
  acceptButton.textContent = TRACE_CONSENT_COPY.accept;
  const declineButton = doc.createElement("button");
  declineButton.type = "button";
  declineButton.textContent = TRACE_CONSENT_COPY.decline;
  actions.appendChild(acceptButton);
  actions.appendChild(declineButton);

  dialog.appendChild(heading);
  dialog.appendChild(body);
  dialog.appendChild(scope);
  dialog.appendChild(declinedMessage);
  dialog.appendChild(actions);
  doc.body.appendChild(dialog);

  let settled = false;
  let declined = false;
  const openDialog = (): void => {
    dialog.showModal();
    // showModal() would otherwise focus Accept, the first focusable control,
    // so an early Enter/Space could accept. Focus the heading instead.
    heading.focus?.();
  };
  acceptButton.addEventListener("click", () => {
    if (declined) return;
    settled = true;
    onAccept();
    try {
      dialog.close();
    } catch {
      // Already closed; acceptance above is what counts.
    }
  });
  declineButton.addEventListener("click", () => {
    declined = true;
    declinedMessage.textContent = TRACE_CONSENT_COPY.declined;
    actions.hidden = true;
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault?.();
  });
  dialog.addEventListener("close", () => {
    // An unexpected close (for example a second Escape in Chromium) is not
    // a choice: reopen so the learner must still Accept or Decline.
    if (settled || dialog.open) return;
    try {
      openDialog();
    } catch {
      // The dialog could not be reopened; the gate stays pending regardless.
    }
  });
  openDialog();
}
