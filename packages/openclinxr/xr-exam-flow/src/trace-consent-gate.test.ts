import { describe, expect, it } from "vitest";
import {
  createTraceConsentGate,
  TRACE_CONSENT_CARRY_TOKEN_KEY,
  TRACE_CONSENT_COPY,
  type TraceConsentGate,
  type TraceConsentGateOptions,
} from "./trace-consent-gate.js";

type FakeListener = (event: { preventDefault?: () => void }) => void;

class FakeElement {
  textContent: string | null = "";
  hidden = false;
  type = "";
  open = false;
  showModalCalls = 0;
  closeCalls = 0;
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  listeners = new Map<string, FakeListener[]>();

  constructor(readonly tag: string) {}

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  addEventListener(type: string, fn: FakeListener): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(fn);
    this.listeners.set(type, existing);
  }

  dispatch(type: string, event: { preventDefault?: () => void } = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }

  click(): void {
    this.dispatch("click");
  }

  showModal(): void {
    this.open = true;
    this.showModalCalls += 1;
  }

  close(): void {
    this.closeCalls += 1;
    if (!this.open) return;
    this.open = false;
    this.dispatch("close");
  }

  descendants(): FakeElement[] {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }

  findByText(text: string): FakeElement | undefined {
    return this.descendants().find((el) => el.textContent === text);
  }
}

class FakeDocument {
  body = new FakeElement("body");
  created: FakeElement[] = [];

  createElement(tag: string): FakeElement {
    const el = new FakeElement(tag);
    this.created.push(el);
    return el;
  }

  dialog(): FakeElement | undefined {
    return this.created.find((el) => el.tag === "dialog");
  }
}

class FakeStorage {
  values = new Map<string, string>();
  throwing = false;

  getItem(key: string): string | null {
    if (this.throwing) throw new Error("storage unavailable");
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.throwing) throw new Error("storage unavailable");
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    if (this.throwing) throw new Error("storage unavailable");
    this.values.delete(key);
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

async function expectPending(gate: TraceConsentGate): Promise<void> {
  let settled: boolean | null = null;
  void gate.whenResolved().then((value) => {
    settled = value;
  });
  await flush();
  expect(settled).toBeNull();
}

function makeGate(overrides: Partial<TraceConsentGateOptions> = {}) {
  const doc = new FakeDocument();
  const storage = new FakeStorage();
  const gate = createTraceConsentGate({
    document: doc,
    storage,
    search: "",
    hasApi: true,
    examRunId: "exam_run_001",
    scenarioId: "scenario_a",
    ...overrides,
  });
  return { gate, doc, storage };
}

describe("createTraceConsentGate dialog", () => {
  it("stays pending until Accept, then resolves true and closes", async () => {
    const { gate, doc } = makeGate();
    const dialog = doc.dialog();
    expect(dialog).toBeDefined();
    if (!dialog) return;
    expect(gate.isPending()).toBe(true);
    expect(gate.isAccepted()).toBe(false);
    await expectPending(gate);

    expect(dialog.attributes.get("closedby")).toBe("none");
    expect(dialog.attributes.get("aria-label")).toBe(TRACE_CONSENT_COPY.heading);
    expect(dialog.findByText(TRACE_CONSENT_COPY.heading)?.tag).toBe("h2");
    expect(dialog.findByText(TRACE_CONSENT_COPY.heading)?.attributes.get("tabindex")).toBe("-1");
    expect(dialog.findByText(TRACE_CONSENT_COPY.body)).toBeDefined();
    expect(dialog.findByText(TRACE_CONSENT_COPY.scope)).toBeDefined();
    const accept = dialog.findByText(TRACE_CONSENT_COPY.accept);
    const decline = dialog.findByText(TRACE_CONSENT_COPY.decline);
    expect(accept?.type).toBe("button");
    expect(decline?.type).toBe("button");
    expect(dialog.open).toBe(true);

    accept?.click();

    await expect(gate.whenResolved()).resolves.toBe(true);
    expect(gate.isAccepted()).toBe(true);
    expect(gate.isPending()).toBe(false);
    expect(dialog.open).toBe(false);
  });

  it("decline never resolves, shows the declined message, and stays pending", async () => {
    const { gate, doc } = makeGate();
    const dialog = doc.dialog();
    if (!dialog) throw new Error("expected consent dialog");

    dialog.findByText(TRACE_CONSENT_COPY.decline)?.click();
    await flush();

    await expectPending(gate);
    expect(gate.isAccepted()).toBe(false);
    expect(gate.isPending()).toBe(true);
    expect(dialog.findByText(TRACE_CONSENT_COPY.declined)).toBeDefined();
    expect(dialog.findByText(TRACE_CONSENT_COPY.declined)?.attributes.get("role")).toBe("status");
    expect(dialog.open).toBe(true);
    const actions = dialog.children.find((el) => el.attributes.get("class") === "trace-consent-actions");
    expect(actions?.hidden).toBe(true);
  });

  it("accept after decline does nothing: still pending, unresolved, and carryTo writes nothing", async () => {
    const { gate, doc, storage } = makeGate();
    const dialog = doc.dialog();
    if (!dialog) throw new Error("expected consent dialog");

    dialog.findByText(TRACE_CONSENT_COPY.decline)?.click();
    await flush();
    // The fake dispatches clicks even on hidden elements; the gate itself
    // must ignore Accept once Decline was clicked (brief 2.3: terminal).
    dialog.findByText(TRACE_CONSENT_COPY.accept)?.click();
    await flush();

    expect(gate.isAccepted()).toBe(false);
    expect(gate.isPending()).toBe(true);
    await expectPending(gate);
    expect(dialog.open).toBe(true);
    gate.carryTo("scenario_b");
    expect(storage.values.has(TRACE_CONSENT_CARRY_TOKEN_KEY)).toBe(false);
  });

  it("escape and an unexpected close are not acceptance and the dialog returns", async () => {
    const { gate, doc } = makeGate();
    const dialog = doc.dialog();
    if (!dialog) throw new Error("expected consent dialog");
    const showsBefore = dialog.showModalCalls;

    let prevented = 0;
    dialog.dispatch("cancel", {
      preventDefault: () => {
        prevented += 1;
      },
    });
    expect(prevented).toBe(1);
    // Chromium can close on a second Escape despite preventDefault.
    dialog.open = false;
    dialog.dispatch("close");

    expect(dialog.open).toBe(true);
    expect(dialog.showModalCalls).toBeGreaterThan(showsBefore);
    expect(gate.isAccepted()).toBe(false);
    await expectPending(gate);

    dialog.open = false;
    dialog.dispatch("close");
    expect(dialog.open).toBe(true);
    expect(gate.isAccepted()).toBe(false);
    await expectPending(gate);

    dialog.findByText(TRACE_CONSENT_COPY.accept)?.click();
    await expect(gate.whenResolved()).resolves.toBe(true);
  });
});

describe("createTraceConsentGate applicability", () => {
  it("asks when an API base URL is configured", async () => {
    const { gate, doc } = makeGate({ hasApi: true, search: "" });
    expect(gate.isPending()).toBe(true);
    expect(doc.dialog()).toBeDefined();
    await expectPending(gate);
  });

  it("asks in a live learner room even without an API", async () => {
    const { gate, doc } = makeGate({ hasApi: false, search: "?encounterSync=ws://127.0.0.1:9" });
    expect(gate.isPending()).toBe(true);
    expect(doc.dialog()).toBeDefined();
    await expectPending(gate);
  });

  it("asks once when both an API and a live room are present", async () => {
    const { gate, doc } = makeGate({ hasApi: true, search: "?encounterSync=ws://127.0.0.1:9" });
    expect(gate.isPending()).toBe(true);
    expect(doc.created.filter((el) => el.tag === "dialog")).toHaveLength(1);
  });

  it("does not ask for a replay room, even with an API", async () => {
    const { gate, doc } = makeGate({
      hasApi: true,
      search: "?encounterSync=ws://127.0.0.1:9&encounterReplayStation=slot-a",
    });
    expect(gate.isPending()).toBe(false);
    expect(gate.isAccepted()).toBe(false);
    expect(doc.dialog()).toBeUndefined();
    await expect(gate.whenResolved()).resolves.toBe(false);
  });

  it("does not ask for a review lobby, even with an API", async () => {
    const { gate, doc } = makeGate({
      hasApi: true,
      search: "?encounterSync=ws://127.0.0.1:9&encounterReviewLobby=1",
    });
    expect(gate.isPending()).toBe(false);
    expect(doc.dialog()).toBeUndefined();
    await expect(gate.whenResolved()).resolves.toBe(false);
  });

  it("does not ask with no API and no room (offline preview)", async () => {
    const { gate, doc } = makeGate({ hasApi: false, search: "" });
    expect(gate.isPending()).toBe(false);
    expect(doc.dialog()).toBeUndefined();
    await expect(gate.whenResolved()).resolves.toBe(false);
  });

  it("gives faculty preview no exemption when an API is configured", async () => {
    const { gate, doc } = makeGate({ hasApi: true, search: "?preview=faculty" });
    expect(gate.isPending()).toBe(true);
    expect(doc.dialog()).toBeDefined();
    await expectPending(gate);
  });
});

describe("createTraceConsentGate carry token", () => {
  const tokenFor = (examRunId: string, scenarioId: string): string =>
    JSON.stringify({ examRunId, scenarioId });

  it("a matching token accepts once, is deleted, and a second load asks", async () => {
    const storage = new FakeStorage();
    storage.values.set(TRACE_CONSENT_CARRY_TOKEN_KEY, tokenFor("exam_run_001", "scenario_a"));
    const doc = new FakeDocument();
    const gate = createTraceConsentGate({
      document: doc,
      storage,
      search: "",
      hasApi: true,
      examRunId: "exam_run_001",
      scenarioId: "scenario_a",
    });
    expect(gate.isAccepted()).toBe(true);
    expect(gate.isPending()).toBe(false);
    expect(doc.dialog()).toBeUndefined();
    await expect(gate.whenResolved()).resolves.toBe(true);
    expect(storage.values.has(TRACE_CONSENT_CARRY_TOKEN_KEY)).toBe(false);

    const second = makeGate({ storage });
    expect(second.gate.isPending()).toBe(true);
    expect(second.gate.isAccepted()).toBe(false);
  });

  it("a token for the wrong run asks and is deleted", () => {
    const storage = new FakeStorage();
    storage.values.set(TRACE_CONSENT_CARRY_TOKEN_KEY, tokenFor("exam_run_other", "scenario_a"));
    const { gate } = makeGate({ storage });
    expect(gate.isPending()).toBe(true);
    expect(gate.isAccepted()).toBe(false);
    expect(storage.values.has(TRACE_CONSENT_CARRY_TOKEN_KEY)).toBe(false);
  });

  it("a token for the wrong scenario asks and is deleted", () => {
    const storage = new FakeStorage();
    storage.values.set(TRACE_CONSENT_CARRY_TOKEN_KEY, tokenFor("exam_run_001", "scenario_other"));
    const { gate } = makeGate({ storage });
    expect(gate.isPending()).toBe(true);
    expect(gate.isAccepted()).toBe(false);
    expect(storage.values.has(TRACE_CONSENT_CARRY_TOKEN_KEY)).toBe(false);
  });

  it("malformed token data asks and is deleted", () => {
    for (const raw of ["not-json{", JSON.stringify("scenario_a"), JSON.stringify({ examRunId: "exam_run_001" })]) {
      const storage = new FakeStorage();
      storage.values.set(TRACE_CONSENT_CARRY_TOKEN_KEY, raw);
      const { gate } = makeGate({ storage });
      expect(gate.isPending(), raw).toBe(true);
      expect(gate.isAccepted(), raw).toBe(false);
      expect(storage.values.has(TRACE_CONSENT_CARRY_TOKEN_KEY), raw).toBe(false);
    }
  });

  it("throwing storage asks instead of throwing on creation", () => {
    const storage = new FakeStorage();
    storage.throwing = true;
    let built: ReturnType<typeof makeGate> | undefined;
    expect(() => {
      built = makeGate({ storage });
    }).not.toThrow();
    expect(built?.gate.isPending()).toBe(true);
    expect(built?.gate.isAccepted()).toBe(false);
  });

  it("missing storage asks instead of throwing on creation", () => {
    const { gate } = makeGate({ storage: null });
    expect(gate.isPending()).toBe(true);
    expect(gate.isAccepted()).toBe(false);
  });

  it("carryTo without acceptance writes nothing", () => {
    const { gate, storage } = makeGate();
    gate.carryTo("scenario_b");
    expect(storage.values.has(TRACE_CONSENT_CARRY_TOKEN_KEY)).toBe(false);
  });

  it("carryTo after acceptance carries exactly one station hop", async () => {
    const storage = new FakeStorage();
    const first = makeGate({ storage });
    const dialog = first.doc.dialog();
    if (!dialog) throw new Error("expected consent dialog");
    dialog.findByText(TRACE_CONSENT_COPY.accept)?.click();
    await expect(first.gate.whenResolved()).resolves.toBe(true);

    first.gate.carryTo("scenario_b");
    expect(storage.values.get(TRACE_CONSENT_CARRY_TOKEN_KEY)).toBe(
      tokenFor("exam_run_001", "scenario_b"),
    );

    const secondDoc = new FakeDocument();
    const second = createTraceConsentGate({
      document: secondDoc,
      storage,
      search: "",
      hasApi: true,
      examRunId: "exam_run_001",
      scenarioId: "scenario_b",
    });
    expect(second.isAccepted()).toBe(true);
    expect(secondDoc.dialog()).toBeUndefined();
    expect(storage.values.has(TRACE_CONSENT_CARRY_TOKEN_KEY)).toBe(false);

    const third = makeGate({ storage, scenarioId: "scenario_b" });
    expect(third.gate.isPending()).toBe(true);
    expect(third.gate.isAccepted()).toBe(false);
  });
});
